"""
Local Whisper + diarization server for Lexees.ai.

Exposes  POST /v1/audio/transcriptions  (OpenAI Whisper-compatible).

Transcription always runs via faster-whisper. When the request carries the
header  x-diarize: true  (and  x-hf-token: <HF_TOKEN>), the server additionally
runs pyannote.audio speaker-diarization-3.1 on the same clip and merges the
results so the response includes per-segment speaker labels.

Send  x-diarize-gpu: true  alongside x-diarize to offload the pyannote pipeline
to CUDA (or MPS on Apple Silicon). Requires a GPU-enabled PyTorch build; the
server raises a clear error if no GPU is available rather than silently
falling back to CPU.

Install:
  pip install faster-whisper fastapi uvicorn python-multipart
  # Diarization (optional, heavy):
  pip install pyannote.audio

First diarization run will download the pyannote model (~400 MB). You must
accept the model's terms at  https://huggingface.co/pyannote/speaker-diarization-3.1
and pass a HF token (personal access token with "read" scope).

Model env vars:
  WHISPER_MODEL       = tiny | base | small | medium | large-v3   (default: small)
  WHISPER_MODEL_PATH  = absolute path to a pre-downloaded faster-whisper model
                        directory; overrides WHISPER_MODEL when set. Used by
                        the Lexees Windows bundle so the .exe doesn't hit
                        HuggingFace at runtime — the model is shipped on disk.
  WHISPER_DEVICE      = cpu | cuda                                 (default: cpu)
  WHISPER_COMPUTE     = int8 | float16 | float32 | ...             (default: auto)
  WHISPER_PORT        = TCP port to bind                           (default: 8000)
  HUGGINGFACE_TOKEN   = used when x-hf-token is absent
  LEXEES_MODELS_DIR   = download root for non-bundled Whisper models
                        (<dataDir>/models/whisper; set by server.js / Electron).
  LEXEES_SIDECAR_TOKEN = shared secret. When set, /v1/audio/transcriptions and
                        /v1/ai/chat require a matching X-Lexees-Token header
                        (/v1/health stays open). Unset (e.g. run.cmd) = no check.
  LEXEES_LLM_ROOTS    = os.pathsep-separated directories a request's model_path
                        may live under (in addition to LLM_MODEL_PATH's folder,
                        <dataDir>/models/llm next to LEXEES_MODELS_DIR and
                        ~/.lexees/models/llm).

Per-request model selection:
  x-whisper-model: small | medium | large-v3 | large-v3-turbo | auto
  Models are cached per (model, device, compute); only one stays resident.
"""

import asyncio
import gc
import hmac
import os
import re
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from fastapi import FastAPI, UploadFile, Form, Header, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from faster_whisper import WhisperModel
import inspect as _inspect


def _sig_params(fn):
    try:
        return set(_inspect.signature(fn).parameters)
    except Exception:
        return set()


# Decoding options differ between faster-whisper releases (the 0.9.5 bundle
# shipped 1.0.3; batched inference, per-segment language re-detection and
# language_detection_segments arrived in 1.1). Every optional kwarg is passed
# only when the installed version understands it, so older bundles keep working.
_TRANSCRIBE_PARAMS = _sig_params(WhisperModel.transcribe)
_TRANSCRIBE_SUPPORTS_MULTILINGUAL = "multilingual" in _TRANSCRIBE_PARAMS
try:
    from faster_whisper import BatchedInferencePipeline  # faster-whisper >= 1.1
    _BATCHED_PARAMS = _sig_params(BatchedInferencePipeline.transcribe)
except Exception:
    BatchedInferencePipeline = None
    _BATCHED_PARAMS = set()


def _parent_watchdog(parent_pid, interval_s=5):
    """Background thread that exits the process when the parent dies.

    The Lexees Electron main process spawns this server as a child. When the
    user closes Lexees normally, Electron's `before-quit` handler kills us
    via `taskkill /pid <pid> /f /t`. But if Lexees crashes hard or gets
    force-closed from Task Manager, `before-quit` never fires and this
    process orphans — which then locks files in `<install>/resources/
    whisper-bundle/python/` and breaks the next install/upgrade.

    The watchdog polls the parent PID every `interval_s` seconds. As soon as
    the parent goes away, we os._exit() — bypassing uvicorn's graceful-
    shutdown machinery (which can hang waiting for in-flight requests) so
    file handles get released immediately.

    Set the LEXEES_PARENT_PID env var when spawning. Without it, the
    watchdog stays dormant (e.g. for dev runs via `npm run serve`).
    """
    try:
        import psutil  # type: ignore
        use_psutil = True
    except ImportError:
        psutil = None
        use_psutil = False

    def parent_alive(pid):
        if use_psutil:
            try:
                return psutil.pid_exists(pid) and psutil.Process(pid).is_running()
            except Exception:
                return False
        # Fallback: on Windows, opening the process handle is the cheapest
        # reliable check. The ctypes route lets us skip psutil so the bundle
        # doesn't have to ship one more transitive dependency.
        if sys.platform == "win32":
            try:
                import ctypes
                PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
                STILL_ACTIVE = 259
                kernel32 = ctypes.windll.kernel32
                h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
                if not h:
                    return False
                try:
                    code = ctypes.c_ulong()
                    if not kernel32.GetExitCodeProcess(h, ctypes.byref(code)):
                        return False
                    return code.value == STILL_ACTIVE
                finally:
                    kernel32.CloseHandle(h)
            except Exception:
                return False
        # POSIX fallback — os.kill with signal 0 raises if the pid is gone.
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False

    while True:
        time.sleep(interval_s)
        if not parent_alive(parent_pid):
            print(f"\n  [!] Parent process {parent_pid} died — exiting to release file handles.\n", flush=True)
            os._exit(0)


def _start_parent_watchdog():
    raw = os.environ.get("LEXEES_PARENT_PID", "").strip()
    if not raw:
        return
    try:
        pid = int(raw)
    except ValueError:
        print(f"  [!] Invalid LEXEES_PARENT_PID={raw!r}; watchdog disabled.")
        return
    if pid <= 0:
        return
    t = threading.Thread(target=_parent_watchdog, args=(pid,), daemon=True, name="lexees-parent-watchdog")
    t.start()
    print(f"  [OK] Parent watchdog active (PID {pid}, polling every 5s).")


_start_parent_watchdog()

# Force UTF-8 output so emoji/special chars don't crash on Windows CP1252 terminals
if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if sys.stderr.encoding and sys.stderr.encoding.lower() != 'utf-8':
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

# Default model is now "small" rather than "medium". On CPU, "medium" takes
# 30–60 s per minute of audio on modern hardware — unacceptable for a meeting
# recorder. "small" is roughly 4× faster (8–15 s/min on a desktop CPU) with
# only a marginal accuracy drop for clear speech. "medium" is still available
# via the WHISPER_MODEL env var for users who want it.
MODEL      = os.environ.get("WHISPER_MODEL",      "small")
MODEL_PATH = os.environ.get("WHISPER_MODEL_PATH", "")
PORT   = int(os.environ.get("WHISPER_PORT", "8000"))
ENV_HF_TOKEN = os.environ.get("HUGGINGFACE_TOKEN", "")


def auto_detect_device():
    """Pick the best transcription device available.

    Priority order:
      1. Explicit WHISPER_DEVICE env var ("cpu" | "cuda").
      2. CUDA if PyTorch reports it available (most Windows GPU users).
      3. CPU fallback.

    We don't probe ctranslate2 directly because the import is fairly heavy
    and PyTorch's `torch.cuda.is_available()` is a near-perfect proxy for
    "is there a usable NVIDIA GPU" on Windows. If PyTorch isn't installed
    (CPU-only --no-gpu bundle), we just stay on CPU.
    """
    explicit = os.environ.get("WHISPER_DEVICE", "").strip().lower()
    if explicit:
        return explicit
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            return "cuda"
    except ImportError:
        pass
    return "cpu"


DEVICE = auto_detect_device()


