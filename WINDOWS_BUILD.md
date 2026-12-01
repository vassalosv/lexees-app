# Building Lexees.ai for Windows

This document covers how to package Lexees.ai as a standalone Windows
application — an `.exe` installer that runs without Node, npm, or any other
external tooling on the end-user's machine.

## What gets built

Since 0.8.0 there are **five installer flavours**, controlled by flags on `scripts/build-whisper-bundle.py`:

| Build flavour | Command | Installer .exe | Local CPU | Local GPU | Diarization |
| --- | --- | --- | --- | --- | --- |
| OpenAI-only | `npm run electron:dist:win` (no bundle) | ~80 MB | ✗ | ✗ | ✗ |
| CPU only | `npm run build:whisper -- --no-gpu --no-diarization && npm run electron:dist:win` | ~1.2 GB | ✓ | ✗ | ✗ |
| CPU + diarization | `npm run build:whisper -- --no-gpu && npm run electron:dist:win` | ~1.9 GB | ✓ | ✗ | ✓ |
| GPU transcription only | `npm run build:whisper -- --no-diarization && npm run electron:dist:win` | ~2.2 GB | ✓ | ✓ | ✗ |
| **Full (default)** | **`npm run dist:win:full`** | **~2.8 GB** | **✓** | **✓** | **✓** |

The "Full" build is the default produced by `dist:win:full` and what the GitHub Actions release workflow ships. Every other flavour is for users with bandwidth/storage constraints. **All flavours include OpenAI transcription** — the bundle is purely additive.

Both flavours produce `release/Lexees-Setup-<version>.exe`. The full build is
identical to the OpenAI-only build PLUS a self-contained Whisper bundle
shipped as `extraResources` and auto-spawned by `electron/main.mjs` on
startup.

### What's in the Whisper bundle (0.8.0 default)

`scripts/build-whisper-bundle.py` produces a portable `whisper-bundle/`
directory that contains everything needed for local CPU **and** GPU
transcription, with speaker diarization:

```
whisper-bundle/
  python/                  — portable Python 3.11 embeddable
    python.exe
    python311.dll
    Lib/site-packages/     — faster-whisper, ctranslate2, torch (CUDA),
                             torchaudio, pyannote.audio, fastapi, uvicorn, …
  models/
    faster-whisper-small/  — pre-downloaded Whisper model (~488 MB)
  hf-cache/                — pre-populated HuggingFace cache containing the
                             pyannote/speaker-diarization-3.1 + segmentation
                             models, so pyannote loads them offline at runtime
  whisper_server.py        — the same script that's used in dev
  run.cmd                  — manual launcher for debugging the bundle
```

