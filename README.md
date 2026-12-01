# Lexees.ai

A meeting recorder, transcriber and summariser for Windows (Electron), also runnable as a plain web app. Record or import audio, get a transcript with optional speaker labels, then a structured summary with key points, issues, decisions and action items. Greek, English and mixed Greek + English are supported.

## Engines

| Step | Options |
|------|---------|
| Transcription | **Local** (faster-whisper on this machine, GPU when available), **OpenAI** (whisper-1 / gpt-4o-transcribe / diarized), **AssemblyAI** (Universal-2, speaker labels) |
| Summary / chat | **Local LLM** (llama.cpp, Qwen2.5 GGUF), **Anthropic Claude**, **OpenAI GPT**, or **Off** (transcript only) |
| Speaker diarization | pyannote 3.1 (local), OpenAI diarize model, AssemblyAI speaker labels |

API keys are stored encrypted in `~/.lexees/settings.enc` (Settings → API keys). `.env` values `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `ASSEMBLYAI_API_KEY` and `HUGGINGFACE_TOKEN` are used as fallbacks. Keys never reach the browser; all provider calls go through the local Express server.

## While you record

- **Live transcript** with a who-is-talking column; click a name to teach Lexees that voice (local engine; voice model downloads once).
- **Screenshots** (button, or Ctrl+Alt+S from any app) are placed in the transcript, the Screenshots tab, the exports and the summary.
- **Stop** returns to the Record screen at once; the recording is processed in the background, so you can start the next one.
- The **tray icon** keeps a recording alive when you close the window; *Quit Lexees.ai (end all processes)* stops everything.

## Run it

```bash
npm install
npm run dev            # API on :3000 + Vite on :5173
npm run electron:dev   # same, inside Electron
npm test               # unit tests
```

The local engine is a Python sidecar (`whisper_server.py`). Build the Windows bundle (Python, faster-whisper, pyannote, llama.cpp, models) with `npm run build:whisper`; see [WINDOWS_BUILD.md](WINDOWS_BUILD.md). Installers: `npm run dist:win:full`.

## Local engine tuning

Environment variables read by `whisper_server.py`:

- `WHISPER_BATCH_SIZE` (default 16; `0` disables batched decoding)
- `WHISPER_CPU_THREADS` (default: physical cores)
- `WHISPER_AUTO_GPU_MODEL` (default `large-v3-turbo`; what the *Auto* model uses on a CUDA GPU)
- `WHISPER_DEVICE`, `WHISPER_COMPUTE`, `WHISPER_PORT`

For Greek, use a large model (Settings → Models → Whisper model) and a 7B/14B local LLM, or a cloud summariser; the bundled Small Whisper and 3B Qwen are weak in Greek.

## Layout

```
server.js            Express API: settings, history, recordings, provider proxies
settings.js          encrypted settings store and validation
assemblyai.js        AssemblyAI request/response shaping (pure, tested)
whisper_server.py    local transcription + diarization + LLM sidecar (FastAPI)
electron/            Electron main + preload
src/                 React UI (views, hooks, lib)
scripts/             Windows bundle builder
tests/               node --test suites
```