def _default_cpu_threads():
    """CTranslate2 defaults to only 4 CPU threads, which leaves most of a modern
    desktop CPU idle. Use the physical core count (hyper-threads don't help
    matrix math); WHISPER_CPU_THREADS overrides."""
    raw = os.environ.get("WHISPER_CPU_THREADS", "").strip()
    if raw.isdigit() and int(raw) > 0:
        return int(raw)
    try:
        import psutil  # type: ignore
        n = psutil.cpu_count(logical=False)
        if n:
            return max(4, int(n))
    except Exception:
        pass
    return max(4, (os.cpu_count() or 8) // 2)


CPU_THREADS = _default_cpu_threads()
# Batched decoding (faster-whisper >= 1.1) is several times faster on a GPU.
# WHISPER_BATCH_SIZE=0 disables it; also on by default on CPU (~20% faster there).
_BATCH_ENV = os.environ.get("WHISPER_BATCH_SIZE", "").strip()
BATCH_SIZE = int(_BATCH_ENV) if _BATCH_ENV.isdigit() else 16
# 'auto' picks this model on a CUDA GPU (falls back to the bundled one if it
# can't be loaded, e.g. offline on first use). Greek accuracy of the bundled
# 'small' model is poor; large-v3-turbo is close to large-v3 at ~1/2 the cost.
AUTO_GPU_MODEL = os.environ.get("WHISPER_AUTO_GPU_MODEL", "large-v3-turbo").strip()

_COMPUTE_ENV = os.environ.get("WHISPER_COMPUTE", "")
_CUDA_TRIES   = ["float16", "int8_float16", "float32"]
_CPU_TRIES    = ["int8", "float32"]


# Whisper model ids that older faster-whisper releases don't know by name.
_WHISPER_HF_REPOS = {
    "large-v3-turbo": "deepdml/faster-whisper-large-v3-turbo-ct2",
}

_whisper_cache = {}          # (model_id, device, compute) -> WhisperModel
_whisper_lock = threading.RLock()
_whisper_in_use = 0          # transcriptions currently running on a cached model
_whisper_active = {"model": MODEL_PATH or MODEL, "compute_type": None}


def _resolve_whisper_model(name: str):
    """Map a requested model name to (model_id, label, is_local_path).

    ''/'auto' and the bundled default name resolve to the bundled directory
    (WHISPER_MODEL_PATH) when it exists, so the .exe never hits the network
    for the default model. Everything else is a faster-whisper model name.
    """
    name = (name or "").strip()
    bundled = bool(MODEL_PATH and os.path.isdir(MODEL_PATH))
    if not name or name == "auto" or name == MODEL:
        if bundled:
            return MODEL_PATH, MODEL, True
        return MODEL, MODEL, False
    if name in _WHISPER_HF_REPOS and name not in _faster_whisper_names():
        return _WHISPER_HF_REPOS[name], name, False
    return name, name, False


def _faster_whisper_names():
    try:
        from faster_whisper.utils import _MODELS
        return set(_MODELS)
    except Exception:
        return set()


def _is_corrupt_model_error(e):
    """CTranslate2 raises RuntimeError "File model.bin is incomplete: failed to
    read a value of size 4 at position 0" for an empty/truncated weights file
    (interrupted or failed download left a stub in the cache)."""
    msg = str(e).lower()
    return "model.bin" in msg and ("incomplete" in msg or "unable to open" in msg)


def _purge_whisper_cache(model_id, download_root):
    """Delete the HF-cache folder of a downloaded model so the next load fetches
    it again. Refuses anything outside download_root. Returns True if removed."""
    import shutil
    try:
        from faster_whisper.utils import _MODELS
        repo = _MODELS.get(model_id, model_id)
    except Exception:
        repo = model_id
    if not download_root or "/" not in repo:
        return False
    root = os.path.realpath(download_root)
    target = os.path.realpath(os.path.join(root, "models--" + repo.replace("/", "--")))
    if os.path.dirname(target) != root or not os.path.isdir(target):
        return False
    shutil.rmtree(target, ignore_errors=True)
    return not os.path.exists(target)


def _load_whisper_model(model_id, is_local, download_root):
    try:
        return _load_whisper_model_once(model_id, is_local, download_root)
    except RuntimeError as e:
        # A downloaded (non-bundled) model with a broken model.bin never heals on
        # its own: every transcription would fail until the folder is deleted by
        # hand. Drop the bad copy and download it once more.
        if is_local or not _is_corrupt_model_error(e):
            raise
        print(f"  [!] Cached Whisper model '{model_id}' is corrupt ({e}); deleting it and re-downloading...")
        if not _purge_whisper_cache(model_id, download_root):
            raise
        return _load_whisper_model_once(model_id, is_local, download_root)


def _load_whisper_model_once(model_id, is_local, download_root):
    kwargs = {}
    if not is_local and download_root:
        os.makedirs(download_root, exist_ok=True)
        kwargs["download_root"] = download_root
    if DEVICE == "cpu":
        kwargs["cpu_threads"] = CPU_THREADS

    if _COMPUTE_ENV:
        print(f"\n  Loading Whisper '{model_id}' on {DEVICE} ({_COMPUTE_ENV})...")
        return WhisperModel(model_id, device=DEVICE, compute_type=_COMPUTE_ENV, **kwargs), _COMPUTE_ENV

    candidates = _CUDA_TRIES if DEVICE == "cuda" else _CPU_TRIES
    last_err = None
    for compute in candidates:
        try:
            print(f"\n  Trying Whisper '{model_id}' on {DEVICE} ({compute})...")
            if not is_local:
                print("  (First use downloads the model - this may take a while)\n")
            m = WhisperModel(model_id, device=DEVICE, compute_type=compute, **kwargs)
            print(f"  [OK] Whisper '{model_id}' ready  [{DEVICE} / {compute}]\n")
            return m, compute
        except ValueError as e:
            last_err = e
            print(f"  [!] {compute} not supported ({e}), trying next...")

    raise RuntimeError(f"No supported compute type found for device '{DEVICE}': {last_err}")


def get_whisper(name: str = "", download_root: str = ""):
    """Return a cached WhisperModel for the requested name, loading it on a miss.

    Only one model stays resident: loading a different one drops the others so
    large-v3 + the LLM + pyannote don't pile up in VRAM.
    """
    model_id, label, is_local = _resolve_whisper_model(name)
    key = (model_id, DEVICE, _COMPUTE_ENV or "auto")
    with _whisper_lock:
        hit = _whisper_cache.get(key)
        if hit is not None:
            _whisper_active.update(model=label, compute_type=hit[1])
            return hit[0]
        if _whisper_cache:
            _whisper_cache.clear()
            gc.collect()
        model, compute = _load_whisper_model(model_id, is_local, download_root)
        _whisper_cache[key] = (model, compute)
        _whisper_active.update(model=label, compute_type=compute)
        return model


# Rough fp16 VRAM footprint per Whisper model (GB), used to decide whether the
# resident LLM must be unloaded before loading Whisper on CUDA.
_WHISPER_VRAM_GB = {"tiny": 1.0, "base": 1.0, "small": 1.5, "medium": 3.0,
                    "large-v3": 4.0, "large-v3-turbo": 2.5}
_PYANNOTE_VRAM_GB = 2.0
_VRAM_MARGIN_GB = 1.0


def _ensure_vram_for(need_gb, what, reclaimable_gb=0.0):
    """Unload the resident local LLM when free VRAM can't fit `what`.

    Takes _llm_lock non-blocking: callers never hold _whisper_lock here (lock
    order is _llm_lock -> _whisper_lock), and a held _llm_lock means an LLM
    load/inference is in flight, in which case we warn and carry on.
    """
    free_gb = _free_vram_gb()
    if free_gb is None or free_gb + reclaimable_gb >= need_gb or _llm is None:
        return
    if not _llm_lock.acquire(blocking=False):
        print(f"  [!] Only {free_gb:.1f} GB VRAM free for {what} (need ~{need_gb:.1f} GB), "
              "but a local LLM request is in flight - not unloading it.")
        return
    try:
        if _llm is not None:
            print(f"  [!] Only {free_gb:.1f} GB VRAM free for {what} (need ~{need_gb:.1f} GB) - "
                  f"unloading local LLM {os.path.basename(_llm_key[0]) if _llm_key else ''}.")
            _unload_llm()
            after = _free_vram_gb()
            if after is not None:
                print(f"  [OK] VRAM free after LLM unload: {after:.1f} GB")
    finally:
        _llm_lock.release()


def _free_vram_for_whisper(name: str):
    """Before a Whisper cache miss on CUDA, make room by unloading the LLM."""
    if DEVICE != "cuda":
        return
    model_id, label, _ = _resolve_whisper_model(name)
    key = (model_id, DEVICE, _COMPUTE_ENV or "auto")
    if key in _whisper_cache:
        return
    # The currently cached Whisper model is dropped on a miss, so its VRAM
    # counts as free (unless a transcription still holds it).
    reclaim = 0.0
    if _whisper_in_use == 0:
        reclaim = sum(_WHISPER_VRAM_GB.get(_whisper_active.get("model") or "", 1.5) for _ in _whisper_cache)
    need = _WHISPER_VRAM_GB.get(label, 4.0) + _VRAM_MARGIN_GB
    _ensure_vram_for(need, f"Whisper '{label}'", reclaim)


@contextmanager
def use_whisper(name: str = "", download_root: str = ""):
    """get_whisper() plus an in-use refcount, so unload_whisper() knows when
    dropping the cache would NOT free VRAM (a transcription still holds it)."""
    global _whisper_in_use
    _free_vram_for_whisper(name)  # before _whisper_lock: lock order is _llm_lock -> _whisper_lock
    with _whisper_lock:
        model = get_whisper(name, download_root)
        _whisper_in_use += 1
    try:
        yield model
    finally:
        with _whisper_lock:
            _whisper_in_use -= 1


def unload_whisper():
    """Drop every cached Whisper model (frees VRAM before an LLM load).
    Skipped while a transcription is in flight: its model reference would keep
    the VRAM allocated anyway. Returns True when the cache was dropped."""
    with _whisper_lock:
        if _whisper_in_use > 0:
            print(f"  [!] Not unloading Whisper: {_whisper_in_use} transcription(s) in flight.")
            return False
        if _whisper_cache:
            _whisper_cache.clear()
            gc.collect()
            _empty_cuda_cache()
        return True


def _empty_cuda_cache():
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


# Load the default model eagerly so the port only opens once transcription is
# ready (Electron / server.js wait for the port).
get_whisper("auto", os.environ.get("LEXEES_MODELS_DIR", ""))

# Diarization pipeline is lazy-loaded the first time a request asks for it,
# and cached per HF token so subsequent requests don't re-download / re-init.
# We also track which torch device each cached pipeline currently lives on so we
# don't issue redundant `.to()` calls on every request.
_diar_cache = {}
_diar_device = {}


def _pick_gpu_device():
    """Return a torch.device for GPU inference, or None if none is available.

    Prefers CUDA (pyannote's documented path), falls back to Apple Silicon's
    Metal Performance Shaders (MPS) since pyannote 3.1 supports it.
    """
    try:
        import torch
    except ImportError:
        return None
    if torch.cuda.is_available():
        return torch.device("cuda")
    mps = getattr(torch.backends, "mps", None)
    if mps is not None and mps.is_available():
        return torch.device("mps")
    return None


def _allow_pyannote_checkpoint_globals():
    """torch >= 2.6 defaults torch.load to weights_only=True, which rejects the
    few non-tensor classes pyannote 3.x checkpoints pickle ("Weights only load
    failed ... Unsupported global torch.torch_version.TorchVersion"). Allowlist
    exactly those classes instead of switching weights_only off globally, so
    arbitrary pickled code from other files still can't run."""
    try:
        import torch
        add = getattr(torch.serialization, "add_safe_globals", None)
        if add is None:          # torch < 2.4: no weights_only restriction to satisfy
            return
        from torch.torch_version import TorchVersion
        from pyannote.audio.core.model import Introspection
        from pyannote.audio.core.task import Problem, Resolution, Specifications
        add([TorchVersion, Introspection, Specifications, Problem, Resolution])
    except Exception as e:      # never block loading on the allowlist itself
        print(f"  [!] Could not register pyannote checkpoint allowlist: {e}")


def load_diarizer(hf_token: str, use_gpu: bool = False):
    """Return (pipeline, device_name, fallback_reason).

    device_name is the string the caller should report back to the user
    ("cuda" / "mps" / "cpu"). fallback_reason is a short human-readable string
    when GPU was requested but we ended up on CPU anyway (e.g. no CUDA
    device detected), and None on the happy path.
    """
    if not hf_token:
        raise RuntimeError("Speaker diarization requested but no HF token was provided.")

    pipe = _diar_cache.get(hf_token)
    if pipe is None:
        try:
            from pyannote.audio import Pipeline
        except ImportError as e:
            raise RuntimeError(
                "pyannote.audio is not installed. Run `pip install pyannote.audio`."
            ) from e
        print("\n  Loading pyannote speaker-diarization-3.1 ...")
        print("  (First run downloads ~400 MB; you must have accepted the model terms on HF)\n")
        _allow_pyannote_checkpoint_globals()
        pipe = Pipeline.from_pretrained(
            "pyannote/speaker-diarization-3.1",
            use_auth_token=hf_token,
        )
        _diar_cache[hf_token] = pipe
        _diar_device[hf_token] = "cpu"
        print("  [OK] pyannote diarizer ready (CPU)\n")

    # Decide target device. If GPU is asked for but nothing's available, fall
    # back to CPU silently — the transcript is still useful on CPU and the
    # client will be told (via the returned device_name) what actually ran.
    import torch
    fallback_reason = None
    if use_gpu:
        gpu = _pick_gpu_device()
        if gpu is None:
            fallback_reason = (
                "No CUDA/MPS device available — likely a CPU-only PyTorch build. "
                "Install the CUDA wheel with "
                "`pip install torch --index-url https://download.pytorch.org/whl/cu121`."
            )
            target = torch.device("cpu")
            target_name = "cpu"
            print(f"  [!] GPU diarization requested but unavailable — falling back to CPU.")
        else:
            target = gpu
            target_name = gpu.type  # "cuda" or "mps"
    else:
        target = torch.device("cpu")
        target_name = "cpu"

    # Only call .to() when the device actually changes — it's non-trivial work.
    if _diar_device.get(hf_token) != target_name:
        if target_name == "cuda":
            _ensure_vram_for(_PYANNOTE_VRAM_GB + _VRAM_MARGIN_GB, "pyannote diarizer")
        try:
            pipe.to(target)
        except Exception as e:
            # .to() failing on what looked like a valid device — degrade to CPU
            # and record the reason so the client can show it.
            print(f"  [!] Could not move pyannote pipeline to {target_name}: {e} — falling back to CPU.")
            if fallback_reason is None:
                fallback_reason = f"Pipeline could not move to {target_name}: {e}"
            if _diar_device.get(hf_token) != "cpu":
                try:
                    pipe.to(torch.device("cpu"))
                except Exception:
                    pass
            _diar_device[hf_token] = "cpu"
            return pipe, "cpu", fallback_reason
        _diar_device[hf_token] = target_name
        print(f"  [OK] pyannote pipeline now on {target_name}\n")

    return pipe, target_name, fallback_reason


def merge_speakers(transcript_segments, diarization):
    """Attach a speaker to every transcript segment (max time overlap).

    When a segment carries word timings (always the case with diarization on) the
    speaker is chosen per word and the segment is split wherever the speaker
    changes, so a long segment spanning two people is attributed correctly."""
    diar_spans = [
        (turn.start, turn.end, speaker)
        for turn, _, speaker in diarization.itertracks(yield_label=True)
    ]

    def speaker_for(start, end):
        best, best_overlap = None, 0.0
        for (s, e, spk) in diar_spans:
            overlap = max(0.0, min(end, e) - max(start, s))
            if overlap > best_overlap:
                best_overlap, best = overlap, spk
        return best

    out = []
    for seg in transcript_segments:
        whole = speaker_for(seg["start"], seg["end"]) or "SPEAKER_00"
        words = seg.get("words")
        if not words:
            out.append({**seg, "speaker": whole})
            continue
        runs = []
        for w in words:
            spk = speaker_for(w["start"], w["end"]) or (runs[-1][0] if runs else whole)
            if runs and runs[-1][0] == spk:
                runs[-1][1].append(w)
            else:
                runs.append([spk, [w]])
        for spk, ws in runs:
            out.append({
                "start": ws[0]["start"], "end": ws[-1]["end"],
                "text": "".join(w["word"] for w in ws).strip() or seg["text"],
                "speaker": spk,
            })
    return out


def _decode_kwargs(params, lang, prompt, words):
    """Decoding options tuned for long meeting recordings, filtered to what the
    installed faster-whisper accepts.

    - vad_filter: skip silence/noise. Faster, and the main cure for Whisper's
      hallucinated "Thanks for watching" / endless-repetition output.
    - condition_on_previous_text=False: stops one bad segment (common with Greek)
      from poisoning every following segment with repeats.
    - multilingual: re-detect the language per segment for mixed Greek/English.
    """
    kw = dict(
        language=lang,
        beam_size=5,
        word_timestamps=words,  # needed to align speakers and to split long batched segments
        initial_prompt=prompt,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 300},
        condition_on_previous_text=False,
    )
    if lang is None:
        kw["multilingual"] = True
        kw["language_detection_segments"] = 4
    return {k: v for k, v in kw.items() if k in params}