At install time, `electron-builder` copies the whole `whisper-bundle/` tree
into `<install-dir>\resources\whisper-bundle\`. At app launch the spawn
decision is data-driven:

- If the user's saved `transcription_engine` is `local`, `electron/main.mjs`
  immediately spawns `python.exe whisper_server.py` so the transcribe button
  responds instantly.
- Otherwise, the spawn is deferred. The Express proxy's `/api/whisper` route
  has an `ensureWhisperReady` callback wired in from `main.mjs`; the first
  time the user clicks Transcribe with the local engine, the proxy invokes
  that callback, the Python server cold-starts, and the proxy waits up to 90
  seconds for the port to open before piping audio.

Either way, the spawn passes these env vars to the Python process:

```
WHISPER_MODEL_PATH = <bundle>/models/faster-whisper-small
WHISPER_HOST       = 127.0.0.1
WHISPER_PORT       = 8000
HF_HOME            = <bundle>/hf-cache              (for pyannote)
HUGGINGFACE_HUB_CACHE = <bundle>/hf-cache/hub
LEXEES_DIARIZATION_BUNDLED = 1
LEXEES_GPU_BUNDLED         = 1
PYTHONIOENCODING   = utf-8
```

`WHISPER_DEVICE` is intentionally left unset so the server's
`auto_detect_device()` runs `torch.cuda.is_available()` once at startup and
picks CUDA if it works, CPU otherwise. Users can pin a specific device via
Settings → Transcription engine in a future build (the env var is already
plumbed; the UI is queued for 0.8.1).

### Pre-requisites for the diarization bundle

Pyannote's `speaker-diarization-3.1` is a **gated model** on HuggingFace.
Before running `npm run build:whisper`:

1. Visit https://huggingface.co/pyannote/speaker-diarization-3.1 (logged in).
2. Click "Agree" on the model terms page.
3. Visit https://huggingface.co/pyannote/segmentation-3.0 (also gated) and
   accept those terms too — the pipeline uses both models.
4. Create a personal access token at https://huggingface.co/settings/tokens
   with **read** scope.
5. Make the token visible to the build script. **The build script looks in three
   places, in order:** `HUGGINGFACE_TOKEN` env var → `HF_TOKEN` env var (the
   alias HuggingFace's own libraries use) → `.hf-token` file in the project
   root. First non-empty hit wins.

   **Pick whichever matches your shell:**

   #### PowerShell (current session only — most reliable)

   ```powershell
   $env:HUGGINGFACE_TOKEN = "hf_yourTokenHere"
   npm run build:whisper
   ```

   PowerShell's `$env:X = "value"` is the correct syntax. Do **not** use
   `set HUGGINGFACE_TOKEN=...` in PowerShell — that's cmd.exe syntax and
   does nothing in PowerShell (the build script will still fail with
   "no token found").

   #### cmd.exe (current session only)

   ```cmd
   set HUGGINGFACE_TOKEN=hf_yourTokenHere
   npm run build:whisper
   ```

   #### cmd.exe (persistent — but reopen your terminal afterward)

   ```cmd
   setx HUGGINGFACE_TOKEN hf_yourTokenHere
   ```

   `setx` writes the value to the registry but **does not** update the
   current shell's environment. Close the terminal and open a new one,
   then run the build.

   #### Shell-independent — drop the token into a `.hf-token` file

   This is the most reliable option if you build often: the script reads the
   file directly so there's no env-var propagation to worry about. The file
   is git-ignored.

   ```powershell
   # PowerShell — note the -Encoding ascii to avoid a UTF-8 BOM
   "hf_yourTokenHere" | Out-File -Encoding ascii .hf-token
   ```

   ```cmd
   :: cmd.exe
   echo hf_yourTokenHere> .hf-token
   ```

   Then `npm run build:whisper` will find it automatically.

If none of the three sources contain a token, the build script aborts at
step 7 with a diagnostic showing exactly which sources were checked. To
skip the diarization download entirely, use `npm run build:whisper:no-diar`
(or the appropriate variant from the table above).

### GPU support is bundled by default

The default `build:whisper` command installs PyTorch 2.4.1 with CUDA 12.1
wheels (~2.5 GB on disk). This means:

- `whisper_server.py` can use the GPU for CTranslate2 transcription via
  `torch.cuda.is_available()` detection at startup.
- `load_diarizer(use_gpu=True)` (triggered by the `x-diarize-gpu` request
  header, set when the user toggles "Diarize on GPU" in Settings) can move
  the pyannote pipeline to CUDA.
- Users without an NVIDIA GPU (no CUDA driver installed, or only Intel/AMD
  graphics) silently fall back to CPU for both — no error.

Pass `--no-gpu` to ship the CPU-only PyTorch wheels (~200 MB) instead. The
bundle then only supports CPU transcription regardless of what GPU the user
has. Useful if you're building for users you know don't have NVIDIA cards
and want the smaller installer.

## Architecture

The Electron build re-uses the existing React + Express stack:

- **Renderer process** (`dist/`): the Vite-built React app. Identical to the
  web build — no code changes needed for Electron.
- **Main process** (`electron/main.mjs`): starts the existing Express server
  on `127.0.0.1:<random-port>` and points a `BrowserWindow` at it. The same
  `/api/*` routes (`/api/whisper`, `/api/ai`, `/api/recordings`,
  `/api/summaries`, `/api/speakers`, `/api/settings`) all work unchanged.
- **Preload** (`electron/preload.cjs`): a minimal bridge exposing
  `window.lexees.{getVersion, openExternal, isElectron}`. The renderer talks
  to the API over HTTP, not IPC.

The Express server is refactored to be embeddable: `startServer({ port: 0,
host: '127.0.0.1', embedded: true })` skips the dist/ auto-build, the
`whisper_server.py` auto-spawn, and the `openBrowser()` call.

User data (settings, recordings, summaries, known-speaker samples) lives at:

```
%USERPROFILE%\.lexees\
  ├── settings.enc                  — AES-256-GCM encrypted API keys + prefs
  ├── recordings\<id>.<ext>         — saved audio blobs (per meeting)
  ├── summaries\<yyyy-mm-dd>-<slug>.md  — auto-saved markdown
  └── speakers\<name>.<ext>         — known-speaker enrollment samples
```

These persist across reinstalls — the NSIS uninstaller does **not** touch them
(`deleteAppDataOnUninstall: false`).

## Prerequisites

- **Node.js 20 LTS or newer** (for the build host — *not* the end user).
- **Windows host (preferred)** — building on Windows is fastest and most
  reliable. Cross-building from macOS/Linux works but requires Wine.
- Optional: a 256×256 multi-resolution `.ico` file at `build/icon.ico` (see
  `build/README.md`).
- For the **full build only** (`dist:win:full`): **Python 3.11 on PATH**.
  The build script needs Python to download and configure the portable
  embeddable distribution. The end user does NOT need Python — the bundle
  ships its own Python 3.11 inside `<install>\resources\whisper-bundle\`.

## First-time setup

```bash
# Install all deps (electron + electron-builder are devDependencies)
npm install
```

## Dev mode (live reload)

```bash
npm run electron:dev
```

This launches Vite on `localhost:5173` and an Electron window pointed at it,
so React HMR and `vite.config.js`'s `/api/*` middleware both work. DevTools
opens detached automatically.

## Building the Windows installer

### OpenAI-only build (small, ~150 MB)

```bash
npm run electron:dist:win
```

This produces an installer that works out of the box for OpenAI
transcription. "Local (CPU)" still shows in Settings but the user has to
start `whisper_server.py` manually if they want it. Use this build when you
don't want to ship the ~1 GB bundle (e.g. an internal/test build, or when
you know your audience will only use OpenAI).

Output lands in `release/`:

- `Lexees-Setup-<version>.exe`           — NSIS installer (recommended)
- `Lexees-Setup-<version>.exe.blockmap`  — for differential auto-updates
- `latest.yml`                            — auto-updater feed metadata

You can also build a portable .exe alongside it:

```bash
npm run electron:dist:win-portable
```

### Full build with bundled Whisper (~3 GB, two files)

```bash
set HUGGINGFACE_TOKEN=hf_yourTokenHere
npm run dist:win:full
```

This runs the bundle builder first (downloads Python 3.11 embeddable +
installs faster-whisper + PyTorch CUDA + pyannote.audio + downloads the
Whisper small model + the diarization models, ~30–60 min on a typical
connection), then runs electron-builder with the **`nsis-web`** target. End
users get local transcription + diarization + GPU offloading working out of
the box.

The full build produces **two files** in `release/` (not one):

- **`Lexees-Web-Setup-X.Y.Z.exe`** (~2 MB) — the small stub installer that
  users actually download and run.
- **`lexees-ai-X.Y.Z-x64.nsis.7z`** (~2.8 GB for the full build) — the
  actual app + Whisper bundle.

The stub installer first checks for the `.7z` in the same directory as
itself; if not found, it downloads it from the publish URL configured in
`build.publish` (the GitHub release for this version). That means:

- **Offline install:** download BOTH files from the GitHub release, put them
  in the same folder, double-click the .exe. No internet needed at install.
- **Web install:** download only the .exe; it downloads the .7z during
  install. Slower, requires internet, but the .exe is tiny so users on slow
  connections get something to click without waiting hours.

### Why the full build uses `nsis-web` and not regular `nsis`

`electron-builder 26.x` bundles **NSIS 3.0.4 (32-bit)**, whose `File:`
directive memory-maps the embedded compressed archive into a 32-bit
process's address space. That caps the embedded archive at ~2 GB. PyTorch
CUDA alone is 2.4 GB; the full bundle is ~3 GB. Trying to build with the
regular `nsis` target fails with:

```
File: failed creating mmap of "release\lexees-ai-X.Y.Z-x64.nsis.7z"
Error in macro x64_app_files on macroline 1
```

This is a hard NSIS-internal limit; no electron-builder config option works
around it. `nsis-web` sidesteps it by keeping the `.7z` as a sibling file
instead of embedding it in the installer binary, and that's what `dist:win:full`
uses since 0.8.3. The OpenAI-only build keeps the regular `nsis` target
because its installer is under 100 MB — well below the limit.

Two-step equivalent if you want to reuse the bundle across multiple installer
builds:

```bash
set HUGGINGFACE_TOKEN=hf_yourTokenHere
npm run build:whisper            :: builds whisper-bundle/ ONCE  (~30-60 min)
npm run electron:dist:win        :: regular nsis (would mmap-fail with full bundle)
                                 :: OR:
electron-builder --win nsis-web --x64    :: nsis-web (handles >2 GB)
```

The `whisper-bundle/` directory is cached on disk — re-running
`electron-builder` is fast because the bundle is already there.

### Resuming a partial bundle build

If the bundle build failed partway through (e.g. you forgot to set
`HUGGINGFACE_TOKEN` and step 7 aborted), use the dedicated keep-script so
the build resumes from the existing `whisper-bundle/` instead of nuking it
and starting over:

```cmd
set HUGGINGFACE_TOKEN=hf_yourTokenHere
npm run build:whisper:keep
```

The script's idempotency checks skip:
- The Python embeddable download (if `python/python.exe` exists).
- The pip bootstrap (if `pip` is importable).
- The Whisper small model download (if `models/faster-whisper-small/model.bin` exists).

Other steps re-run, but `pip install` is fast when packages are already
installed — it just checks versions.

### Pre-configured bundle-build scripts

To dodge the `npm warn Unknown cli config "--keep"` warning that npm 10
emits (and which npm 11 will turn into an error), each common flag
combination has its own npm script. Use the one that matches what you want:

| Script | Flags | When to use |
| --- | --- | --- |
| `npm run build:whisper` | (default) | First full build — GPU + diarization. |
| `npm run build:whisper:keep` | `--keep` | Resume a partial build. |
| `npm run build:whisper:keep:no-diar` | `--keep --no-diarization` | Resume, but skip diarization (no HF token). |
| `npm run build:whisper:cpu` | `--no-gpu` | CPU-only, with diarization. |
| `npm run build:whisper:no-diar` | `--no-diarization` | GPU, no diarization. |
| `npm run build:whisper:cpu-no-diar` | `--no-gpu --no-diarization` | Smallest bundle — CPU transcription only. |

If you need a flag combination that doesn't have a preset, call the .cmd
wrapper directly — flags pass straight through, no `--` forwarding needed:

```cmd
scripts\build-whisper-bundle.cmd --keep --no-gpu --no-diarization
```

Two-step equivalent if you want to reuse the bundle across multiple installer
builds:

```bash
npm run build:whisper         # builds whisper-bundle/ ONCE  (~10-20 min)
npm run electron:dist:win     # packages the installer       (~30 s, repeatable)
```

The `whisper-bundle/` directory is cached on disk — re-running
`electron:dist:win` is fast because the bundle is already there.

### What the build does when there's no bundle

`electron:dist:win` always runs `scripts/ensure-whisper-stub.js` first. If
`whisper-bundle/` is empty or missing the required files (`python.exe` and
`whisper_server.py`), the stub script drops a `NOT_BUILT.txt` placeholder
inside it so `electron-builder`'s `extraResources` directive doesn't fail.
The resulting installer is OpenAI-only, and Lexees's launch-time spawn logic
sees the missing `python.exe` and silently no-ops — exactly the same as the
pre-0.7.0 behaviour. Run `npm run build:whisper` first (or use
`dist:win:full`) to ship a real bundle.

### Cross-building from macOS / Linux

electron-builder will spin up Wine to build the Windows installer. The first
run downloads ~200 MB of Wine + Windows toolchain pieces.

```bash
# macOS — needs Homebrew + Wine
brew install --cask wine-stable

# Then the same command as on Windows:
npm run electron:dist:win
```

If you hit issues with Wine on Apple Silicon, fall back to a Windows host —
GitHub Actions's `windows-latest` runner builds Lexees.ai in ~3 minutes.

### Sample GitHub Actions workflow

A ready-to-use workflow lives at `.github/workflows/release.yml` (committed
in 0.7.0). It builds both the OpenAI-only and the full-with-Whisper-bundle
installers on `windows-latest` and uploads both to a GitHub Release when you
push a `v*` tag.

Outline of the steps:

```yaml
name: Release
on:
  push:
    tags: ['v*']
jobs:
  build:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - uses: actions/setup-python@v5
        with: { python-version: '3.11' }
      - run: npm ci
      # Build the Whisper bundle first (~15 min — most of it is the model download).
      - run: npm run build:whisper
      # Then build BOTH installer flavours so users can pick.
      - run: npm run electron:dist:win   # full (uses the bundle just built)
      - uses: softprops/action-gh-release@v2
        with:
          files: |
            release/Lexees-Setup-*.exe
            release/latest.yml
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

Push a tag like `v0.7.0` and the runner produces `Lexees-Setup-0.7.0.exe`
(the full ~1.3 GB build) and uploads it + the auto-update metadata.

### Adding things to a built bundle

The bundle's Python is just regular Python — anything pip-installable goes
in. To add packages to an installed bundle:

```cmd
cd "<install>\resources\whisper-bundle"
python\python.exe -m pip install <package-name>
```

Useful additions:
- **`pyannote.audio` (if you built with `--no-diarization`)** — adds speaker
  diarization. Also requires accepting the pyannote model terms on HF and
  setting your token in Lexees Settings, since the cached model isn't in
  the bundle if `--no-diarization` was used.
- **`torch==2.4.1+cu121` (if you built with `--no-gpu`)** — adds CUDA
  support. You'd typically do this with the PyTorch wheel index:
  `python\python.exe -m pip install --index-url https://download.pytorch.org/whl/cu121 torch torchaudio`.
- **A bigger Whisper model** — download with the embeddable's Python:
  ```cmd
  python\python.exe -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-medium', local_dir='models/faster-whisper-medium', local_dir_use_symlinks=False)"
  ```
  Then set `WHISPER_MODEL_PATH=<install>\resources\whisper-bundle\models\faster-whisper-medium` (the launcher's `run.cmd` is a good place to edit this for testing; the Electron spawn currently hard-codes the small model path).

## Auto-update

`electron-updater` is wired in `electron/main.mjs`. On every launch (≥5 s after
window load), it checks the configured feed and downloads any newer version in
the background. The update installs on next quit.

The default feed is GitHub Releases for the repo named in the
`build.publish` block of `package.json`:

```json
"publish": [{
  "provider": "github",
  "owner": "vassalosv",
  "repo": "lexees-app",
  "releaseType": "release"
}]
```

Update this `owner/repo` to your actual GitHub repo before shipping. For each
release:

1. Bump `version` in `package.json`.
2. Tag the release (`git tag v0.3.9 && git push --tags`).
3. The Action above (or `npm run electron:dist:win` locally) builds + uploads
   `Lexees-Setup-<version>.exe` and `latest.yml` to the GitHub Release.
4. Existing installs auto-update on their next launch.

To use a private feed (S3, custom server) instead of GitHub, see the
[electron-updater docs](https://www.electron.build/auto-update).

## SmartScreen warning (no code signing)

Because the .exe isn't code-signed, Windows SmartScreen will flag it on first
download with **"Windows protected your PC"** and the user must click
"More info" → "Run anyway". This is normal for unsigned installers and goes
away once enough downloads have built reputation, OR once you sign with a
Windows code-signing certificate (~$100–300/yr from DigiCert, Sectigo, etc.).

To add signing later, set these env vars before `electron:dist:win`:

```bash
CSC_LINK=path/to/cert.pfx
CSC_KEY_PASSWORD=...
```

electron-builder auto-detects them.

## Troubleshooting

### "Cannot find module 'electron-updater'" at runtime

`electron-updater` is in `dependencies` (not devDependencies) — it must be
inside the asar. If you accidentally moved it to devDependencies, the asar
won't include it. Double-check `package.json`.

### `app.isPackaged` is true but auto-updater silently fails

The first build won't have a feed to check against. Either ship a release
to GitHub first, or temporarily comment out the `setupAutoUpdater()` call
during initial development.

### Microphone or system-audio capture asks for permission every launch

Electron forwards Chromium's permission prompts. We auto-grant `media`,
`mediaKeySystem`, and `display-capture` in the `setPermissionRequestHandler`
in `main.mjs`. If you're seeing repeated prompts, check that Windows itself
has granted Lexees mic + screen-recording permissions in Settings →
Privacy & security.

### "dist/ not found" on first packaged launch

The packaged app embeds `dist/` from `vite build`. If you're running the
dev script (`npm run electron:dev`) without first running `npm run build`,
the embedded server has no static files to serve. The dev script avoids
this by pointing Electron at Vite's dev server instead — make sure you're
running `electron:dev`, not directly invoking `electron .`.

### Two Lexees windows when I click the installer twice

The single-instance lock in `main.mjs` prevents this. The second click
focuses the existing window instead of opening a new one. If you really
want multiple instances (you don't — they'd fight over `~/.lexees/`),
remove the `app.requestSingleInstanceLock()` block.

## File-size budget

Approximate sizes for a stripped 0.3.8 build:

| Component            | Size   |
| -------------------- | ------ |
| Electron runtime     | ~110 MB |
| dist/ (React app)    | ~250 KB |
| node_modules (asar)  | ~15 MB |
| ffmpeg.dll bundled   | ~3 MB  |
| **Installer total**  | ~135 MB |
| Installed footprint  | ~200 MB |

If you decide to bundle local Whisper later, expect those numbers to roughly
10× — Python + faster-whisper alone is ~250 MB before models, and pyannote
adds another ~500 MB.
