"""
Builds a self-contained Whisper + diarization bundle for the Lexees Windows
installer.

Outputs everything under ./whisper-bundle/ in the project root. The structure
is exactly what electron-builder's `extraResources` picks up and what
electron/main.mjs's auto-spawn logic expects:

  whisper-bundle/
    python/                  ← portable Python 3.11 embeddable distribution
      python.exe
      python311.dll
      Lib/site-packages/     ← faster-whisper + pyannote.audio + torch + deps
      ...
    models/
      faster-whisper-small/  ← pre-downloaded Whisper model (no HF call at runtime)
        config.json
        model.bin
        tokenizer.json
        vocabulary.txt
    hf-cache/                ← pre-populated HuggingFace cache used by pyannote
                               so the diarization model loads from disk too
    whisper_server.py        ← copy of the script from project root
    run.cmd                  ← convenience launcher

How it works (Windows, run from project root):

    set HUGGINGFACE_TOKEN=hf_xxx...                  # required for diarization model
    py -3.11 scripts/build-whisper-bundle.py
    # or to skip diarization (smaller bundle, no HF token needed):
    py -3.11 scripts/build-whisper-bundle.py --no-diarization
    # or to ship CPU-only PyTorch (smaller bundle, no GPU transcription):
    py -3.11 scripts/build-whisper-bundle.py --no-gpu

The script:

  1. Downloads the Python 3.11 Windows embeddable zip from python.org and
     extracts it into whisper-bundle/python/.
  2. Patches python311._pth so site-packages works.
  3. Bootstraps pip via get-pip.py.
  4. Installs the transcription stack: faster-whisper + ctranslate2 +
     fastapi + uvicorn + av (audio decoding).
  5. Unless --no-gpu: installs PyTorch + torchaudio with CUDA wheels (~2.5 GB)
     so faster-whisper auto-detects CUDA at runtime and so pyannote can run
     diarization on GPU when available.
  6. Unless --no-diarization: installs pyannote.audio and downloads the
     gated speaker-diarization-3.1 model. Requires HUGGINGFACE_TOKEN in the
     environment and prior terms acceptance on the HF model page.
  7. Downloads the Systran/faster-whisper-small Whisper model.
  8. Copies whisper_server.py into the bundle.
  9. Writes run.cmd for manual debugging.

Bundle size by configuration:

  Full (default):              ~3.8 GB    (GPU + diarization)
  --no-diarization:            ~2.9 GB    (GPU transcription only)
  --no-gpu:                    ~1.6 GB    (CPU diarization)
  --no-gpu --no-diarization:   ~1.2 GB    (CPU transcription only)

The build itself takes 20–60 minutes depending on flags — most of it is
PyTorch (~2.5 GB download) and the two model downloads (~900 MB total).

Notes for non-Windows hosts:

  The portable distribution is Windows-only. The pip wheels we install are
  also win_amd64. This script will refuse to run on Linux/macOS — for those
  platforms a system Python install is the recommended path.

Notes on the diarization HF token:

  Pyannote's speaker-diarization-3.1 is gated. Before this build runs you
  must:
    a) Visit huggingface.co/pyannote/speaker-diarization-3.1 (logged into HF).
    b) Click "Agree" on the terms page.
    c) Create a personal access token with "read" scope at
       huggingface.co/settings/tokens.
    d) Set HUGGINGFACE_TOKEN in your shell before running this script:
         setx HUGGINGFACE_TOKEN hf_yourTokenHere    (persistent on Windows)
         set  HUGGINGFACE_TOKEN=hf_yourTokenHere    (current shell only)
  If the token is missing or the terms aren't accepted, the diarization
  download step fails with a clear error and the build exits non-zero. You
  can re-run with --no-diarization to get a smaller bundle without that
  feature.
"""

import argparse
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
BUNDLE_DIR   = PROJECT_ROOT / "whisper-bundle"
PYTHON_DIR   = BUNDLE_DIR / "python"
MODELS_DIR   = BUNDLE_DIR / "models"
HF_CACHE_DIR = BUNDLE_DIR / "hf-cache"
SCRIPT_SRC   = PROJECT_ROOT / "whisper_server.py"
SCRIPT_DST   = BUNDLE_DIR / "whisper_server.py"
RUN_CMD      = BUNDLE_DIR / "run.cmd"

# Pin the Python version so the bundle is reproducible. 3.11 is chosen because
# faster-whisper / ctranslate2 / torch all have stable wheels for it.
PYTHON_VERSION = "3.11.9"
PYTHON_EMBED_URL = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip"
GET_PIP_URL = "https://bootstrap.pypa.io/get-pip.py"

# faster-whisper model on HuggingFace. Systran is the upstream CTranslate2
# conversion that the faster-whisper library expects. "small" is the
# CPU-friendly default; ~488 MB on disk. The CTranslate2 format works on both
# CPU and CUDA backends so we don't need a GPU-specific variant.
WHISPER_REPO  = "Systran/faster-whisper-small"
WHISPER_LOCAL = MODELS_DIR / "faster-whisper-small"