def _transcribe_audio(model, path, lang, prompt, diarize):
    """Run faster-whisper; use the batched pipeline when available (GPU).
    Any failure in the batched path retries once with plain sequential decoding."""
    if (BatchedInferencePipeline is not None and BATCH_SIZE > 0
            and (lang is not None or "multilingual" in _BATCHED_PARAMS)):
        try:
            # Batched decoding returns ~30 s segments; word timings let
            # _split_long() cut them back into readable, well-timed lines.
            kw = _decode_kwargs(_BATCHED_PARAMS, lang, prompt, True)
            kw["batch_size"] = BATCH_SIZE
            segs, info = BatchedInferencePipeline(model=model).transcribe(path, **kw)
            return list(segs), info
        except Exception as e:
            print(f"  [!] Batched transcription failed ({e}); retrying sequentially.")
            _empty_cuda_cache()
    segs, info = model.transcribe(path, **_decode_kwargs(_TRANSCRIBE_PARAMS, lang, prompt, diarize))
    return list(segs), info


def _clean_segments(segs):
    """Drop segments that are almost certainly hallucinated (high no-speech
    probability with poor confidence) and runaway repeats of the same line."""
    out, last, repeats = [], None, 0
    for s in segs:
        text = (s.text or "").strip()
        if not text:
            continue
        if (getattr(s, "no_speech_prob", 0.0) or 0.0) > 0.85 and (getattr(s, "avg_logprob", 0.0) or 0.0) < -1.0:
            continue
        key = re.sub(r"\W+", " ", text.lower()).strip()
        if key and key == last:
            repeats += 1
            if repeats >= 2:      # keep at most two identical lines in a row
                continue
        else:
            last, repeats = key, 0
        d = {"start": float(s.start), "end": float(s.end), "text": text}
        ws = getattr(s, "words", None)
        if ws:
            d["words"] = [{"start": float(w.start), "end": float(w.end), "word": w.word} for w in ws]
        out.append(d)
    return out


