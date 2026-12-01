# Changelog

All notable changes to Lexees.ai are documented here.

---

## [0.9.8] — 2026-12-02

### Fixed — live captions

- **Speaker recognition now loads.** The voice model failed with `RecursionError: maximum recursion depth exceeded` (a SpeechBrain lazy-import clash with the model loader), so captions could never be matched to a speaker. The loader now works around it. The voice model is a one-time ~26 MB download and needs no Hugging Face token.
- **No more "Live captions paused" on the first utterance.** With a large local summary model loaded, the first caption used to unload it, download and load `large-v3-turbo`, and outlast the 60-second proxy timeout. Live captions now use the large model only when it is already loaded or on disk, otherwise the bundled model, and never evict the summary model for a model that is not there. The proxy timeout is 5 minutes, and a one-second warm-up at the start of a recording loads the engines before anyone speaks.
- The "needs a Hugging Face token" note is replaced by the real error.

---

## [0.9.7] — 2026-12-01

### Added — live transcript with speaker recognition

- While recording, the **Live transcript** appears as people speak: one line per utterance, a who-is-talking column on the left (avatar + name) and a time on the right. Runs on the local engine, whatever engine is chosen for the final transcript; switch it off under Settings → Devices ("Live captions + speaker recognition").
- Speakers are told apart by **voice** (pyannote's wespeaker voice model). Click a name to **name the speaker on the fly**: Lexees learns that voice from what was just said and labels it automatically from then on, in later meetings too. "Only this line belongs to..." fixes a single line. Saved voices are listed (and can be removed) under Settings → Devices; they live in `voices.json` in the data folder.
- The names you give carry into the saved meeting: the transcript, the summary, the "Speakers" section and the action items use them. With diarization on, SPEAKER_00 etc. are renamed to the live names they overlap most.
- The voice model is a one-time ~26 MB download (needs internet, and a Hugging Face token if the model is gated for your account). Without it live captions still work and speakers can be named by hand.

### Added — screenshots during a meeting

- **Screenshot** button while recording (and **Ctrl+Alt+S** from any application, e.g. the meeting window itself). The picture is saved with its time, you can add a note, and it appears in the live transcript, at the right place in the saved transcript, in a new **Screenshots** tab, and in the Markdown/Word exports.
- Screenshots reach the **summary**: they enter the text the model reads as `[Screenshot 2 at 12:34] your note`. With Claude or OpenAI as AI engine each screenshot is also described automatically (what it shows, the visible text), so slides and shared screens end up in the notes. The local model cannot read images, so there it uses your note.
- Files live in `screenshots/` in the data folder, so `history.json` stays small.

### Added — record while the previous recording is processed

- Stop now returns to the Record screen immediately. The recording is processed in the background (save audio, transcribe, summarise, write the meeting); progress and a ready-to-open notice appear on every screen. Several recordings queue up and are processed one after the other. A failed job keeps its audio and offers Retry.

### Added — system tray

- Tray icon with **Open Lexees.ai** and **Quit Lexees.ai (end all processes)**: stops the embedded server, the Whisper/LLM sidecar (whole process tree) and any orphaned bundled Python, so nothing is left to block an installer upgrade.
- Closing the window while recording or processing hides it to the tray instead of discarding the work.
- The orphan sweep no longer relies on `wmic` (removed from recent Windows 11); it uses PowerShell.

### Fixed — repeated sentences in summaries

- Small local models looped: the same contribution for every speaker, the same action item once per speaker, sentences repeated inside a paragraph. Fixed at three levels: the prompts forbid repetition, the local LLM samples with a repeat penalty, and every summary is de-duplicated afterwards. The same clean-up is applied when an older meeting is opened or exported, so existing summaries are repaired without re-running them.
- The default Claude model (`claude-sonnet-4-20250514`) has been retired by Anthropic, so Claude summaries and chat failed with a "model not found" error. The default is now `claude-sonnet-5-5`.

### Changed

- **New recording** is a prominent button: in the header on every screen, and as a highlighted bar on the finished-meeting page.

## [0.9.6] — 2026-11-27

### Added — AssemblyAI cloud transcription (with speaker diarization)

- New **AssemblyAI** option under Settings → Engines, and an **AssemblyAI API Key** field under Settings → API keys (`ASSEMBLYAI_API_KEY` in `.env` is honoured as a fallback).
- Audio is uploaded through the local server (the key never reaches the browser), then the app polls until the transcript is ready: no client-side chunking, multi-hour recordings are fine.
- Speaker diarization maps AssemblyAI's `A`/`B`/... labels to the app's `SPEAKER_00`/`SPEAKER_01`/... Greek is only served by AssemblyAI's Universal-2 model; if AssemblyAI refuses speaker labels (or code-switching) for the chosen language the request is retried without them and the transcript still arrives with a warning.
- Mixed Greek + English detects between `el` and `en`; Greek / English pin the language. Cost estimate included (list price $0.15/h, +$0.02/h with speaker labels).

### Fixed — "Summary detail" had no effect / summaries too short

- **Re-summarise ignored the setting.** The callback was memoised without `settings`, so it kept the settings of the first render; "Summary detail" and the AI engine never applied there. Settings are now read from a ref.
- **Extensive is now genuinely extensive** and the default: multi-paragraph executive summary, 12-30 key points of 2-4 sentences, every issue/decision/action item with owner, rationale and deadline. The map-reduce step no longer shrinks long meetings back down (the old reduce rule capped key points at 10); output budgets are 8000 tokens on cloud models and up to 4000 on the local LLM (scaled to its context window).
- Paragraph breaks in the summary now render (in the app and in the Word export).

### Improved — local transcription speed and Greek accuracy

- **faster-whisper 1.0.3 -> 1.2.1** (bundle pin in `scripts/build-whisper-bundle.py`). 1.0.3 had no per-segment language re-detection, so mixed Greek/English locked onto whatever was detected in the first 30 s.
- **Batched decoding**, voice-activity filtering (silence and noise skipped), `condition_on_previous_text=False` (stops one bad segment poisoning the rest, common with Greek) and removal of hallucinated/repeated lines. All options are feature-detected, so an older bundle still works.
- **CPU:** CTranslate2 used only 4 threads by default; the physical core count is now used.
- **Model `Auto`** now means Large v3 Turbo on a CUDA GPU (falls back to the bundled Small, with a notice, if it cannot be loaded) and the bundled Small on CPU. Large v3 Turbo is marked recommended for Greek.
- Mixed mode re-runs as Greek when the detected language is neither Greek nor English.
- Speaker labels are now assigned per word and segments split where the speaker changes.
- Measured on a 204 s English test clip with the bundled Small model: GPU 8.2 s -> 2.2 s, CPU 46.3 s -> 19.6 s.

### Removed

- Stale development leftovers (backup bundle, build logs, scratch scripts).

---

## [0.9.5] — 2026-11-10

### Fixed — speaker diarization failing to start

- **`No module named 'matplotlib'`** — `pyannote.audio` 3.3.1 imports matplotlib at module level, but newer `pyannote.core`/`pyannote.metrics` made it optional, so the bundle build no longer installed it. `matplotlib` is now an explicit bundle dependency.
- **`Weights only load failed ... TorchVersion`** — torch >= 2.6 loads checkpoints with `weights_only=True`, which rejects the classes pyannote 3.x checkpoints pickle. The sidecar now allowlists exactly those classes (`TorchVersion`, `Introspection`, `Specifications`, `Problem`, `Resolution`) before loading the pipeline; `weights_only` stays on for everything else.

### Fixed — corrupt downloaded Whisper model never recovered

A downloaded (non-bundled) Whisper model whose `model.bin` was empty/truncated failed every transcription with "File model.bin is incomplete: failed to read a value of size 4 at position 0" until the folder was deleted by hand. The sidecar now deletes that model's cache folder (only inside its models directory) and downloads it again once.

---

## [0.9.4] — 2026-11-09

### Fixed — local LLM summaries hanging on 16 GB GPUs

A 14B model with a 32K context plus Whisper filled all VRAM; the Windows driver then spilled into system RAM and generation became ~10-100x slower, so the summary hit the 15-minute proxy timeout ("Local LLM proxy timeout (15 min)").

- **VRAM fit** — before loading the LLM the sidecar reads free VRAM and the GGUF layer/KV sizes. If weights + context won't fit it halves the context (floor 8192), then offloads fewer layers. `/v1/health` reports the effective `n_ctx` / `n_gpu_layers` and a `vram_note`.
- **Cancel on disconnect** — generation is streamed and stops within one token when the client disconnects, so a timed-out request no longer keeps the GPU and the LLM lock busy.

### Fixed — chat: "Requested tokens (N) exceed context window"

The Greek token estimate undershoots on the Qwen tokenizer. Local chat now plans at 70% of the free context and, on an overflow error, shrinks the transcript budget from the real token count and retries (up to 3 times).

### Added — Re-summarize

A **Re-summarize** button on every saved meeting regenerates the AI summary from the stored transcript (no re-transcription). A failed re-summarize keeps the existing summary.

### Added — screen/window picker on the Record screen

Ticking **Record video** now shows the screen/window picker (with thumbnails) before you start recording. Settings > Video uses the same component.

---

## [0.9.3] — 2026-06-20

### Fixed — uvicorn event loop blocked by LLM load + inference

The 0.9.0 `/v1/ai/chat` endpoint called `Llama(...)` and `llm.create_chat_completion(...)` synchronously from inside an `async def` handler. Both calls are CPU-bound blocking Python code (model load = 30+ seconds memory-mapping the GGUF; inference = seconds-to-minutes depending on prompt length). While they ran, uvicorn's single-threaded event loop was frozen — no other endpoint could respond. Users selecting "Local" for the AI engine then saw `Transcription failed: Failed to fetch` on the NEXT transcribe request, because the embedded server's `/api/whisper` proxy couldn't get a response from the Python server while the LLM was loading.

Same hidden risk in `/v1/audio/transcriptions` and the diarizer path — both did long-running sync work on the event-loop thread.

### Fix — `asyncio.run_in_executor` for every blocking call

Three places in `whisper_server.py` now offload their CPU/GPU work to the default ThreadPoolExecutor:

- **`get_llm()` in `/v1/ai/chat`** — Qwen GGUF load (~30s first call) runs on a worker thread; uvicorn continues serving other endpoints in parallel.
- **`llm.create_chat_completion(...)`** — inference also runs on a worker thread.
- **`whisper.transcribe(...)` in `/v1/audio/transcriptions`** — segment iteration is forced eagerly with `list(segs_iter)` inside the executor, then returned with the info object.
- **`load_diarizer(...) + diarizer(tmp_path)` in the diarize branch** — both ran as a single executor task since they're closely coupled.

Net effect: while Qwen is loading, you can submit a new transcribe and it'll start processing in parallel. The renderer no longer sees "Failed to fetch" when the AI step is mid-load.

### Added — "Off (transcript only)" AI engine option

New fourth pill in Settings → AI Summarizer: **Off (transcript only)**. When selected, Lexees skips the `/api/ai` call entirely after transcription completes. The meeting saves with:

- Full transcript and segments (diarization labels if applicable, timestamps from Whisper)
- A title derived from the first few transcript words (e.g. *"Thank you so much for…"*) so the sidebar entry has something readable
- All summary sections empty (key points / issues / decisions / next steps) — rendered as nothing in the meeting view
- AI cost line forced to $0.00 in the cost breakdown

Use cases: you only need the raw transcript for reference, you want to compose your own summary by hand, you're testing transcription accuracy without paying for the AI step, or you're working offline and don't have any AI engine configured. Pairs naturally with the new transcript export formats below.

### Added — Transcript export to TXT / SRT / VTT / CSV

The Export menu in the meeting view now has a second section titled **Transcript only** with four new formats. All four use segment timestamps when available (which is whenever transcription produced segments — Local Whisper always does, OpenAI does in diarize mode):

- **Plain text (.txt)** — `[mm:ss] text` per line, grouped by speaker when diarization labels are present. Useful for quick reading or pasting into docs.
- **SubRip subtitles (.srt)** — RFC-spec SubRip format. Loadable by VLC, MPV, YouTube Studio, every video editor. Cues numbered sequentially; speaker labels prefixed inline (`SPEAKER_00: hello world`). Comma as ms separator per spec.
- **WebVTT (.vtt)** — W3C WebVTT for HTML5 `<track>` elements and modern web players. Same content as SRT but with `WEBVTT` header, dot as ms separator, and `<v Speaker>` markup for diarization labels.
- **CSV (.csv)** — Four columns: `start, end, speaker, text`. Quoted per RFC 4180 (escapes commas, quotes, newlines in the text column). UTF-8 BOM prepended so legacy Excel installs don't garble Greek / non-ASCII text. Open in Excel, Numbers, Google Sheets, or pivot for analysis.

When segments aren't available (rare — only for very short clips or some recovered entries), the formats degrade gracefully: SRT/VTT emit a single cue covering the whole transcript; TXT emits the raw transcript; CSV emits a single row with empty timestamp columns.

### Where to find the new exports

Open any meeting (from history or fresh-recorded) that has a transcript → click the **Export** button in the top-right of the meeting view → the dropdown now has two sections:

1. **Summary + transcript** (top) — Markdown (.md), Word (.doc). Existing exports, unchanged.
2. **Transcript only** (new section) — Plain text (.txt), SubRip subtitles (.srt), WebVTT (.vtt), CSV (.csv).

The transcript-only formats are always available if there's a transcript, regardless of whether the AI summary ran. So with engine = "Off", you still get all four export formats from the meeting view.

### Notes

- **The TXT and CSV exports include speaker labels** when diarization was enabled at transcribe time. The SRT/VTT formats put them inline. If you transcribed without diarization, those fields are blank.
- **For SRT/VTT, "99:59:59" is used as a sentinel when no segments exist** — players will display the full transcript as a single sub from start to 100h, which they all handle fine. Edge case; in practice every transcription produces segments.
- **CSV is RFC 4180 compliant** with a UTF-8 BOM for legacy Excel compatibility. Modern Excel, Sheets, Numbers all open it directly.
- **The "Off" engine option doesn't disable transcription** — only the AI summary step. Audio still gets transcribed by whichever transcription engine you have selected (Local Whisper / OpenAI Whisper).
- **Install path:** because this only touches the Python script and React code (no bundle changes, no new dependencies), update via `npm run dist:win:full:repack` — no need to re-run `build:whisper`. Total rebuild time: ~30 seconds.

### Size table — unchanged

Same as 0.9.0/0.9.1/0.9.2. No new dependencies, no bundle changes. The React bundle grew from ~268 KB to ~273 KB (gzipped 81 → 82 KB) for the new pill, helper text, and four export functions.

---

## [0.9.2] — 2026-06-12

### Fixed — `llama-cpp-python==0.3.5` wheel didn't exist for cu124

0.9.1's bump to `llama-cpp-python==0.3.5` landed on a version gap in abetlen's wheel index — versions jumped from 0.3.4 straight to 0.3.22 on the `cu124` channel, so the cu124 wheel install failed with "Could not find a version that satisfies the requirement". The CPU fallback then also failed because it pointed at PyPI (which only has source distributions for llama-cpp-python).

### Fix

- Pinned `llama-cpp-python` to **`0.3.4`** which has a confirmed `cu124/cp311/win_amd64` wheel.
- CPU fallback index switched from PyPI to `https://abetlen.github.io/llama-cpp-python/whl/cpu` so `--only-binary=:all:` actually has wheels to choose from.

Resume with `npm run build:whisper:keep` followed by `npm run dist:win:full:repack`.

---

## [0.9.1] — 2026-06-12

### Fixed — `llama-cpp-python==0.3.2` had no CUDA 12.1 wheel for win_amd64/cp311

0.9.0's bundle build was pinned to `llama-cpp-python==0.3.2` against the cu121 wheel index. That combination has no published `win_amd64/cp311` wheel — pip silently fell back to the **source distribution** (`.tar.gz`), which requires `scikit-build-core` + a C++ compiler + the CUDA toolkit to build, none of which exist in the embeddable Python. The build failed mid-step 6 with:

```
BackendUnavailable: Cannot import 'scikit_build_core.build'
subprocess.CalledProcessError: pip install llama-cpp-python==0.3.2 returned non-zero exit status 2
```

### Fixes

- **Bumped `llama-cpp-python` to `0.3.5`** which has confirmed wheels for `win_amd64/cp311` across the cu1xx indexes.
- **Switched CUDA wheel index from `cu121` to `cu124`** — newer CUDA version with broader wheel coverage. NVIDIA drivers are forward-compatible, so cu124 wheels load fine on machines that have cu121-capable hardware (any RTX/Tesla card from the last few years).
- **Added `--only-binary=:all:` to pip install for llama-cpp-python.** This forces pip to refuse source distributions for that package — if no matching wheel exists, the install fails fast with a clear "no wheel available" error instead of silently downloading a tarball and crashing on a missing build tool.
- **Graceful CPU fallback when the GPU wheel really isn't available.** If `pip install --only-binary=:all: llama-cpp-python==X.Y.Z` against the CUDA index fails, the build script catches the `CalledProcessError`, prints a clear "falling back to CPU wheel" message, and installs the CPU-only wheel from PyPI. The user gets a working bundle — the local LLM just runs on CPU instead of GPU (slower but works on every machine, including ones without an NVIDIA driver). The UI labels the option "Local (Qwen 3B)" either way; the difference shows up as inference speed (~5–10 tok/sec on CPU vs ~80–150 tok/sec on GPU).

### `pip_install()` got an `only_binary` kwarg

The shared install helper now accepts `only_binary=True` to add `--only-binary=:all:` to the pip command line. Used by `step_install_llm` exclusively; other steps (`step_install_base`, `step_install_torch`, `step_install_diarize`) still allow source fallback because their wheels have always been universally available. We could extend this later if the same bug bites another dep, but no need to preemptively tighten.

### What to do if you hit the 0.9.0 error

Don't say `y` to wipe and rebuild — you already have everything else through step 5 (PyTorch CUDA, pyannote, Whisper model). Just:

```cmd
git pull
npm run build:whisper:keep
```

`--keep` reuses everything already installed/downloaded; the script runs through the idempotent skip checks and lands at step 6 (now fixed with `0.3.5/cu124`). If your machine actually has a NVIDIA driver that supports CUDA 12.4 (any driver from late 2023 onward), you'll get the GPU wheel. If not, the fallback kicks in and you get the CPU wheel — local LLM still works, just slower.

Then `npm run dist:win:full:repack` to package.

### Notes

- **CUDA driver compatibility:** cu124 wheels need NVIDIA driver ≥ 550.x on Windows (released Q4 2023). Older drivers will fail at runtime with a CUDA initialization error and llama-cpp-python falls back to CPU automatically. Practically nobody on a current Windows install has a pre-2023 driver — Windows Update keeps NVIDIA drivers current. If your runtime ends up CPU-only despite having a GPU, update your NVIDIA driver from https://nvidia.com/drivers.
- **The PyTorch CUDA wheels in the bundle still use cu121.** That's a separate dep, separate index, separate runtime. We could move them to cu124 too for consistency, but PyTorch's cu121 wheels work fine and there's no breakage; leaving them alone for this release.
- **If neither the cu124 wheel nor the CPU fallback works** (unlikely), the build still fails — but with a clear error from pip about which package couldn't be installed, not a cryptic "BackendUnavailable: scikit_build_core" trace.

### Size table — unchanged

Same as 0.9.0. The CUDA version change doesn't affect the wheel sizes meaningfully (cu124 llama-cpp wheel is within 10% of cu121).

---

## [0.9.0] — 2026-06-11

### Added — Local LLM (Qwen2.5-3B-Instruct) for the AI summary step

Lexees can now run the **entire pipeline on-device**. The full bundled build ships Qwen2.5-3B-Instruct (Q4_K_M GGUF, ~2 GB) plus `llama-cpp-python` alongside the existing Whisper + pyannote stack, and a new **Local** option in Settings → AI Summarizer routes the post-transcription summary call to it. With Local selected for both Transcription engine and AI engine, no network call leaves the machine and no per-meeting cost accrues. Cost badge shows $0.00.

### How it ships

- **Default `dist:win:full` now includes the LLM** — bundle grows from ~2.8 GB to ~4.8 GB. New `--no-local-llm` flag for the bundle builder if you want the smaller installer (`npm run build:whisper -- --no-local-llm` for a 2.8 GB build that's local-transcription + diarization but no local AI).
- **Why Qwen2.5-3B?** Multilingual (strong on Greek, which is the primary user base for this build), good at structured JSON output via grammar-constrained decoding, runs at ~10–20 tok/sec on CPU and ~80–150 tok/sec on a typical GPU. Summaries finish in 10–40s on CPU, 2–8s on GPU.
- **JSON-mode is enforced via `response_format={"type": "json_object"}`** — llama-cpp-python's grammar-based constrained sampling makes the model emit syntactically valid JSON every time. Critical for the structured summary schema; smaller models without constrained decoding would often wrap output in markdown code fences or trail off mid-object.

### Architecture

- **`whisper_server.py`** gained `/v1/ai/chat`. Lazy-loads the GGUF via `Llama(model_path=…, n_ctx=8192, n_gpu_layers=-1 if cuda else 0)` on first request. Accepts the same `{messages, system, max_tokens, temperature, response_format}` shape `/api/ai` and `/api/chat` already use for Claude and OpenAI, so server.js just proxies through unchanged. Returns OpenAI-shaped `{text, raw: {model, usage, _local}}` for cost-calc compatibility. Lazy-load means the ~2 GB model only enters memory if the user actually picks Local — pure Whisper+diarize users pay zero memory cost for the LLM.
- **`server.js`** gained a shared `proxyLocalLlmChat()` helper that opens an HTTP request to the whisper server's `/v1/ai/chat`. Both `/api/ai` and `/api/chat` got a `if (engine === 'local')` branch that calls it. The proxy auto-starts the whisper server via `embeddedEnsureWhisperReady` if it isn't already running — same lazy-start path the transcribe button uses. 5-minute timeout to cover the cold model load on first call.
- **`electron/main.mjs`** exports two new env vars when spawning the bundled Python: `LLM_MODEL_PATH` (absolute path to the Qwen GGUF) and `LEXEES_LLM_BUNDLED` (`"1"` when the bundle was built with the LLM, `"0"` otherwise). The bundle-feature detection logic also probes `Lib\site-packages\llama_cpp` for presence to populate `lexees.whisperBundleStatus().features.localLlm`.
- **React UI**: Settings → AI Summarizer now has three pills — **Anthropic Claude**, **OpenAI GPT**, **Local (Qwen 3B)**. The engine-specific helper text below explains what each does. Cost calculator returns $0.00 for the AI line when engine is `"local"`. The "Analyzing with…" spinner label says "Qwen 3B" when Local is active.

### Size table

The local-LLM addition shifts the default full build from ~2.8 GB to ~4.8 GB. If you want the smaller installer, use `--no-local-llm`. All other flavours unchanged.

| Build flavour | Command | Installer .exe | Local AI |
| --- | --- | --- | --- |
| OpenAI-only (no bundle) | `npm run electron:dist:win` | ~80 MB | ✗ |
| Local Whisper, no LLM | `npm run build:whisper -- --no-local-llm && npm run dist:win:full:repack` | ~2.8 GB | ✗ (use Claude/OpenAI for summary) |
| Local Whisper + CPU torch + no LLM | `npm run build:whisper -- --no-gpu --no-local-llm && npm run dist:win:full:repack` | ~1.5 GB | ✗ |
| **Full (default `dist:win:full`)** | **`npm run dist:win:full`** | **~4.8 GB** | **✓ Qwen 3B** |

### What you do to get the LLM

```cmd
git pull
npm run build:whisper        :: needs a fresh build — adds llama-cpp-python and downloads Qwen GGUF
                              :: ~2 GB of new download on top of what's already there
npm run dist:win:full:repack :: package the new installer
```

The bundle builder is idempotent on existing files (Python embeddable, faster-whisper, torch wheels, pyannote, the small Whisper model, the diarization models all skip re-download), so the only new work is `llama-cpp-python` install (~30 MB) and the Qwen GGUF download (~2 GB). ~15-30 minutes depending on connection.

After installing the new version, open Settings → AI Summarizer → click **Local (Qwen 3B)** → Save. Combined with Transcription engine = **Local**, the next transcribe runs entirely offline: audio → text via Whisper, text → structured summary via Qwen, no API call.

### Notes
- **First Local AI call after install takes 10-30s on CPU / 3-10s on GPU** while llama-cpp-python memory-maps the GGUF and warms up. Subsequent calls in the same session are fast.
- **Qwen 3B summary quality is good but not Claude/GPT-4o-level.** For routine meeting summaries it's perfectly adequate; for highly technical or nuanced content you might prefer Claude. Switch back in Settings any time — the choice is per-meeting because it's read at transcribe-time.
- **Context window is 8K tokens** (~6,000 words / ~45 minutes of meeting). Longer transcripts get truncated; the client already chunks long audio for the transcribe step, but the summary call doesn't currently chunk. Adding summary-chunking is a follow-up if needed.
- **JSON mode is on by default for `/api/ai`** (structured summary) and OFF for `/api/chat` (free-text Q&A in the meeting view).
- **The `chat-with-meeting` panel works with Local too** — it'll just use Qwen 3B for the Q&A, same as the summary step. Free-text only, no JSON forcing.
- **GPU usage**: when `WHISPER_DEVICE=cuda` (auto-detected from a CUDA-capable PyTorch install in the bundle), Qwen runs all layers on the GPU via `n_gpu_layers=-1`. If no CUDA, llama-cpp-python silently falls back to CPU. Same as our existing PyTorch path — non-NVIDIA users transparently get CPU.

### What didn't change
- Whisper transcription engine, all five flavours, all existing settings.
- OpenAI and Claude AI engines still work exactly as before — Local is purely additive.
- Cost tracking, attachments, chat-with-meeting, recover-from-disk — all still apply when AI engine is Local, just with $0.00 on the AI line of the cost breakdown.

---

## [0.8.8] — 2026-06-10

### Fixed — Bundle was silently missing ~30 transitive dependencies

Every bundle built on a machine with a system Python installed (which is most build hosts, including the GitHub Actions runner) was shipping with **only the top-level packages we explicitly listed** — every transitive dependency that happened to be in the build host's user-site-packages was silently skipped by pip and never copied into the bundle.

The smoking gun in the build log from 0.8.7 builds:

```
Requirement already satisfied: typing-extensions>=4.8.0 in
   C:\Users\<you>\AppData\Local\Packages\PythonSoftwareFoundation.Python.3.11_qbz5n2kfra8p0\
   LocalCache\local-packages\Python311\site-packages
```

…repeated for ~30 packages. The embeddable Python's `site` module was discovering the build host's user-site-packages at `%LOCALAPPDATA%\Packages\PythonSoftwareFoundation.Python.3.11_…\LocalCache\local-packages\Python311\site-packages` (Windows Store Python's user-site-packages location) and adding them to `sys.path`. pip then saw those packages already importable, said "Requirement already satisfied", and skipped the actual install into the bundle.

On the build host this looked fine. On any other machine — where those packages aren't installed — Python crashed during startup with:

```
ModuleNotFoundError: No module named 'typing_extensions'
```

…which is what users saw in their `whisper.log` as the actual root cause of "Local Whisper server failed to start" (a misleading error 0.8.6 introduced when we increased the timeout, because we incorrectly attributed every failure to a slow CUDA cold start when in fact pydantic_core was failing to import at all).

### Fix — Run pip with `PYTHONNOUSERSITE=1` and `--force-reinstall`

Two changes inside `scripts/build-whisper-bundle.py`:

1. **New `isolated_python_env()` helper** sets `PYTHONNOUSERSITE=1` and strips `PYTHONPATH` / `PYTHONHOME` from the inherited environment. Every `subprocess.check_call` that invokes the embeddable's `python.exe` (get-pip bootstrap, `pip install`, model downloads) now passes `env=isolated_python_env()`. With `PYTHONNOUSERSITE=1`, the embeddable's `site` module skips user-site-packages discovery — so pip only sees the embeddable's own `Lib/site-packages\`, which is empty on first install, and correctly resolves and downloads every transitive dependency into that directory.

2. **`pip install --force-reinstall`** (rather than `--upgrade`) so that even when pip thinks the top-level package is already at the right version (e.g. from a `--keep` resume of a previous broken build), it still re-resolves the full dependency tree and installs anything missing. This is what makes `npm run build:whisper:keep` on a 0.8.7-broken bundle actually fix the bundle instead of saying "already at faster-whisper==1.0.3, skipping".

3. **Runtime defense** in `electron/main.mjs`: `PYTHONNOUSERSITE=1` and `PYTHONPATH=''` are now exported when spawning the bundled `python.exe whisper_server.py`. Belt-and-braces — even if a future build somehow leaked an external sys.path entry into the bundle, the runtime spawn re-isolates the Python process from any other Python on the user's machine.

### Why the runtime defense matters too

Even if every bundle from 0.8.8 onward is built correctly, the end user might *also* have a system Python on their machine with a different version of, say, `pydantic`. Without `PYTHONNOUSERSITE=1` at runtime, the bundled Python could import the user's `pydantic` (because `sys.path` includes user-site-packages by default) rather than the one we bundled — leading to version-skew bugs that are even harder to diagnose than this build bug. Forcing `PYTHONNOUSERSITE=1` at spawn time gives every user a hermetically sealed Python environment regardless of what's on their machine.

### What you need to do on your machine

The 0.8.7 bundle you currently have is missing those ~30 transitive packages. You have two options:

**Option A — Rebuild the bundle (slow but reliable, ~30-45 min):**

```cmd
git pull
npm run build:whisper        :: NOT --keep this time; rebuild from scratch
                              :: to be sure every dep is installed properly
npm run dist:win:full:repack
```

The `--force-reinstall` in 0.8.8 means even `npm run build:whisper:keep` would now fix the missing packages, but rebuilding from scratch eliminates any possibility of leftover state from the broken build.

**Option B — Patch the current install in place (~2 min):**

```cmd
cd "C:\Users\vassa\AppData\Local\Programs\Lexees.ai\resources\whisper-bundle"
set PYTHONNOUSERSITE=1
python\python.exe -m pip install --force-reinstall --no-warn-script-location --no-cache-dir faster-whisper==1.0.3 fastapi==0.115.0 "uvicorn[standard]==0.30.6" python-multipart==0.0.9 huggingface_hub==0.24.7 pyannote.audio==3.3.1
```

This is faster but only fixes the installed Lexees — the *next* installer you build will still be broken unless you also rebuild the bundle with the 0.8.8 source. Option B is fine for "I just want to use it today and don't care about distribution," Option A is the right call before you ship to anyone else.

After either option, the local transcribe button should actually run the model end-to-end. If it does, paste back the success and we'll move on. If a different ModuleNotFoundError shows up, paste the new log tail — there might be one more transitive dep that wasn't on the build host either.

### Notes
- **The CUDA cold-start timeout from 0.8.6 wasn't wrong, but it was masking the real bug.** Python was exiting in 1-3 seconds with `ModuleNotFoundError`, not taking 90+ seconds with a slow CUDA init. The 240s timeout shipped in 0.8.6 should now actually behave the way the original 90s was meant to: cover legitimate slow CUDA loads, not pad over an import error. We could probably reduce it back to 90s, but 240s doesn't hurt anyone — if Python's going to exit with an error, it does so in seconds, well within either timeout.
- **The GitHub Actions runner has the same problem.** When you next run the release workflow, set `PYTHONNOUSERSITE` as a step env var to be safe. The 0.8.8 build script does this automatically, but if you have CI variations elsewhere they need the same treatment.
- **`PYTHONHOME` was also stripped** because some Windows installers (including Anaconda) set it system-wide, and it'd override the embeddable's installation root and cause cryptic import errors. Defense-in-depth.

### Size table — unchanged

Same as 0.8.3 through 0.8.7. This release is a build-pipeline correctness fix; no new dependencies, no installer-size change, no end-user-feature change. Other than the bundle actually working now.

---

## [0.8.7] — 2026-06-06

### Fixed — Orphaned Python child processes blocking installer upgrades

When a Lexees session ended abnormally (force-close from Task Manager, hard renderer crash, OS-initiated kill from OOM / sleep-resume / antivirus), the bundled `python.exe` running `whisper_server.py` would orphan instead of dying with its Electron parent. The orphan kept open handles on `<install>\resources\whisper-bundle\python\python.exe` and every loaded DLL, which then caused the next NSIS upgrade-install to fail with:

> **Lexees.ai Setup**
> Lexees.ai cannot be closed.
> Please close it manually and click Retry to continue.

…even though no visible Lexees.ai.exe was running. The installer only checks for the parent process by name; it doesn't see the bundled-Python child.

Three independent safeguards fix this in 0.8.7. They overlap intentionally — if one fails, the next catches it.

### Fix 1 — Python parent watchdog (runtime, prevents orphans)

`whisper_server.py` now spawns a tiny background thread at startup that polls its parent process every 5 seconds. If the parent goes away, the watchdog calls `os._exit(0)`, bypassing uvicorn's graceful shutdown (which can hang waiting for in-flight requests) so file handles release immediately.

The watchdog is gated on the `LEXEES_PARENT_PID` env var — Lexees sets it to `process.pid` when spawning, so the watchdog activates in production but stays dormant for dev runs via `npm run serve`. Parent-existence is checked via `psutil` if present, otherwise via Windows `OpenProcess` + `GetExitCodeProcess` (no extra dependency required — uses `ctypes`).

This is the primary fix: it means a Lexees crash from 0.8.7 onward will *not* leave an orphan to begin with. The other two safeguards exist for the upgrade-from-old-version scenario where the running Python is still the 0.8.6 (or earlier) build that doesn't have the watchdog.

### Fix 2 — Pre-spawn orphan sweep (runtime, cleans up any survivors)

Before each `spawnWhisperProcess()` call, `electron/main.mjs` now runs `sweepOrphanedWhisperProcesses()`. It uses `wmic process where name='python.exe' get ExecutablePath,ProcessId /format:csv` to enumerate every running python.exe, filters to processes whose image path equals our bundled `python.exe` (so unrelated Python work on the user's system is untouched), and `taskkill /F /T`s each one by PID. Synchronous and fast (~200ms on a typical Windows install).

This means a fresh Lexees launch will clean up any leftover Python from a prior crash regardless of whether that Python had the watchdog.

### Fix 3 — NSIS installer pre-step (install-time, handles cross-version upgrades)

New `build/installer.nsh` is wired into both the `nsis` and `nsisWeb` targets via `build.nsis.include` and `build.nsisWeb.include` in `package.json`. It defines a `customInit` macro that runs before electron-builder's standard install flow:

```nsh
!macro customInit
  DetailPrint "Lexees: checking for orphaned bundled-Python processes…"
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process python -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like ''$INSTDIR\*'' } | Stop-Process -Force -ErrorAction SilentlyContinue"'
  Pop $0
  Sleep 1000
!macroend
```

Like the runtime sweep, it scopes the kill to Python processes whose image lives under the install directory — never touches unrelated Python work. The installer kicks off, kills any orphan, waits 1 second for handles to release, then continues with the standard upgrade flow.

This is what fixes the "Lexees.ai cannot be closed" dialog. After 0.8.7 is shipped, every upgrade installer from 0.8.7 forward (including future versions) embeds this pre-step.

### What to do if you're hitting this RIGHT NOW on an existing install

You don't need to wait for 0.8.7. The fix that matters for unblocking you is the manual kill — open Task Manager (`Ctrl+Shift+Esc`) → Details tab, sort by name, find `python.exe`. Right-click the column header and tick "Command line" if it's not shown. The Lexees one has a command line under your install directory like `C:\Users\<you>\AppData\Local\Programs\Lexees.ai\resources\whisper-bundle\python\python.exe whisper_server.py`. End that process, then click **Retry** in the installer dialog. Other Python processes can stay running.

PowerShell one-liner that does the same selectively:

```powershell
Get-Process python -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -like "*Lexees*" -or $_.Path -like "*whisper-bundle*" } |
  Stop-Process -Force
```

### Notes
- The runtime sweep uses `wmic`, which Microsoft deprecated in Windows 11 24H2 but still ships and works. If they actually remove it in a future Windows update, we'll switch to `Get-CimInstance Win32_Process` via PowerShell. Documented as a future-proofing follow-up.
- The watchdog polls every 5 seconds, so in the worst case Python takes 5 extra seconds to notice the parent died. That's fine — the file handles are released long before NSIS or anything else cares.
- The `LEXEES_PARENT_PID` mechanism is forward-compatible: when we add a "transcription engine" preference to launch the bundled server from a non-Electron context (e.g. a CLI tool), the watchdog can be triggered the same way.

### Size table — unchanged

Same as 0.8.3 through 0.8.6. Pure correctness + reliability fixes; no installer-size change, no new deps, no end-user-feature change.

---

## [0.8.6] — 2026-06-05

### Fixed — "Local Whisper server failed to start" was undiagnosable

A user on a fresh 0.8.5 install reported the proxy returning *"Local Whisper server failed to start. Check the app's console (View → Toggle Developer Tools, or the log file at %APPDATA%\\Lexees.ai\\logs\\)"* the first time they tried to import an audio file with the local engine. The advice was useless because:

- `View → Toggle Developer Tools` opens the **renderer's** DevTools, not the main process console — and the Python `whisper_server.py` runs as a child of the main process. Its stdout/stderr were being written to `process.stdout` / `process.stderr`, which in a packaged Electron build go to the void (no console is attached).
- There was no log file at `%APPDATA%\Lexees.ai\logs\` either — we'd referenced the path in the error message but never actually wrote anything there.

So users hit the error and had no way to tell whether the server was crashing (a Python import error, a missing DLL, a permissions issue) or just being slow (PyTorch CUDA's first-launch cold start, which can take 60-120 seconds while Windows pages in the CUDA libraries).

### Fixes

- **`electron/main.mjs` now writes Whisper stdout/stderr to a real file** at `%APPDATA%\Lexees.ai\logs\whisper.log` (via `app.getPath('userData')` + `/logs/whisper.log`). The directory is created on demand. Each spawn appends a timestamped marker line (`──── 2026-06-05T…  spawn ────`) followed by the resolved python.exe / script / model / hf-cache paths, then the live process output, then an `[exit] code=… signal=…` line when the process terminates. The file is human-readable plain text — open it in Notepad if a launch fails and you'll see exactly what Python complained about.
- **`PYTHONUNBUFFERED=1` is now set when spawning** so Python doesn't buffer stdout. Critical for live debugging — without it, "Loading Whisper 'small' on cpu (int8)…" wouldn't show up in the log until after Python flushed, which on a CUDA cold-start could be after the timeout fired.
- **A 60-line in-memory tail buffer** mirrors the file output. When the spawn times out, the tail is included in the proxy's 502 response so the user sees it directly in the Lexees UI instead of having to dig through `%APPDATA%`. The error now reads:
  ```
  Transcription failed: Whisper 502: Local Whisper server failed to start within the timeout.
  This usually means the bundled Python process crashed or PyTorch's first-launch CUDA
  initialization is exceptionally slow on this machine.

  Last lines from whisper.log (full log: C:\Users\<you>\AppData\Roaming\Lexees.ai\logs\whisper.log, 14502 bytes):
  ─────────
  Trying Whisper 'small' on cuda (int8_float16)…
  [!] int8_float16 not supported (some error), trying next…
  Trying Whisper 'small' on cuda (float16)…
  …
  ─────────

  If this is the first transcribe after install, try once more — CUDA libraries get cached
  after the first load. …
  ```

- **`WHISPER_READY_TIMEOUT_MS` bumped from 90s to 240s.** PyTorch CUDA on first launch routinely takes 60–120 seconds on Windows because the OS has to page ~1 GB of CUDA libraries (cudart, cublas, cudnn, cufft) into RAM for the first time. 90s was on the edge; users with slower disks or smaller page caches were tripping it even when the server was on track to come up fine. 240s gives generous headroom for cold starts while still failing fast enough on genuinely broken bundles. Subsequent launches in the same session aren't affected — the OS page cache is warm and the server comes up in 5-15s.

### What to do on your machine

1. `git pull` to get 0.8.6.
2. `npm run dist:win:full:repack` — this picks up the existing bundle and produces a new installer with the fix wired in.
3. Reinstall and try a transcribe. The first attempt may still take 60-120s if your CUDA libraries haven't been loaded since the last reboot — that's normal. If it still fails after the bumped timeout, the in-UI error will now show you the Python log tail and tell you exactly what went wrong (instead of pointing at a log path that didn't exist).
4. If you want to inspect the full log, it's now at `%APPDATA%\Lexees.ai\logs\whisper.log` — open it in Notepad. Every line gets a UTF-8 timestamp via PYTHONIOENCODING, so emoji and Greek text both render cleanly.

### Notes

- The log file is **append-only**. Each spawn adds to it. If you want a clean slate (e.g. after a long debugging session), delete the file before launching Lexees.
- The on-disk log is **NOT rotated** automatically — over a long install lifetime it could grow large. Realistically each spawn writes ~5 KB of startup output, so even after 100 launches you're at ~500 KB; not a problem in practice. We'll add rotation if anyone reports it.
- The tail buffer is capped at 60 lines so the renderer error message doesn't get absurdly long. If the actual failure happened earlier in the startup sequence (rare — Python imports either work or blow up immediately), the in-UI tail won't show it; the full file always does.
- If you're on a CPU-only build (no CUDA), the bumped timeout has no downside — CPU PyTorch starts in 5-10s, well within the 240s window. The bump only helps GPU users on cold starts.

### Size table — unchanged

Same as 0.8.3 through 0.8.5. This release is pure observability + reliability; no installer-size change, no bundle changes, no end-user-feature change.

---

## [0.8.5] — 2026-06-04

### Fixed — Symlink resolver is no longer bypassed by `dist:win:full:repack`

0.8.4 added the HF-cache symlink resolver as a build step inside `scripts/build-whisper-bundle.py`. That works for the full `npm run dist:win:full` path, but it silently bypasses the fix for any build that doesn't go through `build:whisper`: in particular `npm run dist:win:full:repack` (the "skip bundle build, just rebuild the installer" script added in 0.8.4 specifically because users wanted to avoid re-doing the slow bundle download). The result: users who already had a half-built bundle from a pre-0.8.4 attempt, updated to 0.8.4, and tried to repack got **exactly the same 7-Zip "directory name is invalid" error** that 0.8.4 was supposed to fix.

### Fix — Move the resolver into `ensure-whisper-stub.js`

The symlink resolution now lives in `scripts/ensure-whisper-stub.js` (rewritten in Node, no longer just an emit-marker script), which `electron:dist:win`, `electron:dist:win-portable`, `dist:win:full`, AND `dist:win:full:repack` all invoke as a pre-step before electron-builder. Every electron-builder invocation now sees a sanitised `whisper-bundle/hf-cache/` regardless of which build script the user ran.

What the rewritten `ensure-whisper-stub.js` does:

- **Step 1 (unchanged from 0.8.0):** If `whisper-bundle/` is missing or empty, drop a `NOT_BUILT.txt` marker so electron-builder's `extraResources` directive has something to copy. The installer ends up OpenAI-only in that case — same behaviour as before.
- **Step 2 (new):** If `whisper-bundle/hf-cache/` exists, walk it recursively. For every symbolic-link file: read the target via `readlinkSync`, resolve relative to the symlink's directory (HF symlinks are `../../blobs/<sha>`), read the bytes, unlink the symlink, write the bytes back as a regular file. Read-then-unlink-then-write minimises the window where the file is missing if the script is interrupted. Errors on individual files are logged and skipped rather than crashing the whole build.
- **Step 2.5 (new):** After resolution, delete every `blobs/` directory whose parent name starts with `models--<org>--<name>/` (the canonical HF cache layout). The blobs/ data has been duplicated into snapshots/<commit>/, so it's now redundant — saves ~400-800 MB per bundled model.

Both step 2 and 2.5 are **idempotent and silent on a clean bundle**. If your build host doesn't have Developer Mode or admin rights, huggingface_hub falls back to file copies on its own, and the resolver finds zero symlinks to fix. The build path is identical either way.

### Also — new `fix:bundle` script

`npm run fix:bundle` runs `ensure-whisper-stub.js` standalone. Useful for one-shot sanitising an existing `whisper-bundle/` without going through electron-builder, e.g. when you want to verify the symlinks are gone before committing to a multi-minute installer build.

### What you do if you hit this on 0.8.4

You already have the bundle on disk. You don't need to re-download anything. Just upgrade and re-run the repack:

```cmd
git pull           :: pulls 0.8.5 with the fixed ensure-whisper-stub.js
npm run dist:win:full:repack
```

The pre-step will print:

```
  ↻ Resolving HF cache symlinks (required for Windows nsis-web 7-Zip pack)…
    ✓ Resolved 60 symlinks (XXX MB rewritten as real files).
    ✓ Removed 2 unreferenced blobs/ directories (XXX MB reclaimed).
```

…and then electron-builder packs the `.7z` cleanly. Total runtime: ~30 seconds for the symlink fix + however long the actual packaging takes.

If you just want to verify the bundle is clean BEFORE committing to a build, run `npm run fix:bundle`. It does the same thing without invoking electron-builder.

### Notes

- The resolver is intentionally lenient on errors. If a single file fails to resolve (unusual file permissions, antivirus scanner holding a lock), it logs the failure and continues — the resulting archive may have one broken file but the build completes. Compare with 0.8.4's Python version, which would also continue on errors (`try/except` around each file). The behaviour is the same; just now it's in Node so it runs as part of the always-invoked pre-step.
- We deliberately don't delete the symlinks if `readFileSync(target)` fails — that would lose data. If the read fails (e.g. the target was already deleted by a previous half-complete run), we log "dangling symlink" and skip.
- The pruning of `blobs/` is intentionally scoped to directories whose immediate parent starts with `models--`. Belt-and-braces — if you happen to have a `blobs/` directory elsewhere on disk (unlikely for the bundle, but defensive), we don't touch it.

### Size table — unchanged from 0.8.3 / 0.8.4

Same table as 0.8.3 and 0.8.4. This release is pure build-pipeline plumbing — no installer-size, end-user-feature, or React UI change.

---

## [0.8.4] — 2026-06-03

### Fixed — 7-Zip can't compress the HuggingFace cache because of Windows symlinks

After `dist:win:full` (or the equivalent `nsis-web` build) finished its bundle work, electron-builder kicked off 7-Zip to pack `release/lexees-ai-X.Y.Z-x64.nsis.7z`, and it died with a wall of:

```
WARNING: The directory name is invalid.
.\resources\whisper-bundle\hf-cache\hub\models--p e683e340… (sha256 hash)
…
Error: 7za.exe process failed 1
```

### Root cause

The HuggingFace cache layout uses **symbolic links** under the hood: every file in `snapshots/<commit-sha>/<filename>` is a Windows reparse-point pointing at the actual data in `blobs/<sha256>`. On a Windows host with Developer Mode enabled (or the build running as Administrator), `huggingface_hub.snapshot_download(cache_dir=…)` creates real symlinks. On stock non-elevated Windows, it falls back to file copies — which is why the symptom only shows up on power-user / CI machines.

The Whisper small model wasn't affected because we download it with `local_dir`, not `cache_dir` — `local_dir` always copies files. The pyannote downloads (both `speaker-diarization-3.1` and `segmentation-3.0`) used `cache_dir` so pyannote could find them at runtime via the standard HF cache layout — but that meant ~60 files in the cache became reparse points, and 7-Zip 21.07 (the bundled `7zip-bin\win\x64\7za.exe`) couldn't reliably compress them.

### Fix — post-download symlink resolution

A new build step `step_resolve_symlinks` runs immediately after the diarization-model download. It:

- **Walks `whisper-bundle/hf-cache/`** recursively, identifying every file that's a symlink (`Path.is_symlink()` returns True).
- **Reads the target's bytes**, deletes the symlink, and rewrites the path as a real file containing those bytes. The order matters — reading before deleting minimises the window where the file is missing if the build is interrupted mid-resolution.
- **Skips dangling symlinks** with a warning rather than crashing.
- **After all symlinks are resolved**, walks the cache once more and deletes every `blobs/` directory whose parent is named `models--<org>--<name>/`. Once the symlinks have been replaced by real file copies in `snapshots/<commit>/`, the `blobs/` directory holds duplicated data that nothing references — pyannote and huggingface_hub only ever read via the `snapshots/` path. Removing it saves ~400-800 MB depending on which models were downloaded.

The resolution step is **idempotent**: re-running it on a tree with no symlinks does nothing (prints "No symlinks found — HF cache already uses file copies"). That makes `--keep` resumes safe even when the original download didn't create symlinks at all.

### What you need to do if you hit this on 0.8.3

You've already paid the cost of downloading the diarization models — don't re-download. Just run the resume:

```cmd
npm run build:whisper:keep
```

It hits step 7 (diarization download — short-circuits because the files are already there), runs the new step 8 (resolve symlinks + prune blobs), then step 9 (copy `whisper_server.py` + write `run.cmd`). Total time: 30 seconds.

Then package the installer without re-running the whole bundle build:

```cmd
npm run dist:win:full:repack
```

This new `dist:win:full:repack` script skips `build:whisper` entirely — it goes straight to electron-builder with whatever `whisper-bundle/` you already have on disk. Use it any time you want to rebuild the installer (e.g. after a React change) without paying for the 30-60-minute bundle rebuild.

For a true fresh full build (e.g. on a clean checkout):

```cmd
npm run dist:win:full
```

Unchanged — same chain as before, just with the symlink resolution step automatically included.

### Notes
- The `blobs/` cleanup deletes only directories whose **parent** is named `models--<org>--<name>/`. Belt-and-braces — we don't touch user blobs directories elsewhere on disk that might happen to be named the same.
- Pyannote at runtime still works because huggingface_hub's cache lookup reads `refs/main` (commit SHA) and constructs the `snapshots/<commit>/<filename>` path. It doesn't care whether that path is a symlink or a real file, and it doesn't touch `blobs/` once the snapshots are populated.
- If your build host has Developer Mode disabled AND you don't run elevated, `huggingface_hub` was already falling back to file copies on its own and the symlink resolution step is a no-op for you. Either way the build completes without 7-Zip warnings.
- The `nsis-web` build still produces two files in `release/` (`Lexees-Web-Setup-X.Y.Z.exe` + `lexees-ai-X.Y.Z-x64.nsis.7z`). The .7z is the artefact that 7-Zip was failing to create — with this fix, it builds cleanly at ~2.0-2.5 GB depending on which models were bundled.

### Size table for what you can ship

Identical to 0.8.3 — this release just fixes the build pipeline, no end-user code changes. After the `blobs/` cleanup the on-disk bundle is ~400 MB smaller than the same flavour built with 0.8.3 (which had the unreferenced blobs), but the compressed `.7z` size is similar because 7-Zip would have deduplicated the blobs/snapshots data anyway.

---

## [0.8.3] — 2026-06-02

### Fixed — `dist:win:full` build pipeline (exit-code propagation + NSIS mmap limit)

Two compounding issues hit users running `npm run dist:win:full` on their Windows host. Both are fixed in 0.8.3.

### Bug 1 — Bundle build failures didn't stop the installer build

`scripts/build-whisper-bundle.cmd` was using `goto :done` after invoking the Python build script, which threw away the Python process's exit code. When `build-whisper-bundle.py` aborted (e.g. with the explicit `[!] HUGGINGFACE_TOKEN is not set` error from the gated pyannote download step), the .cmd still returned 0, npm thought `build:whisper` succeeded, and the chained `electron:dist:win` ran on a half-built `whisper-bundle/` — missing the diarization model, `whisper_server.py`, and `run.cmd`, but with all the multi-GB PyTorch/CUDA wheels already in place.

**Fix:** the .cmd now captures `%ERRORLEVEL%` immediately after the Python invocation and re-raises it via `exit /b`. `npm run dist:win:full`'s `&&` now actually stops on a bundle-build failure. Same for the `python` fallback path. Both `setlocal`/`endlocal` blocks correctly propagate the exit code across the scope boundary.

### Bug 2 — NSIS 3.0.4 hit a 32-bit mmap limit when embedding the bundle

The bigger blocker. The NSIS that ships with `electron-builder 26.x` is **NSIS 3.0.4 (32-bit)**. Its `File:` directive memory-maps the embedded `.7z` archive into a 32-bit process's address space, which caps out around 2 GB. Once the embedded archive exceeded that — which the partial bundle did, and the full bundle definitely would (PyTorch CUDA is 2.4 GB on its own, before the small Whisper model + pyannote + diarization model) — the build died with:

```
File: failed creating mmap of "release\lexees-ai-0.8.3-x64.nsis.7z"
Error in macro x64_app_files on macroline 1
…
```

This isn't a configuration issue we can work around inside the regular `nsis` target — it's a 32-bit NSIS architectural limit. The fix is to switch to electron-builder's `nsis-web` target for any build that includes the Whisper bundle.

**Fix:** `dist:win:full` now builds with `nsis-web` instead of `nsis`. The web installer produces:

- **`release/Lexees-Web-Setup-0.8.3.exe`** — small (~2 MB) NSIS stub. This is what users download and double-click.
- **`release/lexees-ai-0.8.3-x64.nsis.7z`** — the actual application + Whisper bundle, several GB. The stub installs from this file.

The stub installer **first checks for the .7z in the same directory as itself** (so a user who downloads both files into the same folder gets a fully offline install — no internet required at install time). If the .7z isn't found locally, it downloads from the configured publish URL (the GitHub release for this version, derived automatically from `build.publish.github`).

`npm run electron:dist:win` still uses the regular `nsis` target — it's the OpenAI-only build, ~80 MB total, well under the 2 GB limit. Both targets share the same NSIS config (`oneClick: false`, `perMachine: false`, `allowToChangeInstallationDirectory: true`, etc.) so the install experience is identical regardless of flavour. The `nsisWeb` config block in `package.json` mirrors the `nsis` one, with the artifact named `Lexees-Web-Setup-${version}.${ext}` to distinguish it from the single-file regular installer.

### What you need to do

**If you saw the mmap error on 0.8.2:**

1. Update to the 0.8.3 source.
2. Set `HUGGINGFACE_TOKEN` (still required for the diarization model — see the existing instructions in `WINDOWS_BUILD.md`, or re-run the bundle build with `--no-diarization` if you don't want diarization).
3. Re-run `npm run dist:win:full`. The bundle build now stops cleanly if the token is missing instead of poisoning the installer step. The installer build now uses `nsis-web` and produces both the stub `.exe` and the `.7z` archive.

**For distribution:**

- Upload BOTH files to your GitHub release: `Lexees-Web-Setup-0.8.3.exe` AND `lexees-ai-0.8.3-x64.nsis.7z` (plus the auto-update metadata files: `latest.yml`, `*.blockmap`). The release workflow in `.github/workflows/release.yml` already does this — it uploads everything in `release/`.
- End users only see the `.exe` link; the installer downloads the `.7z` automatically from the same release. Users who want an offline install can download both files from the release and drop them in the same folder before running the installer.

**Resuming a partial bundle build:** if your `whisper-bundle/` is half-built from the 0.8.2 attempt, use the dedicated keep-script so the build script reuses what's already there:

```cmd
set HUGGINGFACE_TOKEN=hf_yourTokenHere
npm run build:whisper:keep
```

(Or `npm run build:whisper:keep:no-diar` to also skip the diarization step in the resume.) The script's existing idempotency checks skip the already-downloaded Python distribution, pip installs, and the Whisper small model. The diarization model and the script copy (step 8) re-run since they hadn't completed.

You can also call the .cmd wrapper directly with any combination of flags:

```cmd
scripts\build-whisper-bundle.cmd --keep --no-diarization
```

Why the dedicated npm scripts instead of `npm run build:whisper -- --keep`? npm 10 already warns *"Unknown cli config '--keep'. This will stop working in the next major version of npm"* — npm 11+ will refuse to forward unknown flags after `--`. The pre-configured scripts (`build:whisper:keep`, `build:whisper:cpu`, `build:whisper:no-diar`, `build:whisper:cpu-no-diar`, `build:whisper:keep:no-diar`) bake the flags into the npm-script definition so no `--` forwarding is needed.

### Notes

- The `nsis-web` switch is forced by the upstream NSIS bug — there's no electron-builder config that lets the regular `nsis` target embed a >2 GB archive. If `electron-builder` ever ships with NSIS 3.10+ (which has 64-bit support and a much higher embedded-file ceiling), we can move back to the single-file installer for the full build. As of 0.8.3 they ship NSIS 3.0.4.1.
- The OpenAI-only build (`npm run electron:dist:win`) is unaffected — it stays as a regular `nsis` single-file installer because no bundle is embedded and the total stays under 100 MB.
- Auto-updater behaviour is unchanged. `electron-updater` works with both `nsis` and `nsis-web` outputs via the same `latest.yml` metadata file produced by electron-builder; the auto-update path silently fetches the new `.7z` next to the new `.exe` in the GitHub release.
- The portable target (`electron:dist:win-portable`) is also unaffected — it produces a single-file self-extracting `.exe` that doesn't go through the NSIS .7z embedding path, so the mmap limit doesn't apply. It's still useful if you specifically want a no-installer experience, though the file size is the same.

### Size table for what you can ship

The compressed `.7z` for the full build is roughly the same size whether shipped as a `nsis-web` split package or attempted as a single `nsis` installer — what changes is just where the `.7z` lives. The web installer keeps it as a sibling file instead of embedding it.

| Build flavour | Command | Stub installer | Bundle .7z | OpenAI | Local CPU | Local GPU | Diarize |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenAI-only (regular `nsis`) | `npm run electron:dist:win` | ~80 MB single .exe | (none) | ✓ | ✗ | ✗ | OpenAI only |
| CPU only (regular `nsis`) | `npm run build:whisper -- --no-gpu --no-diarization && npm run electron:dist:win` | ~1.5 GB single .exe | (none) | ✓ | ✓ | ✗ | OpenAI only |
| CPU + diarization (regular `nsis`) | `npm run build:whisper -- --no-gpu && npm run electron:dist:win` | likely OK at ~1.9 GB; switch to `nsis-web` via `dist:win:full` if mmap errors | (none) | ✓ | ✓ | ✗ | OpenAI + Local (CPU) |
| GPU, no diarization (requires `nsis-web`) | `npm run build:whisper -- --no-diarization && npm run electron:dist:win -- --win nsis-web --x64` | `Lexees-Web-Setup-X.Y.Z.exe` ~2 MB | ~2.2 GB | ✓ | ✓ | ✓ | OpenAI only |
| **Full (default `dist:win:full`, `nsis-web`)** | **`npm run dist:win:full`** | **`Lexees-Web-Setup-X.Y.Z.exe` ~2 MB** | **~2.8 GB** | **✓** | **✓** | **✓** | **OpenAI + Local (CPU/GPU)** |

The 2 GB single-installer ceiling means that **any flavour that includes PyTorch CUDA** has to use `nsis-web`. CPU-only-with-diarization sits right at the edge — it should work as a regular `nsis`, but if you see the mmap error, route it through `dist:win:full`'s `nsis-web` path.

---

## [0.8.2] — 2026-06-01

### Added — Transcribe existing audio-only meetings, and import audio files from disk

Two new paths into the transcription pipeline that don't require recording in the app:

- **"Transcribe this audio" on an audio-only history entry.** Click any meeting that was saved via "Keep Audio Only" (or recovered from disk via Settings → Recover missing meetings) and you'll see a new primary button under the audio player. Clicking it pulls the saved recording back from `<dataDir>/recordings/<id>.<ext>`, runs it through the regular Whisper → AI summary pipeline using your current Settings (engine, diarization, language), and **patches the existing history entry in place** with the resulting transcript, summary, segments, diarization info, and cost. Attachments, folder assignment, and chat-with-meeting history are preserved.
- **"Import audio file" on the idle screen.** Below the Start Recording button there's now a secondary CTA that opens a native file picker (accepts `.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, `.flac`, `.mp4`, `.aac`, `.aif/.aiff`). Pick a file and Lexees uploads it to `<dataDir>/recordings/`, generates a duration probe, runs the transcription pipeline, and saves the result as a new meeting in history — same as if you'd recorded it live in the app.

### How it's wired

- **`saveToHistory` now accepts an optional `targetEntryId`.** When set, it patches that entry in place instead of creating a new one. The patch preserves `id`, `date`, `recording_id`, `recording_ext`, `attachments`, `folder`, and `chat_history`; updates `title`, `duration`, `lang`, `summary`, `transcript`, `segments`, `diarization`, `summary_filename`, and `cost`; and clears `audio_only`. Existing call sites (fresh recordings, retry-transcription, audio-only stop) still pass `null` and get the old create-new behaviour.
- **`runTranscriptionPipeline` and `processWithAI` got a `targetEntryId` plumb-through** so callers can route the result into an existing entry without forking the pipeline. Long-audio chunking, diarization, GPU offloading, cost calculation — all the same code paths.
- **`historyRef` and `viewingMeetingRef` were added** so `saveToHistory` (a `useCallback` with `[]` deps to avoid recreating on every render) can read the latest state without stale-closure bugs. Two tiny `useEffect`s keep them synced.
- **`transcribeExistingMeeting(meetingId)`** is a new useCallback that pulls the entry from history, fetches the audio blob from `/api/recordings/<id>`, resets session state, drops out of the history view, sets phase to `transcribing`, and dispatches to `runTranscriptionPipeline({ targetEntryId })`. The regular transcribing → processing → done phases run their course; when "done" hits, the patched entry is visible in the sidebar with the new transcript.
- **`importAudioFromDisk(file)`** is the disk-import counterpart. Light MIME sniff (allows files with empty `File.type` as long as the extension matches an audio format we recognise); probes duration via `probeAudioDuration` so the long-audio chunker can make its decision; generates a fresh recording ID; uploads to the existing `POST /api/recordings/:id` endpoint; then calls `runTranscriptionPipeline` with no `targetEntryId` so saveToHistory creates a new entry. The post-pipeline rename step still runs, so the file on disk ends up as `<yyyy-mm-dd>-<title-slug>.mp3` (or `.webm` if ffmpeg isn't installed), exactly matching what a live recording would produce.

### UI placement

- The **"Transcribe this audio"** button appears as a primary-styled (magenta) CTA inside the audio-only placeholder card on the meeting view, just below the *"No transcript or AI analysis was generated for this recording."* explainer. Hidden automatically when there's no `recording_id` on the entry (legacy entries from before 0.3.6) — instead the card shows a small italic note explaining why transcription isn't possible.
- The **"Import audio file"** button is a ghost-styled secondary CTA below "Start Recording" on the idle splash, separated by a centred `or` divider. Uses a hidden `<input type="file">` triggered by the visible button; resets its `value` after every pick so the user can re-import the same file if they want to redo it.

### What you'll see in flight

Both flows reuse the existing transcribing-phase UI verbatim — same spinner, same chunk-progress bar for long audio, same model-load wait if the local Whisper server needs to spin up. The first time you import a long file with the local engine, you'll see the "Local Whisper server starting up…" pre-flight delay from 0.6.2; subsequent imports in the same session re-use the loaded model.

For transcribe-existing on a meeting that already had attachments or a folder assigned, you can verify the patch worked by going back to Meeting History after the pipeline finishes — the entry still has all its attachments, still lives in the same folder, and the chat panel still has its prior conversation, but now also has the summary sections and full transcript on display.

### Notes
- Cost tracking works on both new flows the same way it does for fresh recordings. The cost badge in the upper-right reflects the actual tokens + audio minutes consumed.
- Importing very large audio files (> 100 MB) is supported but the in-browser upload is sequential — there's no resume or chunked-upload protocol. A failed upload requires re-importing the file. The server's 500 MB cap on `/api/recordings/:id` is still the hard limit.
- The disk-import path does NOT verify the file is actually decodable until the pipeline runs. If you pick something that ffmpeg/Web Audio can't decode (corrupt file, exotic codec), you'll see a transcription error after the upload completes, not at file-pick time. The file stays in `<dataDir>/recordings/` until you delete the resulting failed entry from history.
- When transcribing an existing audio-only entry, the entry's stored `date` is preserved — that's when the recording was made, not when you transcribed it. The `summary_filename` uses that same date so the auto-saved `.md` file on disk pairs correctly with the existing `.mp3`.

### Size table for what you can ship

Unchanged from 0.8.0 / 0.8.1 — this release adds React UI + glue code (~2 KB more gzipped), no new dependencies, no bundle changes, no installer changes. Reuse any cached `whisper-bundle/` for the fast `electron:dist:win` path.

| Build flavour | Command | Installer .exe | OpenAI | Local CPU | Local GPU | Diarize |
| --- | --- | --- | --- | --- | --- | --- |
| OpenAI-only | `npm run electron:dist:win` (no bundle) | ~80 MB | ✓ | ✗ | ✗ | OpenAI only |
| CPU only | `npm run build:whisper -- --no-gpu --no-diarization && npm run electron:dist:win` | ~1.2 GB | ✓ | ✓ | ✗ | OpenAI only |
| CPU + diarization | `npm run build:whisper -- --no-gpu && npm run electron:dist:win` | ~1.9 GB | ✓ | ✓ | ✗ | OpenAI + Local (CPU) |
| GPU, no diarization | `npm run build:whisper -- --no-diarization && npm run electron:dist:win` | ~2.2 GB | ✓ | ✓ | ✓ | OpenAI only |
| **Full (default `dist:win:full`)** | **`npm run dist:win:full`** | **~2.8 GB** | **✓** | **✓** | **✓** | **OpenAI + Local (CPU/GPU)** |

The new Transcribe / Import flows work on every flavour, because they reuse the same `/api/whisper` proxy that the recording path uses. On the OpenAI-only build, both flows route to OpenAI; on the full build, they honour your current Settings → Transcription engine pick.

---

## [0.8.1] — 2026-05-31

### Fixed — Settings UI implied diarization only works with the local engine

The Diarize toggle in Settings had a helper line saying *"Label transcript segments by speaker. Requires the local engine + an HF token."* That was wrong, and it had been wrong for a while: the OpenAI engine has supported diarization since the 0.3.5 timeframe via the `gpt-4o-transcribe-diarize` model. The code path worked correctly — when a user picked OpenAI **and** toggled Diarize on, the client switched to `gpt-4o-transcribe-diarize` with `response_format=diarized_json` automatically. But the static helper text told users diarization wasn't an option for OpenAI, so they never enabled it to discover the contextual info-box that explains how it actually works.

### Fixes

- **The Diarize toggle's description is now engine-aware.** With OpenAI selected, it reads: *"Label transcript segments by speaker. Uses OpenAI's gpt-4o-transcribe-diarize — no extra setup beyond your OpenAI API key."* With Local selected: *"Label transcript segments by speaker. Uses local pyannote.audio — needs an HF token unless your install ships the bundled diarization model (0.8.0+)."*
- **The Transcription Engine picker is now labelled correctly for the 0.8.0 bundle.** The button used to say "Local (CPU)", but the 0.8.0 bundle auto-detects CUDA at startup and uses GPU when available — so "Local (CPU)" was actively misleading for NVIDIA users. Now it's just **Local**, with the description below clarifying: *"Runs faster-whisper on this machine. Auto-uses your NVIDIA GPU when available, falls back to CPU otherwise. Private, no API cost. Diarization supported via pyannote (bundled in 0.8.0+ full builds)."*
- **The Local-engine HF-token warning was softened to acknowledge the bundle.** It used to flatly say "Diarization will fail until you add a token." With the 0.8.0 full build, no token is needed — the diarization model ships pre-cached. The warning now reads: *"If your install includes the bundled diarization model (0.8.0+ full build), no token is needed. Otherwise add one below and accept the terms at huggingface.co/pyannote/speaker-diarization-3.1."*
- **The OpenAI-engine description now explicitly calls out diarization support** so users see it before even toggling: *"Diarization supported via gpt-4o-transcribe-diarize (no extra setup)."*

### Notes
- No code changes to the transcription pipeline itself — this is purely a UI copy fix. Existing builds (0.6.x through 0.8.0) **did** support OpenAI diarization; you could enable it by toggling Diarize on with OpenAI selected and the system would silently route to `gpt-4o-transcribe-diarize`. 0.8.1 just makes that discoverable instead of hidden.
- If you've been using the local engine for diarization specifically because you thought OpenAI didn't support it, you can now switch to OpenAI for diarization too. OpenAI's pricing for `gpt-4o-transcribe-diarize` is the same as `gpt-4o-transcribe` ($0.006/minute of audio); the cost badge in the meeting view tracks this accurately.

### Size table for what you can ship

Unchanged from 0.8.0 — this release only touches React UI copy (the JS bundle grew from 262.73 KB to 263.33 KB gzipped, ~600 bytes for the longer helper text). No new dependencies, no bundle changes, no installer changes. If you have a `whisper-bundle/` directory cached from a 0.8.0 build, you can reuse it for 0.8.1; just `npm run electron:dist:win` finishes in ~30 seconds instead of the 30–45 minute bundle rebuild.

| Build flavour | Command | Disk after install | Installer .exe | OpenAI | Local CPU | Local GPU | Diarize |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenAI-only | `npm run electron:dist:win` (no bundle) | ~150 MB | ~80 MB | ✓ | ✗ | ✗ | OpenAI only |
| CPU only | `npm run build:whisper -- --no-gpu --no-diarization && npm run electron:dist:win` | ~1.6 GB | ~1.2 GB | ✓ | ✓ | ✗ | OpenAI only |
| CPU + diarization | `npm run build:whisper -- --no-gpu && npm run electron:dist:win` | ~2.6 GB | ~1.9 GB | ✓ | ✓ | ✗ | OpenAI + Local (CPU pyannote) |
| GPU, no diarization | `npm run build:whisper -- --no-diarization && npm run electron:dist:win` | ~2.9 GB | ~2.2 GB | ✓ | ✓ | ✓ | OpenAI only |
| **Full (default `dist:win:full`)** | **`npm run dist:win:full`** | **~3.8 GB** | **~2.8 GB** | **✓** | **✓** | **✓** | **OpenAI + Local (CPU/GPU pyannote)** |

All flavours now correctly advertise both OpenAI-and-Local diarization in the UI — the only thing the size differences buy you is whether the **local** diarization path is available. OpenAI diarization works on every flavour (including the 80 MB OpenAI-only build) as long as you have an OpenAI API key configured, because the diarization runs on OpenAI's servers via `gpt-4o-transcribe-diarize`.

---

## [0.8.0] — 2026-05-30

### Added — Bundled diarization + GPU offloading + on-demand server start

0.7.0 shipped local transcription out of the box but stopped short of bundling speaker diarization or GPU support. 0.8.0 closes both gaps:

- **Pyannote speaker diarization is now bundled.** The 0.8.0 full installer ships `pyannote.audio` and a pre-downloaded `pyannote/speaker-diarization-3.1` model alongside the Whisper bundle. Toggling "Diarize" in Settings now just works — no manual `pip install pyannote.audio` step, no HuggingFace token required at runtime (the build script grabs the gated model once, then ships it as offline files).
- **GPU offloading for local transcription.** The bundle now installs the CUDA-enabled PyTorch wheels by default (`torch==2.4.1+cu121`, `torchaudio==2.4.1+cu121`), and `whisper_server.py` auto-detects CUDA at startup. If a user has an NVIDIA GPU with current drivers, transcription runs on the GPU — typically 5–10× faster than CPU. If they don't, ctranslate2 and pyannote both fall back to CPU automatically. The existing per-request `diarize_gpu` setting in Settings already routes diarization through CUDA when available.
- **On-demand server start.** Pre-0.8.0, the bundled Python server spawned eagerly on every app launch — wasted ~1–2 GB of RAM for users who only use the OpenAI engine. Now the spawn decision is data-driven:
  - If the user's persisted `transcription_engine` setting is `local`, the server starts eagerly on app launch (so the transcribe button responds instantly).
  - If it's `openai` (or any other value), the server doesn't start at launch — but the moment the user switches to local and clicks Transcribe, `server.js`'s `/api/whisper` handler triggers a spawn via the new `ensureWhisperReady` callback wired in from `electron/main.mjs` and waits for the model to load before piping audio upstream.
  - This auto-start is **idempotent**: concurrent transcribe requests share the same spawn promise, so we never end up with two Python processes fighting for port 8000.

### What's new internally

- **`scripts/build-whisper-bundle.py` gained `--no-gpu` and `--no-diarization` flags.** The default builds the full bundle (~3.8 GB on disk, ~2.8 GB compressed in the installer). Use `--no-gpu` for the CPU-only variant (~1.6 GB) or `--no-diarization` to skip pyannote (~2.9 GB with GPU). The script reports which features are bundled when it finishes.
- **HuggingFace cache bundled.** The diarization model is downloaded into `whisper-bundle/hf-cache/hub/` at build time, and `electron/main.mjs` exports `HF_HOME` and `HUGGINGFACE_HUB_CACHE` to point at that cache when spawning the server. Pyannote's `Pipeline.from_pretrained` finds the model offline.
- **Build now requires `HUGGINGFACE_TOKEN`.** The pyannote diarization model is gated on HuggingFace. The build user must:
  1. Visit huggingface.co/pyannote/speaker-diarization-3.1 and click "Agree".
  2. Create a personal access token (read scope).
  3. Set `HUGGINGFACE_TOKEN` in the shell before running `npm run build:whisper`.
  The script fails with an explanatory error if the token is missing. Pass `--no-diarization` to skip this requirement.
- **`whisper_server.py`** now auto-detects GPU via `torch.cuda.is_available()` (falling back to CPU when PyTorch is missing or no CUDA driver is present). The detection runs once at startup, no env var required. Users can still pin a specific device via `WHISPER_DEVICE=cpu` or `WHISPER_DEVICE=cuda`.
- **New `/v1/health` endpoint on the Whisper server.** Reports `{device, model, diarization_available, gpu_available, bundle: {diarization, gpu}}`. Used by:
  - The new `GET /api/whisper/health` Express proxy in `server.js`, which the renderer can poll to discover capabilities (used in Settings to enable/disable the Diarize toggle dynamically).
  - The startup banner the Python server prints, so the Electron log clearly shows which features are active.
- **`lexees.whisperBundleStatus()` IPC now returns `{bundled, running, root, features: {diarization, gpu}}`** instead of the old `{bundled, running, root}`. The renderer-side Settings will use the features map to render appropriate labels (queued for 0.8.1 — IPC is in place).

### Notes on size

| Build flavour | Disk after install | Installer .exe | What works |
| --- | --- | --- | --- |
| OpenAI-only (`electron:dist:win`, no bundle) | ~150 MB | ~80 MB | OpenAI transcription only |
| Full, no GPU, no diarization | ~1.6 GB | ~1.2 GB | CPU transcription |
| Full, GPU, no diarization | ~2.9 GB | ~2.2 GB | CPU+GPU transcription |
| Full, no GPU, diarization | ~2.6 GB | ~1.9 GB | CPU transcription + CPU diarization |
| **Full, GPU, diarization (default `dist:win:full`)** | **~3.8 GB** | **~2.8 GB** | **everything** |

We ship the full build by default because anything less reopens the support tickets we built 0.7.0 and 0.8.0 to close. The flags exist for users with bandwidth constraints or who specifically don't want the diarization model on disk.

### Notes on first-launch behaviour

When a user first switches to "Local (CPU)" and clicks Transcribe, the Python interpreter cold-starts, faster-whisper imports ctranslate2, the small Whisper model loads from disk (~5–15 s on a typical CPU, 2–5 s on GPU), and if diarization is enabled the pyannote pipeline loads its segmentation + speaker-diarization models (~5–10 s extra). The renderer's existing "Transcribing with Whisper…" spinner covers the wait; subsequent transcriptions in the same session re-use the loaded models and complete in seconds.

If the bundled server fails to start within 90 seconds (the `WHISPER_READY_TIMEOUT_MS` constant in `electron/main.mjs`), the proxy returns the existing 502 with the actionable error message from 0.6.2.

### Caveats
- The GPU path is **NVIDIA-only**. Intel Arc and AMD GPUs don't work with PyTorch CUDA wheels; they fall back to CPU silently. CTranslate2 has experimental ROCm support but we don't ship those wheels.
- **CUDA driver version matters.** The CUDA 12.1 wheels need NVIDIA driver ≥ 525 (Windows). Older drivers will report "no CUDA device available" and the bundle silently falls back to CPU.
- **GPU memory.** The small Whisper model + ctranslate2 use ~1.5 GB of VRAM. Pyannote diarization uses ~1.5 GB more when active. Users with 4 GB GPUs (older laptops) may see OOM errors with both engines on GPU simultaneously — `WHISPER_DEVICE=cpu` is the workaround.
- **First-time CUDA initialization on Windows is slow.** Up to 60 seconds for the first transcription after install, while the CUDA libraries are paged in. The 90-second `WHISPER_READY_TIMEOUT_MS` is sized for this.

---

## [0.7.0] — 2026-05-29

### Added — Self-contained Local (CPU) Whisper out of the box

The pre-0.7.0 Electron Windows build was OpenAI-only: "Local (CPU)" appeared in Settings but didn't work unless the user installed Python and ran `whisper_server.py` themselves. 0.7.0 ships a **fully self-contained Whisper bundle** with the installer — portable Python 3.11 + faster-whisper + the small Whisper model — and auto-spawns it on app launch. End users get local transcription working out of the box, with no Python install, no command-line setup, and no API costs.

### What's in the new bundle

A new directory `whisper-bundle/` is produced by `scripts/build-whisper-bundle.py`:

- `whisper-bundle/python/` — Python 3.11 embeddable Windows distribution (~30 MB), patched so `Lib/site-packages` works correctly.
- `whisper-bundle/python/Lib/site-packages/` — `faster-whisper`, `ctranslate2`, `fastapi`, `uvicorn`, `python-multipart`, `huggingface_hub`, and all transitive deps.
- `whisper-bundle/models/faster-whisper-small/` — the Whisper small model files pre-downloaded from HuggingFace (`Systran/faster-whisper-small`, ~488 MB). At runtime the server loads from this on-disk path — no HF call ever happens after installation.
- `whisper-bundle/whisper_server.py` — copy of the same script used in dev mode.
- `whisper-bundle/run.cmd` — manual launcher for debugging the bundle outside Electron.

Total bundle size: ~1.2 GB on disk, ~1.0 GB after NSIS compression. The full installer is ~1.3 GB total.

### How the bundle gets into the installer

- New `extraResources` entry in `package.json`'s electron-builder block copies `whisper-bundle/` into `<install>\resources\whisper-bundle\` at install time.
- `scripts/ensure-whisper-stub.js` runs before electron-builder and drops a `NOT_BUILT.txt` placeholder if no real bundle is present, so the old `npm run electron:dist:win` command still produces a valid (OpenAI-only) installer for users who don't want the size hit.

### How Electron spawns the server

`electron/main.mjs` gains `startBundledWhisper()` / `stopBundledWhisper()` plus an `isPortOpen` helper:

1. On `app.whenReady()` (after the BrowserWindow appears), the main process looks for `<resourcesPath>/whisper-bundle/python/python.exe` and `whisper_server.py`.
2. If both exist, it pre-flights port 8000 — if something's already there (user started a server manually, or the port is squatted) it backs off.
3. Otherwise it spawns `python.exe whisper_server.py` with these env vars:
   - `WHISPER_MODEL_PATH=<bundle>/models/faster-whisper-small` — loads from disk, no HF call.
   - `WHISPER_DEVICE=cpu`, `WHISPER_HOST=127.0.0.1`, `WHISPER_PORT=8000`.
   - `PYTHONIOENCODING=utf-8` to keep Windows console codepage mismatches from clobbering stdout.
   - `windowsHide: true` so no flashed console window appears.
4. On `app.before-quit` the process is killed via `taskkill /pid <pid> /f /t` on Windows (the `/t` is important — uvicorn spawns worker processes that outlive the parent without it).

Model loading takes 5–15 seconds on a typical CPU. During that window, the existing `/api/whisper` pre-flight check (from 0.6.2) returns the clean "Local Whisper server is not running" 502 — but with the bundle, that message disappears as soon as the model finishes loading, and transcription just works on the next attempt.

### Two installer flavours from now on

- **`npm run electron:dist:win`** — OpenAI-only, ~150 MB. Same as before. Auto-spawn detects no bundle and silently no-ops.
- **`npm run dist:win:full`** — runs `build:whisper` first, then `electron:dist:win`. Full ~1.3 GB installer with bundled local Whisper.

### `whisper_server.py` changes

- **Default model is now `small`** instead of `medium`. On CPU, `medium` takes 30–60 s per minute of audio on modern hardware — unacceptable for an interactive meeting recorder. `small` is roughly 4× faster (8–15 s/min) with only a marginal accuracy drop for clear speech. `medium` is still available via `WHISPER_MODEL=medium`.
- **New `WHISPER_MODEL_PATH` env var** lets the bundle point the server at an on-disk model directory instead of a HuggingFace model name. `faster-whisper`'s `WhisperModel` accepts either form natively; we just plumb the path through. Used by `electron/main.mjs` so the bundled server never hits the network.
- **New `WHISPER_PORT` env var** for parity with the host setting (was hard-coded to 8000).
- **Default bind host is now `127.0.0.1`** (was `0.0.0.0`). The dev workflow can still set `WHISPER_HOST=0.0.0.0` for network access if needed, but the end-user install should never be reachable from other machines.

### Auto-spawn status surfaced via IPC

New `lexees.whisperBundleStatus()` bridge in `electron/preload.cjs` returns `{bundled, running, root}` so the renderer can show the user whether they got the full or OpenAI-only build. (The UI hook for this — labelling "Local (CPU) – bundled" vs "Local (CPU) – not installed" in the Settings dropdown — is queued for 0.7.1; for 0.7.0 the IPC handle is in place and the UI is unchanged.)

### What's not in 0.7.0

- **Diarization is still not bundled.** Pyannote.audio + PyTorch CPU + the speaker-diarization-3.1 model add ~1.4 GB. Users who want diarization in 0.7.0 install it manually into the bundle's Python: `cd <install>\resources\whisper-bundle && python\python.exe -m pip install pyannote.audio`. See WINDOWS_BUILD.md → "Adding diarization to a built bundle" for the full recipe.
- **macOS/Linux self-contained builds.** The bundle pipeline downloads the Windows-only embeddable distribution. Linux/macOS users still need a system Python — `npm run serve` continues to auto-spawn the system `whisper_server.py` the way it always did.
- **Code signing.** The bundle includes a Python `python.exe` that's not signed by Lexees, so SmartScreen / Windows Defender may behave oddly on first install. Signed builds are still TODO.

### Notes
- The first launch after install is slower than subsequent ones because faster-whisper memory-maps the model into RAM. Once loaded, transcription throughput is steady at 8–15 s per minute of audio.
- The bundle's Python is just regular Python — anything pip-installable can be added. Power users can `pip install` extra deps into it without recompiling Lexees.
- If you want to swap the small model for medium or large-v3, replace `whisper-bundle/models/faster-whisper-small/` with the model directory of your choice and set `WHISPER_MODEL_PATH` to point at it. The bundle pipeline always ships small for size reasons, but the runtime accepts any faster-whisper-compatible directory.
- The build script (`scripts/build-whisper-bundle.py`) is Windows-only. On a fresh Windows checkout: `py -3.11 scripts\build-whisper-bundle.py` from the project root, or just `npm run build:whisper`. Takes ~10–20 minutes (most of it is the model download).

---

## [0.6.2] — 2026-05-28

### Fixed — "Local (CPU)" transcription engine no longer fails with "Failed to fetch"

When the local Whisper engine was selected and the Python `whisper_server.py` wasn't reachable, the transcription request died with the cryptic browser-level error **`Transcription failed: Failed to fetch`** — no indication of what went wrong or how to fix it. Worst case in the Electron Windows build, where `whisper_server.py` is deliberately not auto-spawned (the installer doesn't bundle Python), so anyone selecting "Local (CPU)" without manually starting the server would hit this every time.

### Root cause

Two compounding issues in the `/api/whisper` proxy:

- **Race condition between the upstream error and the in-flight upload.** The handler did `req.pipe(upstream)` immediately, then registered `upstream.on('error')` to send a 502 reply. When upstream errored on connect (ECONNREFUSED, because the Python server wasn't running), the destroyed socket tore down the connection BEFORE the 200+ MB multipart audio upload from the renderer finished streaming through. The OS reset the TCP socket mid-request and Chrome's `fetch()` rejected with the generic `TypeError: Failed to fetch` — bypassing the JSON error body entirely.
- **No upstream-reachability pre-check.** Even with a perfect error path, blindly piping audio megabytes at a port that isn't listening is wasteful and brittle.

### Fixes

- **Pre-flight the upstream port.** `/api/whisper` now calls `isPortOpen(WHISPER_HOST, WHISPER_PORT)` BEFORE piping any body for the local engine. The probe takes ~5 ms on localhost when the server is up. If the port isn't open, the handler skips the pipe entirely.
- **Drain the request body before responding.** New helper `drainRequestThenRespond(req, res, status, body)` quietly consumes any remaining client upload bytes (`req.on('data', () => {})`) and only fires the 502 once the request has fully ended. This prevents the TCP reset that produces "Failed to fetch" — the browser sees a clean HTTP response with a parseable JSON error.
- **Same pattern applied to the OpenAI branch.** When OpenAI's API is unreachable (network down, DNS broken), the proxy now drains too instead of resetting the socket.
- **Server error message tells the user exactly what to do:** *"Local Whisper server is not running at localhost:8000. Either start whisper_server.py from the Lexees install directory (needs Python 3.10+ with faster-whisper installed), or open Settings → Transcription engine and switch to "OpenAI"."*
- **Mirror change in `vite.config.js`** — the dev middleware uses the same `isPortOpen` + `drainRequestThenRespond` so `npm run dev` and the Electron build behave identically.
- **Client-side error message improved too.** If the renderer's `fetch()` itself still rejects (e.g. some lower-level network glitch the server fix can't address), `App.jsx` now sniffs for `failed to fetch` / `network error` / `load failed` patterns and appends a contextual hint instead of dumping the raw browser string.
- **Retry-hint suppression.** When the server's error message already contains actionable instructions (mentions Settings, Python, whisper_server, API key, etc.), the generic "click Retry transcription" hint is no longer appended — that hint is misleading for configuration problems, since clicking Retry without fixing the underlying issue will fail again.

### What you need to do
- **Rebuild the Windows installer:** `npm run electron:dist:win` produces `release/Lexees-Setup-0.6.2.exe`.
- **If you actually want to use Local (CPU) transcription:**
  1. Install Python 3.10+ and `pip install -r requirements.txt` (or however your environment provides faster-whisper).
  2. From the Lexees install directory (typically `C:\Users\<you>\AppData\Local\Programs\lexees-ai\resources\app.asar.unpacked\` or similar — wherever `whisper_server.py` lives), run `python whisper_server.py` in a separate console window. Keep it open while using Lexees.
  3. Then start transcribing — the pre-flight will see the open port and proxy normally.
- **If you just want to record without setting up Python:** Open Settings → Transcription engine and pick **OpenAI**. Make sure your OpenAI API key is set. No Python needed.

### Notes
- The Windows installer doesn't bundle the Python runtime or `whisper_server.py` itself — that's an intentional packaging decision. The build is targeted at users who want OpenAI transcription out of the box. The local server option remains in the UI for developers and self-hosters who already have a Python environment, but is not the default and is not turnkey on Windows.
- If you want a turnkey local-Whisper Windows build, that's a separate project: shipping a portable Python with faster-whisper, the model weights, and a Windows service wrapper would add ~2 GB to the installer. Not impossible — file a request if there's demand.
- For the OpenAI path, the new drain-on-error behaviour also means that an OpenAI outage (or a 429 rate-limit) will surface as a proper 502 with the API's actual error message instead of "Failed to fetch". This is strictly an improvement.

---

## [0.6.1] — 2026-05-27

### Fixed — history.json silently stopped updating after a certain size

A bug that's been lurking since 0.5.5 (when disk-backed history was introduced) and which got dramatically worse with 0.6.0's attachments: once `history.json` grew past ~1 MB, every subsequent `POST /api/history` was silently rejected with HTTP 413 and the file froze in time. Users would see new `.mp3` files in `recordings/` and new `.md` files in `summaries/` for every meeting they recorded, but the sidebar list would stop growing because none of the new entries were being written to `history.json`.

### Root cause

Three compounding issues, in order of severity:

- **Global Express JSON-body limit was 1 MB, smaller than the per-route limit.** `server.js` mounted `app.use(express.json({ limit: '1mb' }))` globally before any route handlers. Even though `/api/history` declared its own per-route `express.json({ limit: MAX_HISTORY_BYTES })` with a 20 MB ceiling, the global middleware runs first — and once it rejects a request with 413, the route handler never sees it. The per-route limit was effectively dead code. As soon as the cumulative history (transcripts + chat history + cost data + base64-encoded photo attachments) crossed 1 MB, every save was silently dropped.
- **Client never checked `response.ok` on the history POST.** The persistence `useEffect` only had `.catch()`, which only fires on network errors. A 413 HTTP response resolves successfully from the browser's POV, so the failure was completely invisible — no console warning, no UI indication. A user could record dozens of meetings between failures and notice nothing until they restarted the app.
- **`localStorage.setItem` calls were inside the React reducer.** If a user's localStorage hit its quota (5–10 MB depending on the browser), the `setItem` throw would propagate out of the `setHistory((prev) => …)` updater and React would skip the state update entirely. The new meeting wouldn't appear in the in-memory list either, let alone get POSTed.

### Fixes

- **Bumped global `express.json` limit to 25 MB** in `server.js`, and added a long explanatory comment about why this has to be at least as big as any per-route limit. Also raised `MAX_HISTORY_BYTES` to 25 MB for parity, since attachments stored as base64 in history entries grow fast. (Mirror change in `vite.config.js` was unnecessary — the dev middleware uses a manual `readBody` stream with no length cap.)
- **Client now checks `response.ok` on every history POST**, surfaces the failure as a red banner at the top of the main view (`Could not save history to disk. Your in-memory meeting list is fine but new entries are not being written to history.json.`), and clears the banner on the next successful write. The same logic is applied to `/api/folders` POSTs, but only logged to the console because folder data is tiny.
- **Wrapped every `localStorage.setItem(HISTORY_KEY, …)` and `setItem(FOLDERS_KEY, …)` call in try/catch.** A quota-exceeded throw is now swallowed silently — the server is the durable source of truth, so losing the localStorage mirror is harmless. This means even if the browser/Electron storage quota is breached, the React state update still completes and the meeting still gets POSTed to the server.

### Added — Recover history from disk

For users whose `history.json` is already behind, there's now a recovery flow:

- **New endpoint `GET /api/recover-history`** scans the data folder's `summaries/` directory for `.md` files that don't appear in the current `history.json`, parses each back into a minimal history entry (title, date, duration, summary text, key points / issues / decisions / next steps, full transcript), and matches it with the audio file in `recordings/` that shares the same base name. Orphan audio files with no matching `.md` are also picked up as `audio_only` entries. Returns the candidate list without writing anything — the merge is explicit.
- **New "Recover missing meetings" panel in Settings.** Click *Scan disk for missing meetings* and the dialog shows the candidate count with a preview list (first 30). Click *Add N meetings* to merge them into history; cancel to abandon. The merge is idempotent: re-running the scan won't double-add anything because the client dedupes by `summary_filename` and `recording_id`.
- **Caveats** documented in the UI: cost data, chat history, attachments, and segment-level diarization timestamps can't be reconstructed from the `.md` because that format doesn't capture them. The recovered entries still play back audio, render the summary sections, and show the full transcript — which is the 90% of why you'd want them back.

### Notes
- The new red banner is dismissable but reappears on every failed POST until the underlying cause is resolved. Don't dismiss it without addressing whatever's making the server reject — once the file is out of sync, every subsequent save makes the gap wider.
- If you're upgrading from 0.6.0 and have meetings on disk that aren't in history, the upgrade itself does nothing automatic: open Settings → Recover missing meetings and click Scan. We considered making this run automatically on first launch of 0.6.1, but a silent retroactive merge felt too invasive — better to let the user see the count and confirm.
- For users with very heavy attachment use (many photos per meeting), `history.json` will still eventually grow large. The right longer-term fix is to move attachments into their own `<dataDir>/attachments/<id>/` directory like recordings/summaries already do, and have history only store metadata + paths. That's a bigger refactor — deferred until someone actually hits the 25 MB cap.

---

## [0.6.0] — 2026-05-26

### New Features

- **Meeting cost display.** After transcription completes, a small cost pill appears in the upper-right corner of the results view showing the total USD cost of the AI call (Claude or GPT-4o-mini tokens) plus the Whisper API charge when OpenAI transcription is used. Clicking the pill opens a breakdown: input tokens, output tokens, audio minutes, and per-service sub-totals. Cost is also stored on each history entry and shown in a subtle tint in the sidebar list. Local Whisper (free) shows $0.00.

- **File & photo attachments on meetings.** Every meeting in Meeting History (and the current-session done view) now has an **Attachments** section at the bottom of the page. Drag-and-drop or click to attach photos, PDFs, Word docs, spreadsheets, or any file up to 8 MB. Image attachments display as thumbnails; other files show a file-chip. Any attachment can be previewed/downloaded or removed. Attachments are stored alongside the meeting entry in history and survive restarts. The sidebar shows a 📎 indicator on entries that have attachments.

- **"Keep Audio Only" button.** When a recording is stopped, a third option — **Keep Audio Only** — now appears alongside "Stop & Transcribe" and "Stop & Delete". Choosing it saves the audio to disk and creates a history entry with the audio player but no transcript or AI analysis. Useful when you want to preserve the audio for later review without incurring AI API costs. Audio-only entries show a 🎙️ badge in the sidebar and a clearly-marked "Audio only — no transcript" label in the meeting view.

---

## [0.5.6] — 2026-04-29

### Fixed — System audio actually captures inside Electron; sidebar shows the date prefix

- **System-audio capture now works in the Electron build.** Toggling "+ System audio" on the splash had no effect — the recording came back with mic only. The bug was on the Electron side: `navigator.mediaDevices.getDisplayMedia({ audio: true })` requires a registered `setDisplayMediaRequestHandler` to return a source. Without it, Electron silently denies the request, the renderer's catch block fires, and recording falls back to mic-only. 0.5.6 wires the handler in `electron/main.mjs`:
  - Auto-picks the entire primary screen (no source-picker dialog — the toggle button is the gesture of consent).
  - Returns `audio: 'loopback'` so Windows captures everything coming out of the speakers (including Zoom/Teams/Meet/browser audio). On macOS this routes through ScreenCaptureKit when available; on Linux it depends on the user's PulseAudio config.
  - Drops the video track immediately (the renderer code already does this — only audio is mixed into the recording).
  - Web build behaviour is unchanged: the browser still pops its native screen-share picker with a "Share tab audio" tickbox.
- **History sidebar entries now show the date prefix.** Each meeting in the sidebar list now renders as `<yyyy-mm-dd> <title>` instead of just `<title>`, mirroring the on-disk filename pattern (`2026-04-29-q1-board-review.md` / `.mp3`). The date is rendered in the muted mono font so it doesn't fight the title for attention. The previous "Apr 29" pill below the title is replaced by just the duration (the date is now in the prefix).

### Notes
- If you toggle "+ System audio" and the recording still has no system audio, the most common causes are:
  - **Output device with no monitor mix** (some virtual audio devices). Windows: switch the system output to a real device, retry.
  - **Windows audio enhancements / spatial audio** can suppress loopback. Right-click the speaker icon → Sound settings → Output device → Properties → turn off Spatial sound.
  - **Bluetooth headsets in HFP mode** sometimes don't expose loopback. Switch to A2DP if the headset supports it (Windows audio panel usually offers both).
- The handler picks the entire screen rather than letting you choose a window. That's deliberate — the video stream is discarded immediately, so picking "the right window" doesn't matter for audio. If we ever expose system-audio routing for specific windows, we'll add a picker.

---

## [0.5.5] — 2026-04-29

### Fixed — Meeting history survives across launches; recordings get title-based filenames (with optional MP3)

Two follow-up fixes after running 0.5.4 in real use:

- **History no longer disappears when the app restarts.** The bug: every time Electron launched, the embedded Express server bound to a fresh random port (`http://127.0.0.1:<port>`), and Chromium's `localStorage` is keyed by origin — so a new port meant a new origin, which meant an empty localStorage bucket, which meant an empty meeting list. The recordings on disk were fine; they just looked orphaned because the index in localStorage was lost.
  - **Server-backed history + folders.** New `/api/history` and `/api/folders` endpoints (GET / POST) persist to `<dataDir>/history.json` and `<dataDir>/folders.json` — same pattern as recordings/summaries. Mounted in both `server.js` and the Vite dev middleware.
  - **Client load + migration.** On mount, the React app fetches both endpoints. If the server has data, it wins. If the server is empty but localStorage isn't (existing users on older builds), the localStorage data is automatically POSTed to the server as a one-time migration, so nobody loses their meeting list.
  - **Mirror to disk on every change.** Two new `useEffect`s POST `history` / `folders` whenever they change. Local state is set first (synchronous, optimistic); the network write is fire-and-forget — a transient server failure never blocks the UI.
- **Recordings now share filenames with their markdown summaries.** Previously the audio was named `r<timestamp>_<rand>.webm` — opaque, not aligned with the `<yyyy-mm-dd>-<title-slug>.md` summary file. 0.5.5 renames the recording right after `saveToHistory` so on-disk pairs look like:
  ```
  <dataDir>/recordings/2026-04-29-q1-board-review.webm   (or .mp3, see below)
  <dataDir>/summaries/2026-04-29-q1-board-review.md
  ```
- **Optional MP3 transcoding.** New `POST /api/recordings/:id/rename` endpoint accepts `{ newId, convertToMp3 }`. When `convertToMp3=true`, the server probes for `ffmpeg` on the system `PATH` (cached after first probe). If found, it transcodes WebM → MP3 (mono, 22050 Hz, 64 kbps — speech-grade, ~30 MB/hr) and deletes the original. If not found, it falls back to a plain rename, keeping the original `.webm`. Either way the recording ends up with the title-derived filename.
- **History entry stays in sync.** After the server confirms the rename, the client patches the matching history entry's `recording_id` and `recording_ext` so the audio player + Open-in-Explorer paths point at the new name.

### Notes
- **Windows users:** ffmpeg isn't installed by default. To get MP3 output, install it via `choco install ffmpeg`, `winget install Gyan.FFmpeg`, or download a static build from https://www.gyan.dev/ffmpeg/builds/ and add it to your `PATH`. Without ffmpeg, recordings stay as `.webm` — still playable in Chrome, Firefox, VLC, and most players, just less universal than MP3.
- **macOS users:** `brew install ffmpeg` works. Linux: your package manager has it.
- The history-on-disk layout means you can sync a folder full of meeting data to Dropbox/iCloud/whatever and pick up your meetings on another machine — set Settings → Data folder to the synced location and the JSON files come along for the ride. (settings.enc still stays at `~/.lexees/` since it's host-bound by encryption.)
- One-time migration of existing localStorage history happens on first launch of 0.5.5. After that the localStorage copy stays in sync as a fallback but is no longer the source of truth.

---

## [0.5.4] — 2026-04-29

### Fixed — Chunked WAV uploads were rejected as "corrupted or unsupported"

Follow-up to 0.5.3. The chunker successfully split long recordings into WAV pieces, but `transcribeWithWhisper` was sending each chunk to OpenAI with a `recording.webm` filename — its extension-detection only knew about `webm` / `ogg` / `mp4` and silently fell back to `webm` for anything else, including WAV. OpenAI's multipart format detector cross-checks the filename and the bytes, so a WAV blob with a `.webm` name tripped a 400 ("Audio file might be corrupted or unsupported") on the very first chunk.

- **`transcribeWithWhisper` now detects WAV, MP3, M4A, FLAC, OGG, MP4, and WebM** and uses the matching extension on the FormData `file` part. WAV chunks now go up as `recording.wav` and OpenAI accepts them.

### Notes
- This was the only blocker stopping the 0.5.3 chunked-transcription path from working end-to-end. With the fix, an 84-minute recording goes up as ~9 WAV chunks of 10 minutes each, transcribed sequentially, with the progress bar visible throughout.

---

## [0.5.3] — 2026-04-29

### Fixed — Long OpenAI recordings actually work now (client-side chunking)

The 0.5.2 "auto-promotion to gpt-4o-transcribe-diarize" was based on a false assumption: I expected `chunking_strategy=auto` to bypass OpenAI's 1400-second per-request duration cap. It doesn't — `chunking_strategy` only addresses the 25 MB **file-size** limit. Every OpenAI transcription model — `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, **and** `gpt-4o-transcribe-diarize` — caps each request at 1400 seconds of audio. So a user with a ~84-min recording was hitting the wall regardless of which model we promoted to. **Sorry for the runaround.**

The real fix: split the audio into ≤ 10-minute pieces ourselves before sending. 0.5.3 does this entirely client-side.

- **`chunkAudioToWav(blob, chunkSec, onProgress)`** — new helper. Decodes the recording via Web Audio's `AudioContext.decodeAudioData`, resamples to 16 kHz mono via `OfflineAudioContext` (mixes stereo → mono in the process), then slices the resulting Float32Array into 600-second chunks and PCM-WAV-encodes each one with a hand-rolled 44-byte RIFF header. Yields ~19 MB chunks — comfortably under both the 25 MB file cap and the 1400 s duration cap.
- **`runTranscriptionPipeline` now branches on duration.** When `effectiveDuration > 1300 s` and the engine is OpenAI, the pipeline:
  1. Calls `chunkAudioToWav()` and shows decoding/resampling/slicing progress.
  2. Iterates the chunks and POSTs each to `/api/whisper` sequentially using the user's chosen OpenAI model (or `gpt-4o-transcribe-diarize` if Diarize is on).
  3. Concatenates all chunk text and offsets every chunk's segment timestamps by the chunk's start time, so the final transcript's `[mm:ss]` markers are correct end-to-end.
- **Reactive fallback.** If the duration probe under-estimates and the single-shot path *still* hits a 1400-s 400 from OpenAI, the pipeline catches it, prints a warning to the console, and re-runs the same blob through the chunked path automatically. No re-record needed.
- **Chunk-progress UI.** The transcribing screen now shows `Transcribing chunk 3 of 9…` plus a magenta-blue progress bar instead of a generic spinner, so a multi-minute wait doesn't look like a hang.
- **Updated post-transcription warning.** Replaces the old "switched to gpt-4o-transcribe-diarize" message (which was misleading — that model has the same cap) with: *"Recording was N min, past OpenAI's 23-min per-request limit. Lexees split the audio into 10-min chunks and transcribed them sequentially. The transcript is concatenated; segment timestamps are correct end-to-end."*

### Notes
- Memory usage during chunking: a 60-min recording resamples to ~58 MB of Float32 in memory (16 kHz mono), well within Electron's defaults. Recordings over 4–5 hours might pressure low-memory machines; if that becomes a real complaint, we can switch to streaming-decode + per-chunk encode rather than holding the whole resampled buffer in memory at once.
- Chunked diarization caveat: when `Diarize` is on AND audio is long, each 10-min chunk gets its own speaker labels (`speaker_0`, `speaker_1`, …) and **those labels are independent across chunks** — speaker_0 in chunk 2 is not necessarily speaker_0 in chunk 1. This is a known limitation of chunked diarization without cross-chunk speaker linking. The transcript text and timestamps are still correct; only the speaker IDs may shuffle.
- Each chunk costs an OpenAI API call. A 100-min meeting → 10 calls instead of 1. Cost difference is negligible (Whisper is per-second, not per-call), but if you're rate-limited the chunks are sent sequentially with no backoff — a hard rate-limit would just fail mid-batch and surface a 429 error you can retry.

---

## [0.5.2] — 2026-04-29

### Fixed — Bulletproof 1400-s long-audio handling + Windows app icon

Two production-blocker fixes:

- **OpenAI's 1400-second cap can no longer slip through.** The previous auto-promotion logic relied on the recording-timer (`elapsed`) to predict whether a clip would exceed `whisper-1` / `gpt-4o-transcribe` / `gpt-4o-mini-transcribe`'s 1400-second limit. That estimate could drift in three ways: pause/resume edge cases, MediaRecorder duration metadata not matching wall-clock time, and stale state on retry. 0.5.2 adds two new layers:
  - **(a) Better pre-emptive prediction.** Before kicking off transcription, we now probe the audio blob itself with `<audio>.duration` (with the WebM/Opus seek-to-end workaround for blobs whose duration metadata is `Infinity` until you walk to the end). The auto-promotion check uses `max(timer, blobDuration)` — defensive overestimate. The cutoff also moved from 1380 s to **1300 s** for a wider safety margin.
  - **(b) Reactive promotion on the actual API error.** If OpenAI returns a 400 matching `/1400 seconds|audio duration .* (longer|exceed)|maximum (audio )?duration/i`, the pipeline silently retries the same blob with `gpt-4o-transcribe-diarize` (chunking_strategy=auto) — no re-record, no user action. Bulletproof regardless of how off our duration estimate was.
- **Windows `.exe` and installer now use the Lexees logo.** Previously the build shipped without `build/icon.ico`, so electron-builder fell back to the default Electron Atom icon in the taskbar, the Start Menu, and Add/Remove Programs. 0.5.2 ships a generated `build/icon.ico` (multi-resolution: 16 / 32 / 48 / 64 / 96 / 128 / 256 px, 256×256 PNG-compressed inside) plus a 1024×1024 `build/icon.png` source — both rasterized from `public/logo.svg` with **alpha transparency** (no black fill behind the tiles), so the logo blends into Windows' light or dark surfaces equally well. Electron-builder picks them up automatically on the next `npm run electron:dist:win`.

### Notes
- Existing Windows installs upgrade to the new icon as soon as auto-update fetches 0.5.2 (or you re-run the installer manually). If the taskbar still shows the old icon after upgrading, log out and back in — Windows aggressively caches icons per-user.
- The reactive 400 retry adds at most one extra OpenAI round-trip for the rare case where pre-emptive prediction missed. No additional cost on short recordings (< 21 min) since they never trigger either path.

---

## [0.5.1] — 2026-04-28

### Changed — Brand refresh, minimalist splash, Greek-by-default

A focused polish pass — same features, less visual noise.

- **New brand mark.** A 4+2-tile equalizer shape — magenta cap on a column of three blue squares, finished off with a fading light-blue row at the bottom. Lives at `public/logo.svg` and is rendered inline as `<LogoIcon size>` so it picks up theme colors and skips a network round-trip. Set as the favicon. Replaces the orange mic-in-a-circle that previously dominated the splash.
- **Magenta + blue palette.** The accent color moves from orange `#e85d26` to magenta `#b83c95`, with `#4f8ed1` as a secondary accent. The primary CTA gradient now runs magenta→blue, mirroring the logo's column. Borders and surfaces shift toward neutral charcoal `#0a0a0c` / `#161618` for a slightly cooler base.
- **Minimalist idle screen.** Stripped out: the marketing description, the redundant "🎙️ Audio is always captured" hint, the stacked language/engine/detail/diarization status block, and the four-up feature grid at the bottom. What's left:
  - Brand logo (centered, 56 px)
  - One dim status line: language · transcription engine · AI engine — clickable, opens Settings
  - Single horizontal mic row: device dropdown + compact "+ System audio" toggle button (active state lights up in magenta)
  - Big primary CTA: **Start Recording**
  - Version footer (now fixed-bottom, faded)
- **Greek as the default language.** `lang` state initializes to `el-GR` instead of `en-US`. The dropdown in the header still lets users swap to English or `el-en` (dual recognizer) per session.
- **"Open in Explorer" now opens the data root, not `recordings/`.** Lands at `~/.lexees/` (or the configured `data_dir`) so all three subfolders — `recordings/`, `summaries/`, `speakers/` — are visible at a glance.

### Notes
- The logo picker for the Windows installer (`build/icon.ico`) now has updated instructions in `build/README.md` for converting `public/logo.svg` to the multi-resolution .ico electron-builder requires. See that file for the exact `rsvg-convert` + `imagemagick` commands.
- Existing meetings render unchanged — the palette swap only affects accent color and CTA gradients; the dark surfaces, text colors, and layout for history entries stay the same.
- Total bundle size impact: roughly +0.5 KB (the inline logo SVG plus the trimmed splash net out close to break-even with the 0.5.0 baseline).

---

## [0.5.0] — 2026-04-28

### Added — Version footer, configurable data folder, transcript timestamps, and chat-with-meeting

A grab bag of UX upgrades. None of them break existing meetings; old history entries gracefully degrade.

- **Version footer.** The app version (read from `package.json` at build time via Vite's `define` config, exposed as `__APP_VERSION__`) renders in a subtle monospace footer at the bottom of the idle screen — `Lexees.ai · v0.5.0`. New REST endpoint `/api/version` returns the same value as a fallback for any tool that wants it via HTTP.
- **"Open data folder" button** in the history sidebar. In Electron it calls `shell.openPath()` (via `window.lexees.openPath`) to reveal the folder in Finder/Explorer; in the browser/dev mode it copies the path to the clipboard with a "Path copied!" affordance. Always visible — a way to inspect the on-disk artefacts even with an empty history.
- **Configurable root data folder** via Settings → Data folder. New `data_dir` setting; empty falls back to the historical `~/.lexees`. The server's `RECORDINGS_DIR()`, `SUMMARIES_DIR()`, and `SPEAKERS_DIR()` are now functions that re-read settings on each call, so changes take effect mid-session without a restart. Native folder picker (Electron's `dialog.showOpenDialog`) is wired through the `pickFolder` IPC method on the preload bridge — clicking "Browse…" pops a real OS dialog. **Note:** existing files at the old location stay where they are; only new recordings/summaries/speakers go to the new path. The encrypted `settings.enc` always stays at `~/.lexees/settings.enc` since that's the bootstrap location read before settings are known.
- **Timestamps in the full transcript.** Every speaker block now carries a `[mm:ss]` badge from the segment's `start` field — works for both pyannote (local) and OpenAI's `diarized_json` paths. For non-diarized clips that still have segment timing, segments render as one timestamped line each. Falls back to plain prose when no segment data exists (legacy history entries).
- **Chat-with-meeting.** A new "Ask about this meeting" panel below the transcript on every meeting view (and on the just-finished view of a fresh recording). Type a question; Claude or GPT-4o-mini (whichever the user has configured as the AI engine) answers using the meeting summary + transcript as a system-prompt context. Conversation history is persisted on the history entry as `chat_history: [{role, content}]` so reopening a meeting brings the chat back. ⌘/Ctrl+Enter sends; a per-meeting **Clear** button wipes the conversation. Tone is "concise unless asked for detail"; matches the language of the user's question (Greek if Greek).
  - New REST endpoint `POST /api/chat` accepts `{engine, system, messages[], max_tokens}` and returns `{text}`. Differs from `/api/ai` by accepting multi-turn `messages` (instead of a single `prompt`), supporting a top-level `system` (mapped to OpenAI's system role or Claude's `system` field), and **not** requesting a JSON `response_format` — chat answers come back as free text. Mounted in both `server.js` and the Vite dev middleware.
  - Server settings allowlist extended to include `data_dir`. New `getDataDir(s)` helper exported from `settings.js`.

### Notes
- The chat panel feeds the entire transcript + JSON summary as a system prompt every turn. For an hour-long meeting that's ~10 KB of context per request — well within both providers' limits, and barely impacts latency. If you have a *very* long meeting (3 h+) and chat starts to feel slow, summarizing the transcript before piping it in is a future optimisation we can reach for.
- Switching `data_dir` does **not** migrate existing files. If you want to move past recordings to a new folder, copy `~/.lexees/recordings`, `~/.lexees/summaries`, and `~/.lexees/speakers` manually to the new location — Lexees will pick them up on next launch.
- The version footer reads `__APP_VERSION__` at build time. If you build the app yourself, the version reflects whatever's in `package.json` at the moment `vite build` runs. The auto-updater feed (electron-updater) uses the same version.

---

## [0.4.0] — 2026-04-28

### Added — Standalone Windows desktop build (Electron)

Lexees.ai is now packageable as a standalone Windows `.exe` installer, no Node, npm, or Python required on the end-user's machine. The build re-uses the existing React + Express stack — no rewrites, no parallel codebase. Architecture:

- **Renderer process** loads the same Vite-built React app the web build produces. Identical code; identical behavior.
- **Main process** (`electron/main.mjs`) starts the existing Express server on `127.0.0.1:<random-port>` and points a `BrowserWindow` at it. All `/api/*` routes (`/api/whisper`, `/api/ai`, `/api/recordings`, `/api/summaries`, `/api/speakers`, `/api/settings`) work unchanged.
- **Preload** (`electron/preload.cjs`) exposes a tiny `window.lexees` bridge — `getVersion`, `openExternal`, `isElectron` flag — for the few things HTTP can't do. Everything else flows over fetch.

What's in the build:

- **`server.js` is now embeddable** via the new exported `startServer({ port, host, embedded })`. When `embedded: true`, it skips the dist/ auto-build, the `whisper_server.py` auto-spawn, the `openBrowser` call, and binds to `127.0.0.1` only. Returns `{ server, port, host, shutdown }` so the main process knows which port to load.
- **OpenAI-only build.** The Windows installer ships *without* Python + WhisperX + pyannote — all transcription routes through the OpenAI API. This keeps the .exe under ~150 MB instead of the ~2 GB local Whisper would require. Local Whisper can return as an optional add-on installer later.
- **NSIS installer** with Start Menu + desktop shortcuts, an Add/Remove Programs entry, and a clean uninstaller. Per-user install (no UAC prompt). User data at `%USERPROFILE%\.lexees\` is preserved across install/uninstall (`deleteAppDataOnUninstall: false`).
- **Auto-update via electron-updater.** On launch (5 s after window load) the app checks GitHub Releases for a newer version, downloads in the background, and installs on next quit. Feed config in `package.json` → `build.publish`.
- **Single-instance lock.** Double-clicking the installer or shortcut focuses the existing window instead of spinning up a second Express server fighting over `~/.lexees/`.
- **Permission auto-grant** for `media`, `mediaKeySystem`, `display-capture`, and `fullscreen` so mic + system-audio recording work without per-launch prompts. Other scopes (geolocation, notifications) are denied.
- **External-link safety.** `webContents.setWindowOpenHandler` + `will-navigate` route any non-app URL through the user's default browser, never the app window.

New scripts:

- `npm run electron:dev` — Vite + Electron together with HMR (concurrently + wait-on)
- `npm run electron:dist:win` — Build Windows NSIS installer to `release/Lexees-Setup-<version>.exe`
- `npm run electron:dist:win-portable` — Single portable .exe alongside the installer
- `npm run electron:dist:mac` / `:linux` — DMG and AppImage targets for completeness

Documentation: see `WINDOWS_BUILD.md` for prerequisites, dev mode, signing notes, the GitHub Actions workflow, and a SmartScreen FAQ.

### Notes
- The build is **unsigned**. Windows SmartScreen will warn on first install ("Windows protected your PC" → "More info" → "Run anyway"). Add a code-signing certificate later via the `CSC_LINK` + `CSC_KEY_PASSWORD` env vars to remove the warning.
- The npm install will pull ~250 MB of new devDependencies (Electron, electron-builder, Wine pieces if cross-building). The end-user installer is unaffected.
- Drop a 256×256 multi-resolution `build/icon.ico` before building — see `build/README.md` for instructions. Builds without it succeed but ship the default Electron icon.

---

## [0.3.8] — 2026-04-23

### Added — Auto-saved markdown summaries + Stop & Delete

Two long-standing UX gaps closed in one release. Every meeting now leaves a `.md` artefact on disk you can open with any text editor, and there's a clean way to throw away a recording you don't want to transcribe — both during recording and (transitively, via history delete) afterwards.

- **Auto-saved markdown summaries.** As soon as `saveToHistory` runs (i.e. the moment the AI finishes processing a meeting), the same markdown the Export button produces is fire-and-forget POSTed to `/api/summaries/<filename>` and written to `~/.lexees/summaries/<yyyy-mm-dd>-<slug>.md` (0600 perms, ≤2 MB). The slug is derived from the meeting title — lowercase, ASCII-only, alnum-or-dash, capped at 50 chars — so non-ASCII titles (Greek "Σύσκεψη") still produce a valid filename. The history entry carries the filename in a new `summary_filename` field so cleanup can find it later.
- **Stop & Delete button** in the recording controls (`Pause` ▸ `Stop & Transcribe` ▸ `Stop & Delete`). Red text on a ghost button so it's not the path of least resistance. Clicking opens a confirmation modal with the user's exact wording: *"This is Lexees.ai. Are you sure you want to cancel the recording and delete any generated files? This action cannot be undone — so make sure this is really what you want ;)"*. Confirm tears down the `MediaRecorder` (replacing `onstop` first so the transcribe pipeline doesn't run on the discarded buffer), stops every audio track, closes the audio graph, deletes any already-uploaded recording, and resets all session state to idle. Dismiss = recording continues seamlessly.
- **History delete now also unlinks the summary file.** `deleteFromHistory` already cleans up the `.webm` recording; with 0.3.8 it also fires `DELETE /api/summaries/<filename>` so removing a meeting from the sidebar leaves no stray files behind.
- **New REST endpoints**: `GET /api/summaries` (list), `GET /api/summaries/:name` (text/markdown stream with charset=utf-8), `POST /api/summaries/:name` (raw body, ≤2 MB), `DELETE /api/summaries/:name`. Filename regex is `/^[A-Za-z0-9_\-]{1,80}\.md$/` — strict enough to prevent path traversal or hidden-file shenanigans. Mounted in both `server.js` and the Vite dev middleware so dev parity is preserved.

### Notes
- `~/.lexees/summaries/` grows alongside `~/.lexees/recordings/`. Both are pruned only when you delete a meeting from the history list. If you bulk-delete a folder of meetings, both file types get cleaned up.
- The auto-save is best-effort. A server error is logged to the browser console but never blocks the meeting from being saved to localStorage history. You can always re-export from the meeting view if the auto-save dropped on the floor.

---

## [0.3.7] — 2026-04-23

### Fixed — Clean error messages for upstream 5xx (Cloudflare HTML no longer leaks to the UI)

Right after 0.3.6 shipped, an OpenAI Whisper call bounced back with a Cloudflare 502 Bad Gateway page, and the entire HTML response (`<html><head><title>…`) got rendered verbatim in the error banner. Ugly and unhelpful.

- **`transcribeWithWhisper` now parses the upstream body.** JSON responses are unwrapped to `error.message`; HTML responses are reduced to the `<title>` (e.g. "502 Bad Gateway"); everything else falls back to the status text alone. No more raw markup in the UI.
- **Transient-error hint.** On `429 / 502 / 503 / 504`, the error message now ends with "This is usually a temporary upstream issue — click 'Retry transcription' below to try again without re-recording." — which is safe to say because 0.3.6 already saves the recording to disk before the transcription attempt. One click and the same audio is re-sent.

### Notes
- This is purely a client-side UX fix. The server proxy still pipes upstream responses through unchanged. Adding server-side retry with backoff would require buffering the whole audio body (killing the streaming design for long recordings), and is unnecessary now that the client's retry button hits the already-persisted file.

---

## [0.3.6] — 2026-04-23

### Added — Long-audio auto-fallback, on-disk recordings, replay & retry

A user hit `Whisper 400: audio duration 2249.94 seconds is longer than 1400 seconds which is the maximum for this model` on a ~37-minute recording — and, worse, the audio was gone: it lived only in a `Blob` in memory that was discarded when the transcription threw. This release makes that failure mode impossible.

- **Recordings are saved to disk before transcription is attempted.** As soon as `MediaRecorder` stops, the final `Blob` is uploaded to `POST /api/recordings/:id` (raw body, Content-Type carries the MIME) and written to `~/.lexees/recordings/<id>.<ext>` (0600 perms, up to 500 MB, MIME must be one of WebM / OGG / M4A / WAV / MP3). Only then does the transcription pipeline run. If anything downstream explodes, the audio is still safe on disk.
- **Auto-switch to `gpt-4o-transcribe-diarize` for long OpenAI audio.** `whisper-1`, `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` all cap at 1400 s (~23 min). When the recording exceeds a safe 1380 s cutoff *and* the user's chosen transcription engine is OpenAI *and* diarization is off, `runTranscriptionPipeline` silently promotes the request to the diarize model, which handles multi-hour audio via `chunking_strategy=auto`. The user gets a clear yellow warning afterwards explaining the swap ("Recording was 37 min, over the 23-min limit of `whisper-1`. Lexees automatically switched to `gpt-4o-transcribe-diarize` — speaker labels are included as a bonus."). No silent behaviour changes.
- **One-click retry after a transcription error.** The idle screen now shows, right under a transcription error, the saved recording in an `<audio controls>` element plus a "Retry transcription" button that re-fetches the blob via `GET /api/recordings/:id` and re-runs the pipeline — without forcing a re-record. If the save-to-disk step itself failed, a softer yellow banner explains there's no safety net for *that* take.
- **Replay any past meeting from the meeting view.** History entries recorded on 0.3.6+ gain `recording_id` and `recording_ext` fields. When a meeting is opened from history, an audio player appears below the title bar, streaming the file from `~/.lexees/recordings/` with the correct Content-Type so seeking works. Older entries without those fields simply hide the player.
- **Cleanup on delete.** Removing a meeting from history also deletes its recording file (best-effort; server errors are swallowed so a failed unlink never blocks the history update).
- **New REST endpoints** for recording storage: `GET /api/recordings` (list), `GET /api/recordings/:id` (streams the binary with Content-Length + a long Cache-Control so the audio tag can seek), `POST /api/recordings/:id` (raw body up to 500 MB), `DELETE /api/recordings/:id`. Mounted in both the production Express server and the Vite dev-mode middleware so `npm run dev` and `npm run start` behave identically. IDs are restricted to `[A-Za-z0-9_-]{1,64}` so a client can't write outside the directory.

### Notes
- `~/.lexees/recordings/` can grow unbounded — it's bounded only by "meetings still in your history". The 500 MB per-recording cap roughly corresponds to ~8 h of WebM/Opus at 48 kbps, so even very long meetings fit. If you need to reclaim disk, delete old meetings from the history list.
- The auto-promotion only fires when engine=OpenAI and diarize=off; if diarization is already on, the diarize model is already selected, so no swap is needed. Local Whisper is unaffected.

---

## [0.3.5] — 2026-04-22

### Added — Native OpenAI diarization (`gpt-4o-transcribe-diarize`) and a model picker

Until now, enabling Speaker Diarization with the **OpenAI Whisper** transcription engine was a no-op — the Settings modal surfaced a stale warning telling the user to switch to Local (CPU). That warning was out of date: OpenAI shipped `gpt-4o-transcribe-diarize` in October 2025, which returns speaker-labelled transcripts directly. This release wires it up properly and also exposes the full OpenAI transcription model catalog so users can pick the right speed/cost tradeoff.

- **New "OpenAI Model" dropdown in Settings** (shown only when the Transcription Engine is OpenAI). Choose between `whisper-1` (legacy, multilingual), `gpt-4o-transcribe` (highest quality), and `gpt-4o-mini-transcribe` (cheap & fast). Persisted as `openai_transcribe_model` in the encrypted settings store. Greyed out when Diarization is on — because we then force `gpt-4o-transcribe-diarize` regardless.
- **`transcribeWithWhisper` picks the right OpenAI model and payload shape** based on `engine` + `diarize`. When both are on: sends `model=gpt-4o-transcribe-diarize`, `response_format=diarized_json`, `chunking_strategy=auto` (required for audio >30 s). Otherwise sends the user-selected model with the usual `response_format=json`.
- **Response normalisation.** OpenAI returns speakers as `speaker_0`/`speaker_1`; a new `normalizeSpeakerLabel` helper converts that to the `SPEAKER_00` format the rest of the app already speaks, so `colorForSpeaker`, the transcript UI, and the AI prompt all work without any branching. Custom names from `known_speaker_names` (see below) are preserved verbatim.
- **Known Speakers enrollment UI.** When Transcription Engine = OpenAI and Diarization is on, Settings shows a new **Known Speakers** panel: pick a name (1–32 chars), upload a short (≤10 s) WAV/MP3/M4A/WebM clip of that person, and it gets persisted locally at `~/.lexees/speakers/<name>.<ext>` (0600 perms). On the next diarized transcribe, those samples are loaded as data URLs and attached as `known_speaker_names[]` + `known_speaker_references[]` — OpenAI then labels matching turns with the given name instead of `speaker_0`.
- **New REST endpoints** for enrollment: `GET /api/speakers`, `GET /api/speakers/:name`, `POST /api/speakers/:name` (raw body, Content-Type carries MIME), `DELETE /api/speakers/:name`. Mounted in both the production Express server and the Vite dev-mode middleware so local dev behaves the same as a production run.
- **Stale warning removed.** The "OpenAI Whisper doesn't return speaker labels" banner has been replaced by an informational teal banner explaining that `gpt-4o-transcribe-diarize` will be used automatically. The runtime warning in the Summary view that used to tell users to switch engines has been updated to a much rarer case: "OpenAI's diarize model returned a transcript but no speaker labels. This can happen on very short clips — try a longer recording."

### Notes
- Known-speaker uploads are rejected server-side if the MIME isn't one of WAV / MP3 / M4A / WebM / OGG, or the body exceeds 5 MB (enough headroom for ~10 s of uncompressed WAV).
- The local (pyannote) path is completely untouched — GPU offload, HF token, CPU fallback, and device reporting all continue to work exactly as they did in 0.3.4.

---

## [0.3.4] — 2026-04-22

### Changed — GPU diarization falls back to CPU, and the UI tells you which ran

Follow-up to 0.3.3. The previous release made GPU diarization fail loudly when no CUDA/MPS device was available. That was the wrong call — a working CPU run with speaker labels is far more useful than an error with no labels. Behaviour now:

- **`whisper_server.py` falls back to CPU silently** when GPU was requested but no CUDA/MPS device is available, or if `pipeline.to(<device>)` itself fails. `load_diarizer` now returns `(pipeline, device_name, fallback_reason)` instead of raising.
- **The response payload reports the device that actually ran** via two new fields: `diarization_device` (`"cpu" | "cuda" | "mps"`) and `diarization_device_requested` (`"gpu" | "cpu"`). When a fallback happened, `diarization_fallback_reason` carries a short human-readable explanation.
- **The meta line under the meeting title now reflects the device that actually ran**, not just the setting. Reads as "Diarization on GPU · CUDA", "GPU · MPS", or "CPU" based on the server's report, and is persisted on each history entry so old meetings keep their correct label even if you toggle the setting later.
- **Soft yellow warning on fallback.** If GPU was requested but we ran on CPU, the Summary view now shows a yellow banner with the reason (e.g. "No CUDA/MPS device available — likely a CPU-only PyTorch build"). Previously this surfaced as a hard error and the transcript lost its speaker labels; now both come through and you just get informed.
- **Settings hint updated** to match the new behaviour ("If no GPU is found at record-time we fall back to CPU automatically — the meta line under the title shows which device was actually used").

### Notes
- History entries gain a new `diarization: {device, requested, fallbackReason}` field. Older entries without it continue to render (the meta line gracefully falls back to the current setting).

---

## [0.3.3] — 2026-04-22

### Added — GPU offload for speaker diarization

Long meetings with diarization enabled were spending most of their wall-clock time in the pyannote pipeline on CPU. pyannote 3.1 supports GPU execution out of the box, so this release exposes that as a first-class Settings toggle.

- **"Offload to GPU (CUDA / MPS)" toggle** in the Settings modal, nested under the Speaker Diarization row and only enabled when the Local transcription engine is selected. Persisted as `diarize_gpu` in the encrypted settings store.
- **`whisper_server.py` now moves the pyannote pipeline to the right device** via `pipeline.to(torch.device("cuda"))` (falling back to `mps` on Apple Silicon when CUDA isn't available). The cached pipeline tracks its current device so back-to-back requests don't keep shuffling it between devices.
- **Fail-loud instead of silently-fall-back.** If GPU is requested but no CUDA/MPS device is available (most commonly because the user has a CPU-only PyTorch wheel installed), diarization raises a clear error — surfaced in the UI's yellow warning banner with the install hint `pip install torch --index-url https://download.pytorch.org/whl/cu121`. The transcript itself still comes back; only speaker labels are dropped for that take.
- **Client header `x-diarize-gpu`** is sent alongside `x-diarize` by `transcribeWithWhisper`. Both the production `server.js` proxy and the Vite dev-mode middleware forward it, and also inject it from persisted settings when the client didn't set it explicitly.
- The summary meta line now reads "Diarization on (GPU)" when GPU was used, so you can tell at a glance which run used which device.

### Notes
- faster-whisper already supports GPU via its own `WHISPER_DEVICE=cuda` env var (unchanged); this release is specifically about the pyannote diarizer, which was the bottleneck for diarized meetings. If you want both on GPU, start the server with `WHISPER_DEVICE=cuda` and toggle "Offload to GPU" in Settings.
- pyannote's `.to()` is cheap compared to the initial model load, but switching devices mid-session still isn't free — so the cache keeps the pipeline pinned to the last-requested device until the setting changes.

---

## [0.3.2] — 2026-04-21

### Fixed — Diarization now actually reaches the summary

When a user enabled diarization, entered a valid HF token, and recorded a multi-speaker meeting, the transcript pane grouped speakers correctly — but the AI summary was identical to the no-diarization case (same bullet points, no speaker attribution). Three root causes, all fixed:

- **The prompt never saw the speakers.** `buildSummaryPrompt` was called with only the flat transcript string, so the segments (and their `speaker` labels) never reached Claude/GPT. The function now takes a `segments` parameter; when diarization labels are present it formats the transcript as `SPEAKER_00: …` lines, adds a dedicated "speakers" roll-up requirement to the prompt, and switches to an extended JSON schema that allows a `speaker` field on each `decisions` / `next_steps` entry plus a top-level `speakers: [{speaker, contribution}]` array.
- **Diarization failures were silent.** If the HF token was wrong, the pyannote model terms hadn't been accepted, or pyannote wasn't installed in the Python sidecar, the transcription still succeeded and the server returned `diarization_error` in the JSON body — which the client silently ignored. We now surface a yellow warning banner on the results screen with the specific error, so the user knows why their speakers didn't show up. We also warn proactively when diarization is enabled without an HF token, or alongside the OpenAI transcription engine (which doesn't support it).
- **The summary UI ignored attribution even when present.** `renderSummaryBody` now renders a new **Speakers** section at the top when the AI returns per-speaker contributions, and adds a colored `SPEAKER_NN` badge next to each decision / next-step item the AI attributed to a speaker. Colors are shared with the transcript's speaker legend so it's obvious that "SPEAKER_01" in the decisions list is the same person as "SPEAKER_01" in the transcript.

### Notes
- Colors for speaker badges are assigned from a 7-color palette keyed on the number in `SPEAKER_NN`, so the same speaker gets the same color across the transcript, the Speakers roll-up, and any per-item decision / next-step badge.
- The migration shim (`migrateSummary`) for older saved meetings continues to work unchanged — history entries without `speakers` or per-item `speaker` fields simply render without the new attribution UI.

---

## [0.3.1] — 2026-04-21

### Added — Audio capture controls
- **Microphone picker on the idle screen** — lists every `audioinput` device from `navigator.mediaDevices.enumerateDevices()`. Selection is persisted in encrypted settings (`mic_device_id`) and passed as `{deviceId: {exact: …}}` to `getUserMedia`. If the saved device is missing at record-time (e.g. headset unplugged), we transparently fall back to the system default rather than erroring out.
- **"Show names" helper** next to the dropdown — browsers hide device `label` strings until the user has granted mic permission at least once. The button does a throwaway `getUserMedia` grant so the list can re-render with real names instead of "Microphone 1/2/3".
- **"Also capture the meeting's audio" toggle** — when enabled, `startRecording` also calls `getDisplayMedia({video: true, audio: true})` and the resulting audio track is mixed with the mic via a small Web Audio graph (`AudioContext` → two `MediaStreamAudioSourceNode`s → `MediaStreamAudioDestinationNode`) and fed to a single `MediaRecorder`. The display-stream's video track is stopped immediately. If the user cancels the share dialog or the picked source exposes no audio (macOS whole-screen, for example) we fall back to mic-only instead of aborting the take.
- Extra cleanup in `stopRecording`: the display stream's tracks and the `AudioContext` are explicitly released so the browser's "sharing this tab" indicator turns off.

### Notes
- The screen-share approach is the best-we-can-do in a browser. On Chrome+Windows, sharing "Entire Screen" captures all system audio; on other browsers/platforms, sharing a specific tab (with "Share tab audio" ticked) is the most reliable path. Full native system-audio loopback will require an Electron wrapper, which is planned but not in this release.

---

## [0.3.0] — 2026-04-20

### Major — Local Whisper, engine picker, diarization, richer AI sections

This release rebuilds the transcription and summarization pipelines end-to-end. The app is no longer tied to OpenAI for transcription or to Claude for summaries — both engines are user-selectable from a new Settings panel, and keys are stored encrypted on disk.

### Added
- **Engine-picker Settings modal** (gear icon in the header). Lets the user switch between:
  - Transcription engine: `Local (CPU)` — faster-whisper via a bundled Python sidecar — or `OpenAI Whisper`.
  - AI summarizer: `Anthropic Claude` or `OpenAI GPT`.
  - Summary detail: `Trimmed` (concise) or `Extensive` (long, deep write-up).
  - Speaker diarization toggle.
  - API-key management for OpenAI, Anthropic, and Hugging Face. Each key shows a `● stored` / `○ not set` pill; clearing uses the trash icon, revealing uses the eye icon.
- **Encrypted settings store** — `settings.js` persists engine selections and keys at `~/.lexees/settings.enc` using AES-256-GCM with a machine+user-bound scrypt-derived key. `.env` values (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `HUGGINGFACE_TOKEN`) remain a fallback when the encrypted store is empty.
- **Speaker diarization** — when enabled, the local Whisper server additionally runs `pyannote/speaker-diarization-3.1` on the same clip and merges labels into the transcript segments. The transcript pane groups consecutive same-speaker segments into color-coded speaker blocks with a legend above. DOCX and Markdown exports both preserve speaker labels.
- **New AI section schema** — `key_points`, `issues` (with `resolved` / `unresolved` status), `decisions`, `next_steps`. The old `action_items` / `follow_ups` lists are merged into `next_steps` on read via a migration shim, so existing history entries keep rendering.
- **Issue status badges** — each item in the Issues section renders an ✅ Resolved or 🔴 Unresolved pill (with Greek translations `Επιλύθηκε` / `Εκκρεμεί`).
- **Unified `/api/ai` route** — accepts `{engine, prompt, max_tokens, temperature?}` and normalises the provider response to `{text, raw}` so the client never branches on provider. The legacy `/api/claude` route is retained for backward compatibility.
- **Gear icon + modal wiring** in the header, between the history icon and the app logo.

### Changed
- **Languages pruned** — the language picker now lists only `English (en-US)`, `Ελληνικά (el-GR)`, and `Greek + English (el-en)`. Spanish, German, French, Italian, and Portuguese have been removed.
- **Whisper is now the universal transcription path.** The browser `SpeechRecognition` integration has been removed: every language mode now captures audio via `MediaRecorder` and transcribes through `/api/whisper`, which the server dispatches to either the local Python server or OpenAI based on the `X-Engine` header (derived from settings).
- **`whisper_server.py` rewritten** for diarization — accepts `x-diarize` and `x-hf-token` headers, lazy-loads the pyannote pipeline (cached per token), merges speakers into transcript segments via max-time-overlap, and degrades gracefully if diarization fails (returns transcript with `diarization_error` noted).
- **`vite.config.js` rewritten** as a custom `lexeesApi` middleware plugin that mounts `/api/settings`, `/api/whisper`, `/api/ai`, and `/api/claude` with the same handlers as the Express `server.js`. Dev and production now behave identically.
- **Prompt rewritten** — `buildSummaryPrompt()` produces a stricter JSON schema with `trimmed` vs `extensive` branches. `extensive` demands 3–5-sentence summary, 6–10 key points, 3–6 issues with status, 3–6 decisions, 3–6 next steps; `trimmed` caps counts and sentence lengths.
- **History schema migrated on read** via `migrateSummary()` — old entries missing `issues`/`next_steps` are remapped from their legacy fields without rewriting localStorage.
- **Package version** bumped to `0.3.0`.

### Removed
- `el-en` no longer runs a dual `SpeechRecognition` juggle. All modes share the same audio → Whisper → AI pipeline.
- `SpeechRecognition` live-text streaming during recording (replaced by an "Audio is being captured for Whisper…" message while recording).

### Notes
- First use of the local transcription engine downloads the `medium` Whisper model (~1.5 GB). Model size is configurable via the `WHISPER_MODEL` env var.
- First use of diarization downloads `pyannote/speaker-diarization-3.1` (~400 MB). You must accept the model terms at `huggingface.co/pyannote/speaker-diarization-3.1` and provide an HF token with `read` scope.
- Secrets are never returned by `/api/settings`; the API only exposes `has_openai_key` / `has_anthropic_key` / `has_hf_token` booleans.

---

## [0.2.3] — 2026-03-29

### Changed — Greek + English mode now uses Whisper (offline transcription)

The `el-en` language mode has been completely rearchitected. Chrome does not support two concurrent `SpeechRecognition` instances in the same tab, making any real-time dual-recognizer approach unreliable. The new approach:

- **Recording phase**: audio is captured via `MediaRecorder` (no `SpeechRecognition`). The recording view shows a "Recording audio for Whisper transcription…" message instead of a live text stream.
- **After stopping**: the audio blob is sent to OpenAI Whisper-1 via a new `/api/whisper` proxy route. Whisper handles mixed Greek/English natively and far more accurately than any browser speech recogniser juggling would.
- **After transcription**: the returned text is passed to Claude for summarisation as before.
- A new `"transcribing"` UI phase (blue spinner) is shown while Whisper processes the audio, distinct from the `"processing"` Claude phase.
- The audio save toggle is hidden for `el-en` mode (audio is always captured, since it is required for Whisper). The optional save toggle remains for single-language modes.
- The Stop button label changes to "Stop & Transcribe" when in `el-en` mode.
- All other language modes are completely unchanged and still use live Web Speech API transcription.

### Added
- `OPENAI_API_KEY` env var (`.env`, `vite.config.js`). Required only for `el-en` mode; a missing or placeholder key shows a warning on startup and a clear error at transcription time.
- `/api/whisper` dev proxy in `vite.config.js` (→ `https://api.openai.com/v1/audio/transcriptions`).
- `/api/whisper` production route in `server.js` — pipes raw `multipart/form-data` to OpenAI via Node's built-in `https` module (no new dependencies).
- `transcribeWithWhisper(blob)` helper function in `App.jsx`.

---

## [0.2.2] — 2026-03-29

### Added
- **Inline editable title** — clicking the recording title in the "done" or history-viewing view activates an inline text input. Saving renames the entry in localStorage so the new name is reflected everywhere, including the history sidebar.
- **Folder system** — a `FolderPicker` dropdown appears below the title after summarization and when browsing history. Folders are persisted in `localStorage` (`lexees-folders` key). The history sidebar gains a row of filter chips (All + each folder name) to browse meetings by project. Each meeting entry in the sidebar shows a folder badge when assigned.
- **Greek + English dual-recognizer mode** — new `el-en` language option runs two `SpeechRecognition` instances simultaneously: el-GR as the primary (always commits) and en-US as the secondary (appends only when the primary has been silent for >1.5 s). This handles mixed-language meetings where Greek sentences contain English technical terms.
- **Optional audio recording** — a checkbox on the idle screen enables audio capture via `MediaRecorder` alongside speech recognition. Audio chunks are collected in memory and, after stopping, assembled into a `.webm` blob. A "Download audio (.webm)" button appears in the done view if audio was captured.

### Changed
- `LANGS` array extended with `{ code: "el-en", label: "Greek + English", flag: "🇬🇷🇬🇧" }`.
- `startRecording` refactored: single-recognizer path uses a shared `buildRecognizer` helper; `el-en` path builds and coordinates two recognizers with a staggered 400 ms startup to avoid initial mic contention.
- `pauseRecording` / `resumeRecording` now manage both recognizers and the `MediaRecorder` (pause/resume) when audio capture is active.
- `stopRecording` coordinates both recognizers via `stopAllRecognizers` and fires `MediaRecorder.stop()`, which triggers `onstop` to assemble the audio blob.
- `saveToHistory` now returns/stores the entry `id` in `currentEntryId` state so the folder picker and rename function can target the correct history entry.
- `MeetingEntry` sidebar item shows a small folder badge line when `meeting.folder` is set.
- `HistorySidebar` added folder-filter chip row (only shown when at least one meeting has a folder).
- Claude prompt updated: `el-en` mode sends a bilingual instruction so Claude responds entirely in Greek even when the transcript contains English words.
- `package.json` version bumped to `0.2.2`.

---

## [0.2.1] — 2026-03-29

### Added
- **Transcript reference links** — each Key Point, Action Item, Decision, and Follow-up item now shows a small link icon. Clicking it opens the transcript, scrolls to, and briefly highlights the exact phrase from the transcript that supports that item. Phrases are color-coded by section (blue = key points, orange = action items, green = decisions, yellow = follow-ups).
- **Meeting History sidebar** — all completed summaries are now auto-saved to browser `localStorage` (up to 100 entries). A clock icon in the header opens a collapsible drawer listing past meetings by title, date, duration, and language. Clicking any entry loads the full summary and highlighted transcript. Meetings can be deleted individually via a hover-reveal trash icon.
- **Viewing mode** — browsing a historical meeting shows the same full summary UI with working transcript links and export, without disrupting the current session. A "Back" button returns to the active recording session.
- **"Saved to history" confirmation** — a subtle green indicator appears below the title after each successful summarization.

### Changed
- Claude prompt updated: each summary item is now a `{text, quote}` object instead of a plain string, enabling transcript linking. `max_tokens` increased from 1500 → 2000 to accommodate the richer response format.
- `TranscriptCollapsible` replaced by `TranscriptWithHighlights`, which renders matched quote spans inline with colored underlines and a smooth highlight-flash animation on scroll-to.
- `ListItem` component updated to accept an optional `onGoTo` callback that renders the link icon.
- Export functions (`exportMarkdown`, `exportDocx`) and `copySection` updated to handle both the new `{text, quote}` item format and the legacy plain-string format for backward compatibility.
- Idle screen feature callouts updated to reflect new functionality (Transcript Links, Meeting History).
- App name renamed from **Claude Record** to **Lexees.ai** across all files.

### Fixed
- Vite dev-server proxy now correctly injects the `x-api-key` and `anthropic-version` headers via the `headers` option on the proxy config (passed directly to `http-proxy`), replacing the less reliable `proxyReq.setHeader` approach.
- Added `proxyReq.removeHeader('origin')` and `proxyReq.removeHeader('referer')` to the proxy pipeline, preventing Anthropic's API from treating the proxied request as a direct browser CORS call and returning a 401.

---

## [0.2.0] — 2026-03-22

### Added
- **Live transcription** via the browser's Web Speech API (Chrome and Edge only). Audio is processed locally; only the text transcript is sent to Claude.
- **AI-powered summarization** using Claude Sonnet. Produces a structured summary with five sections: Summary, Key Points, Action Items, Decisions, and Follow-ups.
- **Multi-language support** — English, Greek (Ελληνικά), German, French, and Spanish. When Greek is selected, the entire summary, all section labels, and exports are returned in Greek.
- **Export to Markdown (.md)** — plain-text export suitable for note-taking tools and version control.
- **Export to Word (.doc)** — styled HTML-based export with UTF-8 BOM for correct Greek character rendering in Microsoft Word and LibreOffice.
- **Copy** buttons per section and a global "Copy All" button.
- **Pause / Resume** recording support.
- **Live waveform** animation during recording.
- **Vite dev proxy** — in development mode, Vite intercepts `/api/claude` and forwards to `https://api.anthropic.com/v1/messages`, injecting the API key server-side so it never reaches the browser.
- **Express production server** (`server.js`) — mirrors the proxy behaviour for `npm run build && npm run serve` deployments.
- Microphone permission handling with clear error messages for denied, network, and service-unavailable states.
- Auto-restart of the speech recogniser on silence (`no-speech` event) to keep recording uninterrupted.