# Pyannote speaker diarization. Gated on HF — needs token + terms acceptance.
PYANNOTE_REPO = "pyannote/speaker-diarization-3.1"
# Pyannote's pipeline references a second segmentation model — we pre-download
# both so runtime never hits the network.
PYANNOTE_SEG_REPO = "pyannote/segmentation-3.0"

# Local LLM for the AI summary step (0.9.0+). Qwen2.5-3B-Instruct quantised
# to Q4_K_M — ~2 GB GGUF, multilingual including Greek, fast enough to
# summarise meeting transcripts in seconds on GPU / tens of seconds on CPU.
# We download just the single Q4_K_M file from the official Qwen GGUF repo
# rather than snapshot_download (which would also pull bf16/q8 variants we
# don't ship).
QWEN_REPO     = "Qwen/Qwen2.5-3B-Instruct-GGUF"
QWEN_FILENAME = "qwen2.5-3b-instruct-q4_k_m.gguf"
QWEN_LOCAL    = MODELS_DIR / "qwen2.5-3b-instruct"

# Core transcription stack — always installed regardless of flags.
BASE_PIP_PACKAGES = [
    "faster-whisper==1.2.1",
    "fastapi==0.115.0",
    "uvicorn[standard]==0.30.6",
    "python-multipart==0.0.9",
    "huggingface_hub==0.24.7",
]

# PyTorch CUDA wheels. These are huge (~2.5 GB combined) but enable GPU
# transcription via ctranslate2's CUDA backend AND GPU diarization via
# pyannote. CPU-only fallback is automatic at runtime if no NVIDIA driver
# is present, so this works for users with or without a GPU.
GPU_PIP_PACKAGES = [
    # The official index URL with CUDA 12.1 wheels. Sized by torch's own
    # release notes — these are the canonical wheels for Windows GPU users.
    # cu128 (torch 2.8.0): cu121/2.4.1 has no Blackwell (RTX 50xx, sm_120)
    # kernels. 2.8.0 is the last torchaudio that still has AudioMetaData,
    # which pyannote.audio 3.3.1 needs (torchaudio >= 2.9 removed it).
    ("torch==2.8.0+cu128",       "https://download.pytorch.org/whl/cu128"),
    ("torchaudio==2.8.0+cu128",  "https://download.pytorch.org/whl/cu128"),
]
# CPU-only PyTorch — used when --no-gpu is passed. Much smaller (~200 MB)
# but means GPU transcription/diarization isn't available.
CPU_PIP_PACKAGES = [
    ("torch==2.4.1",       None),
    ("torchaudio==2.4.1",  None),
]

# Diarization stack — installed unless --no-diarization. pyannote.audio
# pulls in PyTorch transitively, so if --no-gpu was passed we explicitly
# install CPU torch first to pin the version.
DIARIZE_PIP_PACKAGES = [
    "pyannote.audio==3.3.1",
    # huggingface_hub 1.x removed the use_auth_token kwarg pyannote 3.3.1 passes.
    "huggingface_hub==0.36.2",
    # pyannote.audio 3.3.1 imports matplotlib at module level (tasks/segmentation
    # mixins), but newer pyannote.core/metrics made it an optional extra, so pip
    # no longer installs it transitively -> "No module named 'matplotlib'" when
    # the diarization pipeline loads.
    "matplotlib",
]

# Local LLM via llama-cpp-python (0.9.0+). The PyPI wheel is CPU-only.
# For CUDA support, abetlen publishes pre-built CUDA wheels at a separate
# index. Coverage across (version × CUDA × Python) is uneven; in 0.9.1 we
# moved from 0.3.2/cu121 (no win_amd64/cp311 wheel — pip fell back to the
# source dist and tried to build from scratch, which fails without
# scikit-build-core + CUDA toolkit + a C++ compiler) to 0.3.5/cu124 (which
# has the wheel we need). cu124 wheels work on any system with a CUDA 12.x
# driver — NVIDIA drivers are forward-compatible, so cu124 wheels load on
# cu121-capable hardware just fine.
#
# We always pass --only-binary=:all: to pip, so if a wheel isn't available
# the install fails fast with a clear error instead of silently downloading
# a source tarball and crashing on a missing build tool.
LLM_VERSION = "0.3.4"
LLM_PIP_PACKAGES_CPU = [
    (f"llama-cpp-python=={LLM_VERSION}",
     "https://abetlen.github.io/llama-cpp-python/whl/cpu"),
]
LLM_PIP_PACKAGES_GPU = [
    (f"llama-cpp-python=={LLM_VERSION}",
     "https://abetlen.github.io/llama-cpp-python/whl/cu124"),
]


def banner(msg):
    print()
    print("─" * 60)
    print(f"  {msg}")
    print("─" * 60)


def die(msg, code=1):
    print(f"\n[!] {msg}", file=sys.stderr)
    sys.exit(code)


def ensure_windows():
    if sys.platform != "win32":
        die(
            "This script builds a Windows portable distribution and only "
            "runs on Windows. For Linux/macOS, install faster-whisper into "
            "your system Python and run whisper_server.py directly."
        )