def _split_long(seg, max_s=15.0):
    """Cut a long segment (batched decoding gives ~30 s ones) into lines of a
    readable length at sentence ends / pauses, using its word timings."""
    words = seg.get("words")
    if not words or seg["end"] - seg["start"] <= max_s:
        return [seg]
    out, cur = [], []

    def flush():
        if cur:
            out.append({"start": cur[0]["start"], "end": cur[-1]["end"],
                        "text": "".join(w["word"] for w in cur).strip(), "words": list(cur)})
            cur.clear()

    for i, w in enumerate(words):
        cur.append(w)
        dur = w["end"] - cur[0]["start"]
        gap = (words[i + 1]["start"] - w["end"]) if i + 1 < len(words) else 0.0
        if (re.search(r"[.!?;·…]$", w["word"].strip()) and dur >= 6.0) or (gap >= 0.8 and dur >= 3.0) or dur >= 20.0:
            flush()
    flush()
    return [x for x in out if x["text"]] or [seg]


app = FastAPI()

SIDECAR_TOKEN = os.environ.get("LEXEES_SIDECAR_TOKEN", "")
_PROTECTED_PATHS = ("/v1/audio/transcriptions", "/v1/ai/chat", "/v1/live/transcribe")
_WHISPER_MODEL_ALLOWLIST = {"", "auto", "small", "medium", "large-v3", "large-v3-turbo"}


def _token_ok(request: Request) -> bool:
    if not SIDECAR_TOKEN:
        return True  # legacy launch (run.cmd / manual) without a token
    return hmac.compare_digest(request.headers.get("x-lexees-token", ""), SIDECAR_TOKEN)


@app.middleware("http")
async def _require_token(request: Request, call_next):
    # Checked before the body is parsed, so unauthenticated uploads are rejected cheaply.
    if request.url.path in _PROTECTED_PATHS and not _token_ok(request):
        return JSONResponse({"error": {"message": "Missing or invalid X-Lexees-Token."}}, status_code=403)
    return await call_next(request)


@app.post("/v1/audio/transcriptions")
async def transcribe(
    request: Request,
    file: UploadFile,
    language: str = Form(None),
    response_format: str = Form("json"),
    initial_prompt: str = Form(None),
    x_whisper_model: str = Header(default=""),
    x_diarize: str = Header(default=""),
    x_diarize_gpu: str = Header(default=""),
    x_hf_token: str = Header(default=""),
):
    x_whisper_model = (x_whisper_model or "").strip()
    if x_whisper_model not in _WHISPER_MODEL_ALLOWLIST:
        return JSONResponse(
            {"error": {"message": f"Unsupported X-Whisper-Model {x_whisper_model!r}."}},
            status_code=400,
        )
    diarize = x_diarize.lower() in ("1", "true", "yes")
    diarize_gpu = x_diarize_gpu.lower() in ("1", "true", "yes")
    hf_token = x_hf_token or ENV_HF_TOKEN
    # ''/'auto' (and the UI's mixed 'el-en' choice) mean "let Whisper detect".
    lang = (language or "").strip()
    if lang.lower() in ("", "auto", "el-en"):
        lang = None
    prompt = (initial_prompt or "").strip() or None

    suffix = "." + (file.filename.rsplit(".", 1)[-1] if file.filename else "webm")
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name

    try:
        # whisper.transcribe is blocking CPU-bound work (or GPU dispatch +
        # wait). Offload to the thread pool so uvicorn can serve other
        # endpoints concurrently — important when the AI summary step
        # (/v1/ai/chat) also wants the event loop free.
        loop = asyncio.get_event_loop()
        # Download root comes from the environment only: a request header must
        # not be able to point model downloads at an arbitrary directory.
        models_dir = os.environ.get("LEXEES_MODELS_DIR", "")

        def _run_whisper():
            # Model load (and first-use download) happens here, off the event loop.
            model_note = None
            name = x_whisper_model
            if name in ("", "auto") and DEVICE == "cuda" and AUTO_GPU_MODEL:
                # 'auto' on a GPU = the large model; fall back to the bundled one.
                try:
                    return _run_with(AUTO_GPU_MODEL), model_note
                except Exception as e:
                    model_note = (f"Could not load Whisper '{AUTO_GPU_MODEL}' ({e}); "
                                  "used the bundled small model instead (lower accuracy, especially for Greek).")
                    print(f"  [!] {model_note}")
            return _run_with(name), model_note

        def _run_with(name):
            with use_whisper(name, models_dir) as model:
                segs_list_, info_ = _transcribe_audio(model, tmp_path, lang, prompt, diarize)
                # Mixed mode only: a detection result outside Greek/English is
                # almost always a misdetection (noise/music at the start), which
                # makes Whisper emit garbage. Re-run pinned to Greek.
                if lang is None and getattr(info_, "language", None) not in ("el", "en"):
                    print(f"  [!] Detected '{info_.language}' in mixed Greek/English mode; re-running as Greek.")
                    segs_list_, info_ = _transcribe_audio(model, tmp_path, "el", prompt, diarize)
                return segs_list_, info_

        (segs_list, info), model_note = await loop.run_in_executor(None, _run_whisper)
        segments = [piece for seg in _clean_segments(segs_list) for piece in _split_long(seg)]
        text = " ".join(s["text"] for s in segments).strip()

        # Optional diarization
        diar_device_used = None
        diar_fallback_reason = None
        if diarize:
            try:
                # load_diarizer can take ~30s the first time (model load);
                # the actual diarizer() call is also seconds-to-minutes
                # depending on audio length. Both blocking. Offload both.
                def _run_diarizer():
                    pipe, dev, fr = load_diarizer(hf_token, use_gpu=diarize_gpu)
                    return pipe, dev, fr, pipe(tmp_path)
                diarizer, diar_device_used, diar_fallback_reason, diarization = await loop.run_in_executor(None, _run_diarizer)
                segments = merge_speakers(segments, diarization)
            except Exception as e:
                # Graceful degradation — still return transcript, just no speakers.
                print(f"  [!] Diarization failed: {e}")
                for seg in segments:
                    seg["speaker"] = None
                    seg.pop("words", None)
                return JSONResponse({
                    "text": text,
                    "segments": segments,
                    "language": info.language,
                    "language_detected": lang is None,
                    "diarization_error": str(e),
                    "diarization_device_requested": "gpu" if diarize_gpu else "cpu",
                })
    except Exception as e:
        print(f"  [!] Transcription failed: {e}")
        return JSONResponse(
            {"error": {"message": f"Local Whisper transcription failed: {e}"}},
            status_code=500,
        )
    finally:
        os.unlink(tmp_path)

    diar_info = f"diarize={diarize}" + (f" on {diar_device_used}" if diarize else "")
    print(f"  [OK] Transcribed ({info.language}, {info.duration:.1f}s, {diar_info}): {text[:80]}...")

    if response_format == "text":
        return PlainTextResponse(text)
    for seg in segments:
        seg.pop("words", None)

    payload = {
        "text": text,
        "segments": segments,
        "language": info.language,
        "language_detected": lang is None,  # True: `language` was auto-detected
    }
    if lang is None:
        payload["language_probability"] = float(getattr(info, "language_probability", 0.0) or 0.0)
    if model_note:
        payload["model_note"] = model_note
    if diarize:
        payload["diarization_device"] = diar_device_used            # "cpu" | "cuda" | "mps"
        payload["diarization_device_requested"] = "gpu" if diarize_gpu else "cpu"
        if diar_fallback_reason:
            payload["diarization_fallback_reason"] = diar_fallback_reason
    return JSONResponse(payload)


# ───────────────────────────────────────────────────────────────────────
# Local LLM for AI summary + chat (Qwen2.5 GGUF; 3B bundled, 7B/14B optional)
# ───────────────────────────────────────────────────────────────────────
# Loaded lazily — the model is ~2 GB on disk and ~2 GB resident in RAM, and
# many users will pick Local for transcription + Claude/OpenAI for the AI
# summary step. Don't pay the memory cost until a /v1/ai/chat request hits.
#
# The default model path lives in the env var LLM_MODEL_PATH, which Lexees's
# electron/main.mjs sets to <bundle>/models/qwen2.5-3b-instruct/<file>.gguf
# at spawn time. Requests may override it with model_path / n_ctx /
# n_gpu_layers (server.js injects them from settings); a change triggers a
# reload. If no model resolves OR the file is missing, the chat
# endpoint returns 503 with a clear message rather than crashing — that
# way users on a bundle built with --no-local-llm get a useful error
# instead of a Python traceback.

_llm = None
_llm_key = None               # (model_path, n_ctx, n_gpu_layers) as REQUESTED for the loaded model
_llm_eff = None               # (n_ctx, n_gpu_layers) actually used after the VRAM fit (may be lower)
_llm_fit_note = None          # human-readable note when the fit changed the requested settings
_llm_load_error = None
_llm_failed_key = None        # key of the last failed load, so a bad config isn't retried every request
_llm_failed_at = 0.0          # time.monotonic() of that failure
_llm_failed_permanent = False # deterministic failure (llama-cpp unusable); others retry after LLM_RETRY_AFTER_S
LLM_RETRY_AFTER_S = 30
_llm_lock = threading.RLock() # serialises load/swap AND inference (llama.cpp isn't thread-safe)

DEFAULT_N_CTX = 8192          # used only when the caller doesn't send n_ctx
N_CTX_MIN, N_CTX_MAX = 2048, 32768


_DRIVE_ABS_RE = re.compile(r"^[A-Za-z]:[\\/]")


def _is_unc(p) -> bool:
    r"""True unless p is a plain local absolute path (checked lexically).

    On Windows only drive-absolute paths (C:\...) pass: \\server\share,
    //server/share, \/host/share, \\?\UNC\..., \??\UNC\..., \\.\ devices and
    relative / drive-relative forms are all rejected, because opening a
    network path can make Windows authenticate to a remote host (NTLM leak).
    """
    if not isinstance(p, str) or not p or "\0" in p:
        return True
    if os.name == "nt":
        return not _DRIVE_ABS_RE.match(p)
    return p.startswith("\\\\") or p.startswith("//") or not os.path.isabs(p)


def _llm_allowed_roots(extra=None):
    """Directories a requested model_path may live under."""
    roots = [r for r in os.environ.get("LEXEES_LLM_ROOTS", "").split(os.pathsep) if r.strip()]
    env_model = os.environ.get("LLM_MODEL_PATH", "").strip()
    if env_model:
        roots.append(os.path.dirname(env_model))
    whisper_dir = os.environ.get("LEXEES_MODELS_DIR", "").strip()
    if whisper_dir:  # <dataDir>/models/whisper -> <dataDir>/models/llm
        roots.append(os.path.join(os.path.dirname(whisper_dir.rstrip("\\/")), "llm"))
    roots.append(os.path.join(os.path.expanduser("~"), ".lexees", "models", "llm"))
    roots.extend(extra or [])
    return [r.strip() for r in roots if isinstance(r, str) and r.strip() and not _is_unc(r.strip())]


def _validate_model_path(model_path, extra_roots=None):
    """Return (path, error). '' means "use LLM_MODEL_PATH"."""
    if model_path is None or model_path == "":
        return "", None
    if not isinstance(model_path, str):
        return None, "model_path must be a string."
    p = model_path.strip()
    if _is_unc(p):
        return None, "model_path must be a local absolute path (no UNC / network paths)."
    if not p.lower().endswith(".gguf"):
        return None, "model_path must be a .gguf file."
    # All lexical checks above run before realpath touches the filesystem. The
    # resolved path is re-checked (a junction may point at a share) and is
    # what gets returned and loaded.
    resolved = os.path.realpath(p)
    if _is_unc(resolved):
        return None, "model_path must not resolve to a UNC / network path."
    real = os.path.normcase(resolved)
    env_model = os.environ.get("LLM_MODEL_PATH", "").strip()
    if env_model and not _is_unc(env_model) and real == os.path.normcase(os.path.realpath(env_model)):
        return resolved, None
    for root in _llm_allowed_roots(extra_roots):
        root_resolved = os.path.realpath(root)
        if _is_unc(root_resolved):
            continue
        r = os.path.normcase(root_resolved)
        try:
            if os.path.commonpath([real, r]) == r:
                return resolved, None
        except ValueError:  # different drives
            continue
    return None, "model_path is outside the allowed model directories."


def _gpu_offload_supported():
    try:
        import llama_cpp
        return bool(llama_cpp.llama_supports_gpu_offload())
    except Exception:
        return False


def _unload_llm():
    global _llm, _llm_key, _llm_eff
    if _llm is not None:
        try:
            _llm.close()
        except Exception:
            pass
    _llm = None
    _llm_key = None
    _llm_eff = None
    gc.collect()
    _empty_cuda_cache()


def _free_vram_gb():
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            free, _total = torch.cuda.mem_get_info()
            return free / (1024 ** 3)
    except Exception:
        pass
    return None


_GIB = 1024 ** 3
LLM_VRAM_OVERHEAD = 1 * _GIB   # compute buffers + CUDA context on top of weights + KV cache
LLM_CTX_FIT_FLOOR = 8192       # the VRAM fit never shrinks the context below this


def _plan_llm_gpu(model_bytes, kv_per_token, n_layers, free_bytes, n_ctx, n_gpu_layers):
    """Fit (n_ctx, n_gpu_layers) into the free VRAM. Returns (n_ctx, n_gpu_layers, note).

    When weights + KV cache overflow VRAM, the Windows driver silently spills
    into system RAM and generation slows 10-100x (a summary then looks hung).
    So: first halve the context (down to LLM_CTX_FIT_FLOOR), then offload only
    as many layers as fit. note is None when nothing had to change.
    Pure function (all sizes in bytes) so it can be tested without a GPU.
    """
    if free_bytes is None or n_gpu_layers == 0 or not model_bytes:
        return n_ctx, n_gpu_layers, None
    layers_known = bool(n_layers) and n_layers > 0
    if n_gpu_layers == -1 or not layers_known or n_gpu_layers >= n_layers:
        frac = 1.0
    else:
        frac = n_gpu_layers / n_layers

    def need(ctx, f):
        return (model_bytes * 1.03 + kv_per_token * ctx) * f + LLM_VRAM_OVERHEAD

    ctx = n_ctx
    floor = min(n_ctx, LLM_CTX_FIT_FLOOR)
    while need(ctx, frac) > free_bytes and ctx // 2 >= floor:
        ctx //= 2
    layers = n_gpu_layers
    if need(ctx, frac) > free_bytes and layers_known:
        per_layer_all = model_bytes * 1.03 + kv_per_token * ctx
        fit = int(n_layers * max(0.0, free_bytes - LLM_VRAM_OVERHEAD) / per_layer_all)
        layers = max(0, min(fit, n_layers))
    if ctx == n_ctx and layers == n_gpu_layers:
        return n_ctx, n_gpu_layers, None
    parts = []
    if ctx != n_ctx:
        parts.append(f"context {n_ctx} -> {ctx}")
    if layers != n_gpu_layers:
        parts.append(f"GPU layers {'all' if n_gpu_layers == -1 else n_gpu_layers} -> {layers}")
    note = (f"Only {free_bytes / _GIB:.1f} GB VRAM free; to avoid spilling into system RAM "
            f"(which makes generation extremely slow) the LLM load was reduced: {', '.join(parts)}. "
            "Free VRAM (turn off GPU diarization, close other GPU apps) or lower the context size in Settings > Models.")
    return ctx, layers, note