def download(url, dest):
    print(f"  ↓ {url}")
    print(f"  → {dest}")
    urllib.request.urlretrieve(url, dest)


def parse_args():
    p = argparse.ArgumentParser(description="Build the Lexees Whisper bundle.")
    p.add_argument(
        "--no-gpu",
        action="store_true",
        help="Install CPU-only PyTorch (~200 MB) instead of CUDA wheels (~2.5 GB). "
             "Smaller bundle, but local transcription and diarization will not use GPU.",
    )
    p.add_argument(
        "--no-diarization",
        action="store_true",
        help="Skip pyannote.audio + the speaker-diarization-3.1 model. Smaller bundle, "
             "no diarization. Doesn't require an HF token.",
    )
    p.add_argument(
        "--no-local-llm",
        action="store_true",
        help="Skip llama-cpp-python + the Qwen2.5-3B-Instruct GGUF model (~2 GB). "
             "Smaller bundle, but the 'Local' option in the AI engine picker "
             "will return 503. Local transcription via Whisper is unaffected.",
    )
    p.add_argument(
        "--keep",
        action="store_true",
        help="Reuse an existing whisper-bundle/ directory instead of wiping it. "
             "Useful when re-running after a download interruption.",
    )
    return p.parse_args()


def step_download_python(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Download Python {PYTHON_VERSION} embeddable distribution")
    if (PYTHON_DIR / "python.exe").exists():
        print("  ✓ python.exe already present — skipping download.")
        return
    PYTHON_DIR.mkdir(parents=True, exist_ok=True)
    zip_path = BUNDLE_DIR / f"python-{PYTHON_VERSION}-embed-amd64.zip"
    download(PYTHON_EMBED_URL, zip_path)
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(PYTHON_DIR)
    zip_path.unlink()
    # Patch python311._pth so the embed loads site-packages from its own
    # Lib/site-packages dir. The default file has `import site` commented out.
    pth = PYTHON_DIR / "python311._pth"
    if pth.exists():
        contents = pth.read_text(encoding="utf-8")
        contents = contents.replace("#import site", "import site")
        pth.write_text(contents, encoding="utf-8")
        print("  ✓ Patched python311._pth (import site enabled)")
    else:
        print("  [!] python311._pth not found — embeddable layout may have changed")


def step_install_pip(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Bootstrap pip into the embeddable")
    py = PYTHON_DIR / "python.exe"
    # Check if pip is already installed (re-run with --keep).
    if subprocess.call(
        [str(py), "-m", "pip", "--version"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ) == 0:
        print("  ✓ pip already installed — skipping bootstrap.")
        return
    get_pip = BUNDLE_DIR / "get-pip.py"
    download(GET_PIP_URL, get_pip)
    # PYTHONNOUSERSITE=1 here too so the pip-bootstrap installer doesn't
    # itself read user-site-packages on the build host.
    subprocess.check_call([str(py), str(get_pip)], env=isolated_python_env())
    get_pip.unlink()
    print("  ✓ pip installed inside the embeddable")


def isolated_python_env():
    """Return an environment dict that isolates the embeddable Python from
    every other Python install on the build host.

    Without this, the embeddable's `site` module discovers the build host's
    user-site-packages (typically `%APPDATA%\\Python\\Python311\\site-packages`
    or `%LOCALAPPDATA%\\Packages\\PythonSoftwareFoundation.Python.3.11_...\\
    LocalCache\\local-packages\\Python311\\site-packages` for Windows-Store
    Python). pip then sees transitive dependencies already satisfied there
    and silently SKIPS installing them into the embeddable's own
    Lib/site-packages — which means the bundle ships with only the top-level
    packages we ask for and is missing ~30 transitive deps (typing-extensions,
    requests, idna, charset-normalizer, ...).

    The bug is invisible during the build (pip cheerfully reports "Successfully
    installed faster-whisper-1.0.3 …") and only surfaces at runtime when the
    end user, on a different machine without those packages, gets a
    ModuleNotFoundError. We hit this in 0.8.7 with `No module named
    'typing_extensions'` because the build host had Windows-Store Python with
    pydantic's deps already user-installed.

    Setting PYTHONNOUSERSITE=1 disables user-site-packages discovery before
    site.py runs. Stripping PYTHONPATH prevents the build host from leaking
    its own sys.path entries into the embeddable. With both, pip sees ONLY
    the embeddable's own Lib/site-packages and installs every dep we need.
    """
    env = dict(os.environ)
    env["PYTHONNOUSERSITE"] = "1"
    env.pop("PYTHONPATH", None)
    env.pop("PYTHONHOME", None)
    return env


def pip_install(py, packages, *, extra_index_url=None, label="packages", only_binary=False):
    """Run pip install with sensible flags.

    `packages` is a list of strings ("name==version"). If `extra_index_url`
    is given, --index-url is added so we hit the PyTorch wheel mirror instead
    of PyPI.

    `only_binary=True` adds `--only-binary=:all:` so pip refuses to build
    from source — useful for packages with native deps (like llama-cpp-python
    or torch) where the source build needs a C++ compiler + system libs
    that the embeddable doesn't have. Without it, pip silently falls back
    to the .tar.gz when no wheel matches, then crashes with a less useful
    error from the build backend.

    Crucially, runs pip with PYTHONNOUSERSITE=1 so the embeddable Python's
    site module doesn't pick up user-site-packages from any other Python
    install on the build host (see `isolated_python_env()`).
    """
    cmd = [
        str(py), "-m", "pip", "install",
        "--no-warn-script-location",
        # --force-reinstall (rather than just --upgrade) so that even when
        # pip thinks the top-level package is already satisfied at the
        # requested version, it still re-resolves and installs every
        # transitive dep. Necessary for fixing up bundles built with the
        # broken 0.8.7-and-earlier pre-PYTHONNOUSERSITE pipeline, which
        # silently skipped any transitive dep that happened to be in the
        # build host's user-site-packages.
        "--force-reinstall",
        "--no-cache-dir",
    ]
    if only_binary:
        cmd += ["--only-binary=:all:"]
    if extra_index_url:
        cmd += ["--index-url", extra_index_url]
        cmd += ["--extra-index-url", "https://pypi.org/simple"]
    cmd += list(packages)
    print(f"  → pip install {' '.join(packages)}")
    subprocess.check_call(cmd, env=isolated_python_env())
    print(f"  ✓ {label} installed ({len(packages)} package{'s' if len(packages) != 1 else ''})")


def step_install_base(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Install transcription stack (faster-whisper + uvicorn + deps)")
    py = PYTHON_DIR / "python.exe"
    pip_install(py, BASE_PIP_PACKAGES, label="transcription stack")


def step_install_torch(step_no, total_steps, *, gpu):
    if gpu:
        banner(f"{step_no}/{total_steps}  Install PyTorch CUDA wheels (~2.5 GB — slowest step)")
        py = PYTHON_DIR / "python.exe"
        # The CUDA wheels live at a separate index. Install in one go so pip
        # resolves the matching torchaudio CUDA build.
        pkgs = [name for (name, _) in GPU_PIP_PACKAGES]
        idx  = GPU_PIP_PACKAGES[0][1]  # all entries share the same index
        pip_install(py, pkgs, extra_index_url=idx, label="PyTorch CUDA")
    else:
        banner(f"{step_no}/{total_steps}  Install PyTorch CPU wheels (~200 MB)")
        py = PYTHON_DIR / "python.exe"
        pkgs = [name for (name, _) in CPU_PIP_PACKAGES]
        pip_install(py, pkgs, label="PyTorch CPU")


def step_install_diarize(step_no, total_steps, *, gpu=True):
    banner(f"{step_no}/{total_steps}  Install pyannote.audio (speaker diarization)")
    py = PYTHON_DIR / "python.exe"
    # pip_install uses --force-reinstall, which re-resolves torch/torchaudio too.
    # Without the exact pins (and the CUDA index) in THIS invocation pip replaces
    # the CUDA wheels with the newest CPU wheels from PyPI (seen: torch 2.15.0,
    # torchaudio 2.11.1 -> no GPU, and no AudioMetaData for pyannote 3.3.1).
    torch_spec = GPU_PIP_PACKAGES if gpu else CPU_PIP_PACKAGES
    pins = [name for (name, _) in torch_spec]
    pip_install(py, DIARIZE_PIP_PACKAGES + pins, extra_index_url=torch_spec[0][1],
                label="pyannote.audio")


# The abetlen cu124 wheel ships ggml-cuda.dll but NOT the CUDA runtime/cuBLAS
# DLLs it imports, so llama.dll fails to load ("Could not find module ...")
# on machines without a CUDA toolkit. Fetch them from NVIDIA's pip wheels and
# drop them next to llama.dll. CUDA 12.9 (not 12.4) on purpose: cuBLAS 12.4 has
# no Blackwell (RTX 50xx, sm_120) kernels; the DLL names are stable across 12.x.
CUDA_RUNTIME_WHEELS = ["nvidia-cuda-runtime-cu12==12.9.79", "nvidia-cublas-cu12==12.9.1.4"]
CUDA_RUNTIME_DLLS = ["cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll"]


def install_llama_cuda_runtime(py):
    import glob, shutil, tempfile, zipfile
    lib_dir = PYTHON_DIR / "Lib" / "site-packages" / "llama_cpp" / "lib"
    if not lib_dir.is_dir():
        print("  [!] llama_cpp/lib not found - skipping CUDA runtime DLL install.")
        return
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([str(py), "-m", "pip", "download", "--no-deps", "-d", tmp,
                        *CUDA_RUNTIME_WHEELS], check=True)
        for whl in glob.glob(os.path.join(tmp, "*.whl")):
            zipfile.ZipFile(whl).extractall(os.path.join(tmp, "x"))
        for dll in CUDA_RUNTIME_DLLS:
            hits = glob.glob(os.path.join(tmp, "x", "**", dll), recursive=True)
            if not hits:
                raise RuntimeError(f"{dll} not found in NVIDIA CUDA runtime wheels")
            shutil.copy2(hits[0], lib_dir / dll)
    print(f"  Installed CUDA runtime DLLs into {lib_dir}")


def step_install_llm(step_no, total_steps, *, gpu):
    """Install llama-cpp-python. With --only-binary=:all: pip will fail
    fast (instead of falling through to a source build) if the wheel for
    the requested (CUDA × Python × platform) tuple isn't published. When
    that happens AND we were trying the GPU flavour, fall back to the CPU
    wheel from PyPI — the user still gets a working local LLM, just on
    CPU instead of GPU. That degradation is opaque to the renderer (the
    UI labels it "Local (Qwen 3B)" either way); the difference shows up
    as inference speed.
    """
    flavour = "CUDA" if gpu else "CPU"
    banner(f"{step_no}/{total_steps}  Install llama-cpp-python ({flavour}) for local AI summary")
    py = PYTHON_DIR / "python.exe"
    pkgs_spec = LLM_PIP_PACKAGES_GPU if gpu else LLM_PIP_PACKAGES_CPU
    # All entries share the same index, but pull it out explicitly to be safe.
    names = [name for (name, _) in pkgs_spec]
    idx   = pkgs_spec[0][1]
    try:
        pip_install(py, names, extra_index_url=idx,
                    label=f"llama-cpp-python ({flavour})",
                    only_binary=True)
        if gpu:
            install_llama_cuda_runtime(py)
        return
    except subprocess.CalledProcessError as e:
        if not gpu:
            # CPU install already failed — nothing else to try.
            raise
        print()
        print(f"  [!] CUDA llama-cpp-python wheel not available at the abetlen index for")
        print(f"      {LLM_VERSION} / cu124 / win_amd64 / cp311. This happens when the")
        print(f"      version × CUDA combination doesn't have a published wheel.")
        print(f"  ↪  Falling back to CPU wheel from PyPI. Local AI summary will run on")
        print(f"      CPU instead of GPU (slower but works on every machine).")
        print()
    # CPU fallback — use abetlen's CPU wheel index (PyPI has no wheels for
    # llama-cpp-python, only source — and --only-binary=:all: would reject
    # source dists).
    cpu_name = LLM_PIP_PACKAGES_CPU[0][0]
    cpu_idx  = LLM_PIP_PACKAGES_CPU[0][1]
    pip_install(py, [cpu_name], extra_index_url=cpu_idx,
                label="llama-cpp-python (CPU fallback)",
                only_binary=True)


def step_download_llm_model(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Download {QWEN_REPO} :: {QWEN_FILENAME} (~2 GB)")
    py = PYTHON_DIR / "python.exe"
    target_file = QWEN_LOCAL / QWEN_FILENAME
    if target_file.exists() and target_file.stat().st_size > 100_000_000:
        # Sanity check: >100 MB means it's actually the model, not a stub.
        # The Q4_K_M file is ~2 GB, so anything tiny is a partial download.
        print(f"  ✓ {target_file} already populated ({target_file.stat().st_size / 1024 / 1024:.0f} MB) — skipping download.")
        return
    QWEN_LOCAL.mkdir(parents=True, exist_ok=True)
    # Use hf_hub_download for a single file rather than snapshot_download
    # (which would pull every quantisation variant in the repo and waste
    # 10+ GB of bandwidth + disk).
    snippet = (
        "from huggingface_hub import hf_hub_download\n"
        f"path = hf_hub_download(repo_id={QWEN_REPO!r}, filename={QWEN_FILENAME!r}, "
        f"local_dir={str(QWEN_LOCAL)!r})\n"
        "print('  LLM model written to', path)\n"
    )
    subprocess.check_call([str(py), "-c", snippet], env=isolated_python_env())
    print(f"  ✓ {target_file}")


def step_download_whisper_model(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Download {WHISPER_REPO} (~488 MB)")
    py = PYTHON_DIR / "python.exe"
    if WHISPER_LOCAL.exists() and (WHISPER_LOCAL / "model.bin").exists():
        print(f"  ✓ {WHISPER_LOCAL} already populated — skipping download.")
        return
    WHISPER_LOCAL.mkdir(parents=True, exist_ok=True)
    snippet = (
        "from huggingface_hub import snapshot_download\n"
        f"snapshot_download(repo_id={WHISPER_REPO!r}, local_dir={str(WHISPER_LOCAL)!r}, "
        "local_dir_use_symlinks=False)\n"
        "print('  Whisper model written to', " + repr(str(WHISPER_LOCAL)) + ")\n"
    )
    # PYTHONNOUSERSITE=1 so the embedded Python doesn't try to use user-site-
    # packages — must use ONLY the huggingface_hub we just installed into the
    # embeddable's site-packages.
    subprocess.check_call([str(py), "-c", snippet], env=isolated_python_env())
    print(f"  ✓ {WHISPER_LOCAL}")


def find_hf_token():
    """Locate the HuggingFace access token from any of several sources.

    Checked in order, with the first non-empty hit winning:

      1. `HUGGINGFACE_TOKEN`  env var  — the canonical name we document.
      2. `HF_TOKEN`           env var  — the alias HuggingFace's own libraries use.
      3. `.hf-token`          file     — text file in the project root, trimmed.
                                          A common workaround for users who can't
                                          get their shell to export env vars
                                          (e.g. PowerShell's `set X=Y` quirk).

    Returns a tuple of (token, source) where source is a short human label for
    diagnostics ('HUGGINGFACE_TOKEN env', 'HF_TOKEN env', '.hf-token file', or
    None if nothing was found).
    """
    tok = os.environ.get("HUGGINGFACE_TOKEN", "").strip()
    if tok:
        return tok, "HUGGINGFACE_TOKEN env var"
    tok = os.environ.get("HF_TOKEN", "").strip()
    if tok:
        return tok, "HF_TOKEN env var"
    token_file = PROJECT_ROOT / ".hf-token"
    if token_file.exists():
        try:
            tok = token_file.read_text(encoding="utf-8").strip()
            # Strip a UTF-8 BOM that PowerShell's Out-File adds by default.
            if tok.startswith("﻿"):
                tok = tok[1:].strip()
            if tok:
                return tok, f"{token_file} file"
        except Exception as e:
            print(f"  [!] Could not read {token_file}: {e}")
    return "", None


def resolve_symlinks_in(root_dir):
    """Walk `root_dir`. For every symbolic-link file found, read its target's
    contents and rewrite the path as a real file containing those bytes.

    The HuggingFace cache layout uses symlinks (snapshots/<commit>/<filename>
    → blobs/<sha256>). On Windows hosts with Developer Mode or admin rights,
    `huggingface_hub.snapshot_download(cache_dir=…)` creates real Windows
    symbolic links (reparse points). 7-Zip — which electron-builder uses to
    pack the `nsis-web` .7z archive — can't reliably compress those: it
    reports each one as 'WARNING: The directory name is invalid' and exits
    non-zero, breaking the build.

    This function is safe to call on a tree that has NO symlinks (it's a
    no-op then), and safe to re-run (an already-resolved file just gets
    skipped). It's invoked automatically as a build step after the
    diarization model download, and again during `--keep` resumes to fix up
    pre-0.8.4 bundles in place.

    Returns (n_resolved, bytes_added) — useful for the progress banner.
    """
    n_resolved = 0
    bytes_added = 0
    for dirpath, dirnames, filenames in os.walk(str(root_dir)):
        for fn in filenames:
            full = Path(dirpath) / fn
            try:
                if full.is_symlink():
                    target = os.path.realpath(str(full))
                    if os.path.exists(target):
                        # Read first, unlink second, write third — minimises
                        # the window where the file is missing if something
                        # interrupts us.
                        data = Path(target).read_bytes()
                        full.unlink()
                        full.write_bytes(data)
                        n_resolved += 1
                        bytes_added += len(data)
                    else:
                        # Dangling symlink. Unlink it; the cache lookup will
                        # fail at runtime but won't crash the build.
                        print(f"  [!] Dangling symlink (target missing): {full}")
                        full.unlink()
            except Exception as e:
                print(f"  [!] Could not resolve {full}: {e}")
    return n_resolved, bytes_added


def prune_hf_blobs(root_dir):
    """Remove `blobs/` directories from inside the HuggingFace cache tree.

    After `resolve_symlinks_in` runs, every file in `snapshots/<commit>/` is a
    real file with the same bytes as the corresponding `blobs/<sha256>`. The
    blobs directory is then unreferenced storage — pyannote / huggingface_hub
    only ever read via the snapshots/ path at runtime. Deleting blobs/ halves
    the on-disk footprint of the diarization models (~400 MB saved). This is
    safe because `refs/main` (which records the commit SHA) and
    `snapshots/<sha>/` (which holds the actual files) are untouched.
    """
    n_removed = 0
    bytes_removed = 0
    for blobs_dir in Path(root_dir).rglob("blobs"):
        if not blobs_dir.is_dir():
            continue
        # Belt-and-braces: only delete blobs/ that sit directly under a
        # models--<org>--<name>/ directory (the canonical HF cache layout).
        # Don't touch user blobs/ folders that happen to live elsewhere.
        if not blobs_dir.parent.name.startswith("models--"):
            continue
        try:
            for f in blobs_dir.rglob("*"):
                if f.is_file():
                    bytes_removed += f.stat().st_size
            shutil.rmtree(blobs_dir)
            n_removed += 1
        except Exception as e:
            print(f"  [!] Could not delete {blobs_dir}: {e}")
    return n_removed, bytes_removed


def step_resolve_symlinks(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Resolve HF cache symlinks (Windows 7-Zip compat)")
    if not HF_CACHE_DIR.exists():
        print(f"  (No HF cache at {HF_CACHE_DIR} — nothing to resolve.)")
        return
    n, bytes_added = resolve_symlinks_in(HF_CACHE_DIR)
    if n == 0:
        print("  ✓ No symlinks found — HF cache already uses file copies (this is fine).")
    else:
        print(f"  ✓ Resolved {n} symlinks ({bytes_added / 1024 / 1024:.0f} MB now stored as real files)")
    # Now prune the blobs/ directories — the data they held has been copied
    # into snapshots/, so they're dead weight.
    n_pruned, bytes_pruned = prune_hf_blobs(HF_CACHE_DIR)
    if n_pruned > 0:
        print(f"  ✓ Removed {n_pruned} unreferenced blobs/ directories ({bytes_pruned / 1024 / 1024:.0f} MB reclaimed)")


def step_download_diarize_model(step_no, total_steps):
    banner(f"{step_no}/{total_steps}  Download {PYANNOTE_REPO} (~400 MB — gated, needs HF token)")
    hf_token, source = find_hf_token()
    if not hf_token:
        # Diagnostic: print exactly what we saw in the environment so the user
        # can verify whether their shell propagated the var at all. This is
        # the #1 cause of "I set it but the script still says no token" —
        # PowerShell's `set X=Y` is a no-op (correct syntax is `$env:X = "Y"`),
        # cmd.exe's `setx` only affects future shells, etc.
        env_present_huggingface = "HUGGINGFACE_TOKEN" in os.environ
        env_present_hf          = "HF_TOKEN" in os.environ
        env_value_huggingface   = os.environ.get("HUGGINGFACE_TOKEN", "(unset)")
        env_value_hf            = os.environ.get("HF_TOKEN", "(unset)")
        masked = lambda v: ("(empty string)" if v == "" else f"set, length={len(v)}, prefix={v[:6]}…") if v != "(unset)" else "(unset)"
        die(
            "No HuggingFace access token found. The pyannote speaker-diarization model\n"
            "is gated and requires an HF token to download.\n\n"
            f"  HUGGINGFACE_TOKEN env var: {masked(env_value_huggingface)}\n"
            f"  HF_TOKEN env var:          {masked(env_value_hf)}\n"
            f"  .hf-token file:            {('present but empty' if (PROJECT_ROOT / '.hf-token').exists() else 'not present')}\n\n"
            "Three ways to fix this. Pick whichever matches your shell:\n\n"
            "  (1) PowerShell — current session only (most reliable):\n"
            "         $env:HUGGINGFACE_TOKEN = \"hf_yourTokenHere\"\n"
            "         npm run build:whisper:keep\n\n"
            "  (2) cmd.exe — current session only:\n"
            "         set HUGGINGFACE_TOKEN=hf_yourTokenHere\n"
            "         npm run build:whisper:keep\n\n"
            "      cmd.exe — persistent (NEW shells only — close this one and re-open!):\n"
            "         setx HUGGINGFACE_TOKEN hf_yourTokenHere\n\n"
            "  (3) Shell-independent — drop the token into a file (recommended for repeated\n"
            "      builds; .hf-token is git-ignored):\n"
            "         PowerShell:  \"hf_yourTokenHere\" | Out-File -Encoding ascii .hf-token\n"
            "         cmd.exe:     echo hf_yourTokenHere> .hf-token\n"
            "         npm run build:whisper:keep\n\n"
            "Don't have a token yet? Create one at https://huggingface.co/settings/tokens\n"
            "(read scope) AFTER accepting the terms on both gated model pages:\n"
            "  https://huggingface.co/pyannote/speaker-diarization-3.1\n"
            "  https://huggingface.co/pyannote/segmentation-3.0\n\n"
            "Want to skip diarization entirely? Re-run with --no-diarization:\n"
            "  npm run build:whisper:keep:no-diar\n"
        )
    print(f"  ✓ Token found via {source}")
    py = PYTHON_DIR / "python.exe"
    HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    # Download into the bundle's HF cache so pyannote's Pipeline.from_pretrained
    # finds it via HF_HOME at runtime. Both models (the diarization config and
    # the segmentation submodel) need to be cached.
    snippet = (
        "import os\n"
        f"os.environ['HF_HOME']           = {str(HF_CACHE_DIR)!r}\n"
        f"os.environ['HUGGINGFACE_HUB_CACHE'] = {str(HF_CACHE_DIR / 'hub')!r}\n"
        "from huggingface_hub import snapshot_download\n"
        # The main diarization pipeline config + weights.
        f"snapshot_download(repo_id={PYANNOTE_REPO!r}, token={hf_token!r}, "
        f"cache_dir={str(HF_CACHE_DIR / 'hub')!r})\n"
        # The segmentation model the pipeline references.
        f"snapshot_download(repo_id={PYANNOTE_SEG_REPO!r}, token={hf_token!r}, "
        f"cache_dir={str(HF_CACHE_DIR / 'hub')!r})\n"
        "print('  Diarization models cached under', " + repr(str(HF_CACHE_DIR)) + ")\n"
    )
    subprocess.check_call([str(py), "-c", snippet], env=isolated_python_env())
    print(f"  ✓ {HF_CACHE_DIR}")


def step_copy_script(step_no, total_steps, *, gpu, diarization, local_llm):
    banner(f"{step_no}/{total_steps}  Copy whisper_server.py + write run.cmd launcher")
    if not SCRIPT_SRC.exists():
        die(f"whisper_server.py not found at {SCRIPT_SRC}")
    shutil.copyfile(SCRIPT_SRC, SCRIPT_DST)
    print(f"  ✓ {SCRIPT_DST}")

    # The launcher exports the env vars the server cares about. WHISPER_DEVICE
    # is left blank so the server can auto-detect CUDA vs CPU at startup.
    # HF_HOME points at the bundled cache so pyannote (if installed) finds the
    # diarization model offline. LEXEES_* flags are informational — surfaced
    # in the server's startup banner and via /v1/health so the renderer can
    # render Settings appropriately.
    diar_flag = "1" if diarization else "0"
    gpu_flag  = "1" if gpu else "0"
    llm_flag  = "1" if local_llm else "0"
    llm_line  = (
        f"set LLM_MODEL_PATH=%HERE%models\\qwen2.5-3b-instruct\\{QWEN_FILENAME}\n"
        if local_llm else "rem LLM_MODEL_PATH not set — bundle built without --with-local-llm? (Lexees AI engine \"Local\" will return 503.)\n"
    )
    run_cmd = (
        "@echo off\n"
        "rem Launcher for the Lexees Whisper bundle. Set up the env so the\n"
        "rem server finds bundled models and pyannote / llama-cpp (if installed).\n"
        "setlocal\n"
        "set HERE=%~dp0\n"
        f"set WHISPER_MODEL_PATH=%HERE%models\\faster-whisper-small\n"
        f"{llm_line}"
        "set WHISPER_HOST=127.0.0.1\n"
        "set WHISPER_PORT=8000\n"
        "rem WHISPER_DEVICE left empty → server auto-detects CUDA at startup.\n"
        "set HF_HOME=%HERE%hf-cache\n"
        "set HUGGINGFACE_HUB_CACHE=%HERE%hf-cache\\hub\n"
        f"set LEXEES_DIARIZATION_BUNDLED={diar_flag}\n"
        f"set LEXEES_GPU_BUNDLED={gpu_flag}\n"
        f"set LEXEES_LLM_BUNDLED={llm_flag}\n"
        "set PYTHONIOENCODING=utf-8\n"
        "set PYTHONNOUSERSITE=1\n"
        '"%HERE%python\\python.exe" "%HERE%whisper_server.py"\n'
        "endlocal\n"
    )
    RUN_CMD.write_text(run_cmd, encoding="utf-8")
    print(f"  ✓ {RUN_CMD}")


def main():
    ensure_windows()
    args = parse_args()

    if BUNDLE_DIR.exists() and not args.keep:
        print(f"[?] {BUNDLE_DIR} already exists.")
        ans = input("    Remove and rebuild? [y/N] ").strip().lower()
        if ans != "y":
            die("Aborted at user request. Re-run with --keep to reuse the existing bundle.", code=0)
        shutil.rmtree(BUNDLE_DIR)
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)

    # Calculate total step count up front for nicer progress banners.
    # Base steps (always run): python download, pip bootstrap, base packages
    # install, torch install, whisper model download, script copy = 6.
    # Conditional steps:
    #   diarization on  → pyannote install, diar-model download, symlink-resolve = 3
    #   local-llm on    → llama-cpp install, qwen-model download = 2
    total = 6
    if not args.no_diarization: total += 3
    if not args.no_local_llm:   total += 2

    step = 1
    step_download_python(step, total);                                     step += 1
    step_install_pip(step, total);                                         step += 1
    step_install_base(step, total);                                        step += 1
    step_install_torch(step, total, gpu=not args.no_gpu);                  step += 1
    if not args.no_diarization:
        step_install_diarize(step, total, gpu=not args.no_gpu);                                 step += 1
    if not args.no_local_llm:
        step_install_llm(step, total, gpu=not args.no_gpu);                step += 1
    step_download_whisper_model(step, total);                              step += 1
    if not args.no_diarization:
        step_download_diarize_model(step, total);                          step += 1
        # MUST run after the diarization download (it creates the symlinks
        # we resolve here) and BEFORE the script copy (which is the last
        # checkpoint before electron-builder packs the bundle). Idempotent
        # — a no-op if no symlinks exist (e.g. on a Windows host without
        # admin/devmode, where huggingface_hub falls back to copies on its
        # own).
        step_resolve_symlinks(step, total);                                step += 1
    if not args.no_local_llm:
        step_download_llm_model(step, total);                              step += 1
    step_copy_script(
        step, total,
        gpu=not args.no_gpu,
        diarization=not args.no_diarization,
        local_llm=not args.no_local_llm,
    )

    banner("Bundle ready")
    total_size = sum(p.stat().st_size for p in BUNDLE_DIR.rglob("*") if p.is_file())
    feature_summary = []
    feature_summary.append("GPU" if not args.no_gpu else "CPU only")
    feature_summary.append("diarization" if not args.no_diarization else "no diarization")
    feature_summary.append("local LLM (Qwen 3B)" if not args.no_local_llm else "no local LLM")
    print(f"  Bundle size:     {total_size / 1024 / 1024:.0f} MB")
    print(f"  Features:        {' + '.join(feature_summary)}")
    print(f"  Bundle path:     {BUNDLE_DIR}")
    print()
    print("  Next: run  npm run electron:dist:win  to package it into the installer.")
    print()


if __name__ == "__main__":
    main()