def _llm_gpu_shape(Llama, model_path):
    """-> (kv_bytes_per_token, n_layers) from the GGUF header (vocab_only load,
    cheap). Falls back to a size-based KV estimate and unknown layer count."""
    size = os.path.getsize(model_path)
    try:
        md = Llama(model_path=model_path, vocab_only=True, verbose=False).metadata
        arch = md["general.architecture"]
        n_layer = int(md[f"{arch}.block_count"])
        n_head = int(md[f"{arch}.attention.head_count"])
        n_kv = int(md.get(f"{arch}.attention.head_count_kv", n_head))
        head_dim = int(md.get(f"{arch}.attention.key_length", int(md[f"{arch}.embedding_length"]) // n_head))
        return 2 * n_layer * n_kv * head_dim * 2, n_layer   # K+V, fp16
    except Exception:
        return size / 45000, None


def get_llm(model_path=None, n_ctx=None, n_gpu_layers=None):
    """Lazy-load (or swap) the local LLM via llama-cpp-python. Returns the
    Llama instance, or None if no model is configured / the load failed
    (the reason is in _llm_load_error). Callers must hold _llm_lock.

    The model is reloaded when (path, n_ctx, n_gpu_layers) differs from what
    is currently loaded; the old instance is freed first so two big models
    never sit in memory together.
    """
    global _llm, _llm_key, _llm_eff, _llm_fit_note, _llm_load_error, _llm_failed_key, _llm_failed_at, _llm_failed_permanent

    model_path = (model_path or os.environ.get("LLM_MODEL_PATH", "")).strip()
    n_ctx = min(N_CTX_MAX, max(N_CTX_MIN, int(n_ctx))) if n_ctx else DEFAULT_N_CTX
    offload = DEVICE == "cuda" or _gpu_offload_supported()
    if n_gpu_layers is None:
        n_gpu_layers = -1 if offload else 0
    else:
        n_gpu_layers = max(-1, int(n_gpu_layers)) if offload else 0
    key = (model_path, n_ctx, n_gpu_layers)

    if _llm is not None and _llm_key == key:
        return _llm
    if _llm is None and _llm_failed_key == key and (
            _llm_failed_permanent or time.monotonic() - _llm_failed_at < LLM_RETRY_AFTER_S):
        return None  # don't hammer a known-bad load; transient failures retry after 30 s

    if not model_path or not os.path.isfile(model_path) or not model_path.lower().endswith(".gguf"):
        _llm_load_error = (
            f"LLM model file is missing or not a .gguf ({model_path or 'unset'}). "
            "Install a model in Settings > Models, rebuild the bundle with the "
            "local LLM enabled, or use an external AI engine (Claude / OpenAI)."
        )
        return None

    try:
        from llama_cpp import Llama
    except (ImportError, RuntimeError, OSError) as e:
        _llm_load_error = (
            f"llama-cpp-python is not usable in this bundle ({e}). "
            "Rebuild with `npm run build:whisper` (0.9.0+) to include it, "
            "or switch AI engine to Claude / OpenAI in Settings."
        )
        _llm_failed_key = key
        _llm_failed_permanent = True
        return None

    # Free the old model (and, on small GPUs, Whisper) before allocating.
    if _llm is not None:
        print(f"\n  Unloading local LLM {os.path.basename(_llm_key[0])} before reload...")
        _unload_llm()
    if n_gpu_layers != 0 and DEVICE == "cuda":
        free_gb = _free_vram_gb()
        if free_gb is not None and free_gb < 12:
            print(f"  [!] Only {free_gb:.1f} GB VRAM free - unloading Whisper before LLM load.")
            unload_whisper()
    eff_ctx, eff_layers, fit_note = n_ctx, n_gpu_layers, None
    if n_gpu_layers != 0 and DEVICE == "cuda":
        try:
            free = _free_vram_gb()
            if free is not None:
                kv_per_token, n_layers = _llm_gpu_shape(Llama, model_path)
                eff_ctx, eff_layers, fit_note = _plan_llm_gpu(
                    os.path.getsize(model_path), kv_per_token, n_layers, free * _GIB, n_ctx, n_gpu_layers)
        except Exception as e:  # the guard must never block a load
            print(f"  [!] VRAM fit check skipped: {e}")
    if fit_note:
        print(f"  [!] {fit_note}")

    print(f"\n  Loading local LLM {os.path.basename(model_path)} (n_ctx={eff_ctx}, n_gpu_layers={eff_layers})...")
    print("  (large models can take a minute or more to load)\n")
    kwargs = dict(model_path=model_path, n_ctx=eff_ctx, n_gpu_layers=eff_layers, verbose=False)
    try:
        import inspect
        wants_flash = eff_layers != 0 and "flash_attn" in inspect.signature(Llama.__init__).parameters
    except Exception:
        wants_flash = False
    try:
        try:
            _llm = Llama(**kwargs, flash_attn=True) if wants_flash else Llama(**kwargs)
        except Exception as e:
            if not wants_flash:
                raise
            print(f"  [!] flash_attn load failed ({e}); retrying without it.")
            gc.collect()
            _llm = Llama(**kwargs)
        _llm_key = key
        _llm_eff = (eff_ctx, eff_layers)
        _llm_fit_note = fit_note
        _llm_load_error = None
        _llm_failed_key = None
        print("  [OK] Local LLM ready.\n")
        return _llm
    except Exception as e:
        _llm = None
        _llm_key = None
        gc.collect()
        msg = f"Failed to load local LLM: {e}"
        if any(t in str(e).lower() for t in ("out of memory", "cudamalloc", "alloc", "memory")):
            msg += (" (likely out of memory - lower the context size or GPU layers in "
                    "Settings > Models, or choose a smaller model)")
        _llm_load_error = msg
        _llm_failed_key = key
        _llm_failed_at = time.monotonic()
        _llm_failed_permanent = False
        print(f"  [!] {_llm_load_error}\n")
        return None


class _GenerationCancelled(Exception):
    """The HTTP client disconnected while the LLM was generating."""


@app.post("/v1/ai/chat")
async def ai_chat(request: Request):
    """OpenAI-compatible chat endpoint for the local LLM.

    Accepts the same shape `server.js` already uses for Claude / OpenAI:
      { messages: [{role, content}, ...], system?, max_tokens?, temperature?,
        response_format?: {"type": "json_object"} }

    Returns:
      { text: "...", raw: <llama-cpp completion object> }

    When response_format.type == "json_object", we enable grammar-based
    constrained decoding so the model can ONLY emit valid JSON. Critical
    for Lexees's summary prompt — without it, smaller models often wrap
    JSON in markdown code fences or trail off mid-object.

    ── Why the asyncio.run_in_executor wrappers ──
    Both the initial GGUF load (Llama(...) inside get_llm) and the inference
    call (llm.create_chat_completion(...)) are blocking CPU-bound Python
    calls. Without offloading, they freeze uvicorn's event loop for 30+s
    during the first load, which means /v1/audio/transcriptions and every
    other endpoint stops responding. We saw this in 0.9.2: transcribe
    requests started failing with "Failed to fetch" the moment a user
    selected Local for the AI engine, because the LLM load blocked
    everything else. Run-in-executor uses the default ThreadPoolExecutor,
    so the heavy work runs on a worker thread and the event loop stays
    free to handle other requests.
    """
    ctype = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if ctype != "application/json":
        return JSONResponse(
            {"error": {"message": "Content-Type must be application/json."}},
            status_code=415,
        )
    try:
        body = await request.json()
    except Exception:
        body = None
    if not isinstance(body, dict):
        return JSONResponse({"error": {"message": "Body must be a JSON object."}}, status_code=400)
    loop = asyncio.get_event_loop()

    # model_path is confined to the allowed model directories. server.js may
    # send the folders it resolved from settings (model_roots); those are only
    # honoured when the caller proved it is server.js via the shared token.
    # Without a token (legacy run.cmd launch) any local process can call us, so
    # only the bundled LLM_MODEL_PATH default is used: request model_path and
    # model_roots are ignored.
    extra_roots = body.get("model_roots") if SIDECAR_TOKEN else None
    if not isinstance(extra_roots, list):
        extra_roots = None
    model_path, path_err = _validate_model_path(body.get("model_path") if SIDECAR_TOKEN else None, extra_roots)
    if path_err:
        return JSONResponse({"error": {"message": path_err}}, status_code=400)
    try:
        n_ctx = body.get("n_ctx")
        n_ctx = min(N_CTX_MAX, max(N_CTX_MIN, int(n_ctx))) if n_ctx else None
        n_gpu_layers = body.get("n_gpu_layers")
        n_gpu_layers = max(-1, int(n_gpu_layers)) if n_gpu_layers is not None else None
    except (TypeError, ValueError):
        return JSONResponse({"error": {"message": "n_ctx / n_gpu_layers must be integers."}}, status_code=400)

    messages = body.get("messages") or []
    if body.get("system"):
        messages = [{"role": "system", "content": str(body["system"])}] + messages
    if not messages:
        return JSONResponse(
            {"error": {"message": "messages[] is required."}},
            status_code=400,
        )

    max_tokens  = int(body.get("max_tokens", 2000))
    temperature = float(body.get("temperature", 0.3))
    response_format = body.get("response_format") or {}
    rf_type = (response_format.get("type") or "").lower() if isinstance(response_format, dict) else ""

    kwargs = dict(
        messages=messages,
        max_tokens=max_tokens,
        temperature=temperature,
        # Small models loop on summaries (the same sentence/item over and over);
        # a mild repeat penalty plus nucleus sampling breaks the loops without
        # hurting the JSON structure.
        repeat_penalty=float(body.get("repeat_penalty", 1.1)),
        top_p=float(body.get("top_p", 0.9)),
    )
    if rf_type == "json_object":
        # llama-cpp-python's grammar-constrained sampling for JSON.
        kwargs["response_format"] = {"type": "json_object"}

    # Set when the HTTP client goes away (server.js timed out / the app closed
    # the request). Generation is streamed so it can stop within one token
    # instead of grinding on for minutes while holding _llm_lock and the GPU.
    cancel = threading.Event()

    def _load_and_infer():
        # Load/swap and inference share one lock: a model swap must never free
        # an instance another request is still generating on. Runs on a worker
        # thread so uvicorn keeps serving other endpoints in parallel.
        with _llm_lock:
            if cancel.is_set():
                raise _GenerationCancelled()
            llm = get_llm(model_path, n_ctx, n_gpu_layers)
            if llm is None:
                # Read the error inside the lock: another request may overwrite it.
                return None, _llm_load_error
            stream = llm.create_chat_completion(**kwargs, stream=True)
            parts, n_out = [], 0
            try:
                for chunk in stream:
                    if cancel.is_set():
                        raise _GenerationCancelled()
                    delta = ((chunk.get("choices") or [{}])[0].get("delta") or {}).get("content")
                    if delta:
                        parts.append(delta)
                        n_out += 1
            finally:
                close = getattr(stream, "close", None)
                if close:
                    close()
            try:   # llama.cpp keeps prompt + completion in n_tokens
                n_in = max(0, int(llm.n_tokens) - n_out)
            except Exception:
                n_in = 0
            result = {
                "choices": [{"message": {"content": "".join(parts)}}],
                "usage": {"prompt_tokens": n_in, "completion_tokens": n_out},
            }
            return result, _llm_key[0]

    async def _watch_disconnect():
        try:
            while True:
                await asyncio.sleep(1.0)
                if await request.is_disconnected():
                    cancel.set()
                    return
        except Exception:
            return  # no disconnect detection: fall back to run-to-completion

    task = loop.run_in_executor(None, _load_and_infer)
    watcher = asyncio.ensure_future(_watch_disconnect())
    try:
        result, loaded_path = await task
    except _GenerationCancelled:
        print("  [!] Client disconnected - local LLM generation cancelled.")
        return JSONResponse({"error": {"message": "Request cancelled by client."}}, status_code=499)
    except Exception as e:
        return JSONResponse(
            {"error": {"message": f"Local LLM inference failed: {e}"}},
            status_code=500,
        )
    finally:
        watcher.cancel()
    if result is None:
        return JSONResponse(
            {"error": {"message": loaded_path or "Local LLM unavailable."}},
            status_code=503,
        )

    text = result["choices"][0]["message"]["content"] if result.get("choices") else ""

    # Mirror the OpenAI/Claude proxy's response shape so server.js can treat
    # all three engines identically — `data.text` is what the renderer reads,
    # `data.raw.usage` is what cost-calc reads (zeroed out for local).
    usage = result.get("usage", {}) or {}
    return JSONResponse({
        "text": text,
        "raw": {
            "model": os.path.basename(loaded_path) if loaded_path else (result.get("model") or "local-llm"),
            "usage": {
                "input_tokens":  usage.get("prompt_tokens", 0),
                "output_tokens": usage.get("completion_tokens", 0),
                # OpenAI-style aliases so the existing cost calculator finds them
                "prompt_tokens":     usage.get("prompt_tokens", 0),
                "completion_tokens": usage.get("completion_tokens", 0),
            },
            "_local": True,
            "n_ctx": _llm_eff[0] if _llm_eff else None,
            "fit_note": _llm_fit_note,
        },
    })


@app.get("/v1/health")
def health():
    """Lightweight health probe used by Electron's pre-flight before piping
    audio. Returns enough metadata for the renderer to decide which features
    to expose (e.g. "Diarize" toggle is greyed out when diarization isn't
    bundled). Cheap — does NOT load the model, just reports what's wired up.
    """
    # Check whether pyannote is importable. We do this lazily because a fresh
    # interpreter doesn't actually need pyannote loaded for plain transcription.
    diarization_available = False
    try:
        import pyannote.audio  # noqa: F401
        diarization_available = True
    except Exception:
        # ImportError, or a broken pyannote/torchaudio pairing (AttributeError
        # at import) - either way diarization is unusable, but /v1/health must not 500.
        pass

    gpu_available = False
    try:
        import torch  # type: ignore
        gpu_available = bool(torch.cuda.is_available())
    except ImportError:
        pass

    # Local LLM availability: importable + path exists. We don't actually
    # load the model here (that's expensive); /v1/ai/chat lazy-loads on
    # first use. This is a pre-check the renderer can use to decide whether
    # the "Local" option in the AI engine picker should be enabled.
    llama_installed = False
    try:
        import llama_cpp  # noqa: F401
        llama_installed = True
    except (ImportError, RuntimeError, OSError):
        pass
    env_llm_path = os.environ.get("LLM_MODEL_PATH", "").strip()
    llm_key = _llm_key  # snapshot: a concurrent swap may reset the global mid-read
    llm_loaded = _llm is not None and llm_key is not None
    llm_available = llama_installed and (llm_loaded or bool(env_llm_path and os.path.isfile(env_llm_path)))

    whisper_loaded = bool(_whisper_cache)

    return {
        "ok": True,
        "device": DEVICE,
        "model": MODEL_PATH or MODEL,
        "whisper": {
            "model": _whisper_active["model"],
            "device": DEVICE,
            "compute_type": _whisper_active["compute_type"],
            "loaded": whisper_loaded,
        },
        "llm": {
            "available": llm_available,
            "llama_cpp_installed": llama_installed,
            "loaded": llm_loaded,
            "model_path": llm_key[0] if llm_loaded else (env_llm_path or None),
            "n_ctx": (_llm_eff[0] if _llm_eff else llm_key[1]) if llm_loaded else None,
            "n_gpu_layers": (_llm_eff[1] if _llm_eff else llm_key[2]) if llm_loaded else None,
            "vram_note": _llm_fit_note if llm_loaded else None,
            "gpu_offload_supported": _gpu_offload_supported(),
            "error": _llm_load_error,
        },
        "diarization_available": diarization_available,
        "gpu_available": gpu_available,
        "local_llm_available": llm_available,
        "bundle": {
            "diarization": os.environ.get("LEXEES_DIARIZATION_BUNDLED", "0") == "1",
            "gpu":         os.environ.get("LEXEES_GPU_BUNDLED",         "0") == "1",
            "local_llm":   os.environ.get("LEXEES_LLM_BUNDLED",         "0") == "1",
        },
    }


# ───────────────────────────────────────────────────────────────────────
# Live captions + voice embeddings
# ───────────────────────────────────────────────────────────────────────
# The renderer cuts the microphone stream into utterances at pauses and posts
# each one (16 kHz mono PCM16 WAV) here. We answer with the text and, when
# asked, a speaker embedding (pyannote's wespeaker model) that the renderer
# uses to tell speakers apart and to recognise enrolled voices. Decoding is
# greedy (beam 1) and VAD-free: the clip is already one utterance.
import io
import wave
from urllib.parse import unquote
import numpy as np

EMBED_MODEL = "pyannote/wespeaker-voxceleb-resnet34-LM"
_EMBED_RETRY_S = 60
_embedder = None
_embedder_error = None
_embedder_failed_at = 0.0
_embed_lock = threading.Lock()
_live_big_model_failed_at = 0.0
_LIVE_JUNK_RE = re.compile(
    r"(thanks? for watching|thank you for watching|subtitles? by|amara\.org|"
    r"ευχαριστούμε που παρακολουθήσατε|υπότιτλοι)", re.IGNORECASE)


@contextmanager
def _hide_lazy_modules():
    """Loading a pyannote model makes pytorch-lightning call inspect.stack(),
    which probes every module in sys.modules. SpeechBrain's lazy-import stubs
    answer that probe by inspecting the stack again -> "RecursionError: maximum
    recursion depth exceeded". Take the stubs out of sys.modules while the model
    loads and put them back afterwards."""
    held = {}
    for name, mod in list(sys.modules.items()):
        if type(mod).__name__ in ("LazyModule", "DeprecatedModuleRedirect") or hasattr(type(mod), "ensure_module"):
            held[name] = sys.modules.pop(name, None)
    try:
        yield
    finally:
        for name, mod in held.items():
            if mod is not None:
                sys.modules.setdefault(name, mod)


def _get_embedder(hf_token):
    """(embedder, None) or (None, error). A failed load is not retried for a
    minute so a missing token / offline machine does not stall every utterance."""
    global _embedder, _embedder_error, _embedder_failed_at
    with _embed_lock:
        if _embedder is not None:
            return _embedder, None
        if _embedder_error and time.monotonic() - _embedder_failed_at < _EMBED_RETRY_S:
            return None, _embedder_error
        try:
            import torch
            from pyannote.audio.pipelines.speaker_verification import PretrainedSpeakerEmbedding
            _allow_pyannote_checkpoint_globals()
            with _hide_lazy_modules():
                _embedder = PretrainedSpeakerEmbedding(
                    EMBED_MODEL, device=torch.device("cpu"), use_auth_token=(hf_token or None))
            _embedder_error = None
            print(f"  [OK] voice embedding model ready ({EMBED_MODEL}, CPU)")
            return _embedder, None
        except Exception as e:
            _embedder_error = f"{type(e).__name__}: {e}"[:300]
            _embedder_failed_at = time.monotonic()
            print(f"  [!] Voice embedding model unavailable: {_embedder_error}")
            return None, _embedder_error


def _embed_audio(audio, hf_token):
    """-> (unit-length embedding list | None, error | None)."""
    if audio.shape[0] < 16000:          # < 1 s: too little voice for a stable embedding
        return None, "clip shorter than 1 s"
    emb, err = _get_embedder(hf_token)
    if emb is None:
        return None, err
    try:
        import torch
        with torch.inference_mode():
            out = emb(torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32))[None, None, :])
        vec = np.asarray(out, dtype=np.float64).reshape(-1)
        norm = float(np.linalg.norm(vec))
        if not np.isfinite(norm) or norm == 0.0:
            return None, "empty embedding"
        return (vec / norm).tolist(), None
    except Exception as e:
        return None, f"{type(e).__name__}: {e}"[:300]


def _decode_wav16k(data: bytes):
    with wave.open(io.BytesIO(data), "rb") as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != 16000:
            raise ValueError("Expected a 16 kHz mono 16-bit PCM WAV.")
        raw = w.readframes(w.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def _live_decode(name, models_dir, audio, lang, prompt):
    with use_whisper(name, models_dir) as model:
        kw = _decode_kwargs(_TRANSCRIBE_PARAMS, lang, prompt, False)
        kw["beam_size"] = 1
        if "vad_filter" in _TRANSCRIBE_PARAMS:
            kw["vad_filter"] = False
        segs, info = model.transcribe(audio, **kw)
        segs = list(segs)
        if lang is None and getattr(info, "language", None) not in ("el", "en"):
            kw2 = dict(kw, language="el")
            kw2.pop("multilingual", None)
            kw2.pop("language_detection_segments", None)
            segs, info = model.transcribe(audio, **kw2)
            segs = list(segs)
        return segs, info


def _live_big_model_ready(models_dir):
    """True when the big GPU model can be used without a download: already loaded,
    or its weights are in the models folder. A live caption must never wait for a
    1.5 GB download (or evict the summary model for a model that is not there)."""
    model_id, _label, _local = _resolve_whisper_model(AUTO_GPU_MODEL)
    if (model_id, DEVICE, _COMPUTE_ENV or "auto") in _whisper_cache:
        return True
    if not models_dir or "/" not in model_id:
        return False
    snaps = os.path.join(models_dir, "models--" + model_id.replace("/", "--"), "snapshots")
    try:
        return any(os.path.isfile(os.path.join(snaps, d, "model.bin")) for d in os.listdir(snaps))
    except OSError:
        return False


def _live_run(name, models_dir, audio, lang, prompt):
    global _live_big_model_failed_at
    if name in ("", "auto") and DEVICE == "cuda" and AUTO_GPU_MODEL \
            and time.monotonic() - _live_big_model_failed_at > 300 \
            and _live_big_model_ready(models_dir):
        try:
            return _live_decode(AUTO_GPU_MODEL, models_dir, audio, lang, prompt)
        except Exception as e:
            _live_big_model_failed_at = time.monotonic()
            print(f"  [!] Live captions: could not use '{AUTO_GPU_MODEL}' ({e}); using the bundled model.")
    return _live_decode(name, models_dir, audio, lang, prompt)


@app.post("/v1/live/transcribe")
async def live_transcribe(
    request: Request,
    x_whisper_model: str = Header(default=""),
    x_live_language: str = Header(default=""),
    x_live_prompt: str = Header(default=""),
    x_live_embed: str = Header(default=""),
    x_hf_token: str = Header(default=""),
):
    name = (x_whisper_model or "").strip()
    if name not in _WHISPER_MODEL_ALLOWLIST:
        return JSONResponse({"error": {"message": f"Unsupported X-Whisper-Model {name!r}."}}, status_code=400)
    body = await request.body()
    if not body or len(body) > 8 * 1024 * 1024:
        return JSONResponse({"error": {"message": "Send one utterance (<= 8 MB) as a WAV body."}}, status_code=400)
    try:
        audio = _decode_wav16k(body)
    except Exception as e:
        return JSONResponse({"error": {"message": f"Bad WAV: {e}"}}, status_code=400)

    lang = (x_live_language or "").strip()
    if lang.lower() in ("", "auto", "el-en"):
        lang = None
    prompt = unquote(x_live_prompt or "").strip() or None
    want_embed = (x_live_embed or "").lower() in ("1", "true", "yes")
    hf_token = x_hf_token or ENV_HF_TOKEN
    models_dir = os.environ.get("LEXEES_MODELS_DIR", "")
    loop = asyncio.get_event_loop()

    def _text_job():
        segs, info = _live_run(name, models_dir, audio, lang, prompt)
        keep = []
        for s in _clean_segments(segs):
            if _LIVE_JUNK_RE.search(s["text"]):
                continue
            keep.append({"start": s["start"], "end": s["end"], "text": s["text"]})
        return keep, getattr(info, "language", None)

    try:
        if want_embed:
            (segments, language), (embedding, embed_err) = await asyncio.gather(
                loop.run_in_executor(None, _text_job),
                loop.run_in_executor(None, _embed_audio, audio, hf_token),
            )
        else:
            (segments, language) = await loop.run_in_executor(None, _text_job)
            embedding, embed_err = None, None
    except Exception as e:
        print(f"  [!] Live transcription failed: {e}")
        return JSONResponse({"error": {"message": f"Live transcription failed: {e}"}}, status_code=500)

    return JSONResponse({
        "text": " ".join(s["text"] for s in segments).strip(),
        "segments": segments,
        "language": language,
        "duration": float(audio.shape[0]) / 16000.0,
        "embedding": embedding,
        "embedder": EMBED_MODEL if embedding else None,
        "embedder_error": embed_err if (want_embed and not embedding) else None,
    })


if __name__ == "__main__":
    import uvicorn
    # Bind to localhost only when invoked from the Lexees bundle — exposing
    # this on 0.0.0.0 is fine for dev use, but for an end-user Windows
    # install the server should NOT be reachable from other machines.
    # WHISPER_HOST lets the launcher override the default.
    host = os.environ.get("WHISPER_HOST", "127.0.0.1")
    # Startup banner: surfaces which features this bundle has so users
    # browsing the log can confirm GPU / diarization availability without
    # having to make a transcription request.
    diar_bundled = os.environ.get("LEXEES_DIARIZATION_BUNDLED", "0") == "1"
    gpu_bundled  = os.environ.get("LEXEES_GPU_BUNDLED", "0") == "1"
    print(f"\n  [OK] Lexees Whisper server listening on http://{host}:{PORT}")
    print(f"       device:        {DEVICE}")
    print(f"       model:         {MODEL_PATH or MODEL}")
    print(f"       diarization:   {'bundled' if diar_bundled else 'not bundled'}")
    print(f"       gpu support:   {'bundled' if gpu_bundled else 'cpu-only build'}")
    print()
    uvicorn.run(app, host=host, port=PORT)
