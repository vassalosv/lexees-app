// Electron main process — embeds the existing Express app and points a
// BrowserWindow at it. Everything the React app already does over fetch('/api/*')
// keeps working; we just give it a private localhost server to talk to.
//
// In dev:  electron loads VITE_DEV_SERVER_URL (Vite handles HMR + /api middleware)
// In prod: electron starts the bundled Express server on 127.0.0.1:<random> and
//          loads that URL — Express serves the built React app + the same /api
//          surface area the dev middleware exposes.
import { app, BrowserWindow, shell, ipcMain, session, dialog, desktopCapturer, Tray, Menu, nativeImage, screen, globalShortcut } from 'electron';
import { fileURLToPath } from 'url';
import { dirname, isAbsolute, join, relative, resolve } from 'path';
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from 'fs';
import { spawn, spawnSync } from 'child_process';
import net from 'net';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;

const __dirname = dirname(fileURLToPath(import.meta.url));

// Single-instance lock — running the installer twice should focus the existing
// window rather than spinning up a second Express server fighting for the same
// ~/.lexees/ directory.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

const isDev = !!process.env.VITE_DEV_SERVER_URL;
let mainWindow = null;
let serverHandle = null;  // { server, port, host, shutdown } from server.js startServer()
let whisperProc = null;   // child_process handle for the bundled Whisper server
let selectedCaptureSourceId = null;  // desktopCapturer id chosen by the renderer; null = first screen
let appOrigin = '';       // origin of the URL loaded into mainWindow (trusted IPC sender)
let tray = null;          // system-tray icon (Open / Quit all)
let isQuitting = false;   // true once the user chose to really exit
let appBusy = false;      // renderer reports a recording or background job in flight

// shell.openExternal restricted to https:/mailto: (other schemes can start
// local programs). Resolves true when the URL was handed to the OS.
async function openExternalSafe(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'mailto:') {
    console.warn('[openExternal] blocked scheme:', u.protocol);
    return false;
  }
  await shell.openExternal(u.href);
  return true;
}

// ──────────────────────────────────────────────
// Auto-updater
// ──────────────────────────────────────────────
// Wire electron-updater. The feed URL is configured in package.json's
// `build.publish` block — by default this points at GitHub Releases for the
// repo specified there. On launch we fire-and-forget a check; if a new version
// is available, electron-updater downloads it in the background and installs
// on next quit. No nag UI for the unsigned-build use case; the SmartScreen
// warning will already make first install a deliberate act.
function setupAutoUpdater() {
  if (isDev) return;  // No update checks in dev mode
  autoUpdater.logger = console;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (err) => {
    // Soft-fail — an update server outage shouldn't break the app.
    console.warn('[updater] error:', err?.message || err);
  });
  autoUpdater.on('update-available', (info) => {
    console.log('[updater] update available:', info?.version);
  });
  autoUpdater.on('update-downloaded', (info) => {
    console.log('[updater] downloaded:', info?.version, '— will install on quit.');
  });
  // Defer slightly so window renders first.
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 5_000);
}

// ──────────────────────────────────────────────
// Embedded Express server (production only)
// ──────────────────────────────────────────────
async function startEmbeddedServer() {
  // Dynamic import so dev mode never even loads the express server code.
  const { startServer } = await import('../server.js');
  serverHandle = await startServer({
    port: 0,
    host: '127.0.0.1',
    embedded: true,
    // Bundled model locations so server.js can list/resolve models per request.
    bundleLlmPath: whisperBundlePaths().llmModel,
    bundleModelsDir: join(whisperBundlePaths().root, 'models'),
    // Plumb a callback into server.js so /api/whisper can trigger the
    // bundled Whisper server on demand. Called from inside the Express
    // /api/whisper handler when the local engine is selected and port 8000
    // isn't already open. Idempotent and safe to call concurrently.
    //
    // Returns either `true` (server is up) or an object describing the
    // failure so the proxy can include actionable diagnostics in its 502
    // response — log path + tail of the Python output — instead of the
    // unhelpful "failed to start, check the logs" we shipped in 0.8.4.
    ensureWhisperReady: async () => {
      const ok = await startBundledWhisper();
      if (ok) return true;
      const diag = buildWhisperFailureDiagnostic();
      return {
        ok: false,
        logPath: diag.logPath,
        logSize: diag.logSize,
        tail: diag.tail,
      };
    },
  });
  return `http://127.0.0.1:${serverHandle.port}`;
}

// ──────────────────────────────────────────────
// Bundled Whisper server (0.7.0+)
// ──────────────────────────────────────────────
// If the installer shipped a Whisper bundle in extraResources (built by
// scripts/build-whisper-bundle.py and packaged via electron-builder), spawn
// its portable python.exe in the background so "Local (CPU)" transcription
// works out of the box. The bundle layout is:
//
//   <resourcesPath>/whisper-bundle/
//     python/python.exe
//     whisper_server.py
//     models/faster-whisper-small/
//
// When the bundle isn't present (e.g. user did the OpenAI-only build via the
// stub script, or this is a dev launch), we silently no-op — server.js's
// /api/whisper proxy will still pre-flight the port and report a clean 502
// when the user picks Local, which is the right UX in that case.
//
// The bundle process binds to 127.0.0.1:8000 by default. WHISPER_PORT could
// be overridden, but server.js reads from the same env var, so as long as
// both sides see the same value the proxy connects fine.

const WHISPER_BUNDLE_PORT = 8000;
// How long to wait for the bundled server to come up after we spawn it.
// With the small Whisper model alone, model load is ~5-15s. With diarization
// bundled (pyannote + speaker model also loaded on first diarized request,
// but the SERVER itself comes up before that), we still hit the port within
// ~30s.
//
// HOWEVER: on first launch after install with PyTorch CUDA wheels bundled,
// importing torch can take 60-120s because Windows has to page in ~1 GB of
// CUDA libraries (cudart, cublas, cudnn, cufft, …) that haven't been
// touched before. Subsequent launches are dramatically faster because the
// OS page cache is warm. Bumped from 90s to 240s in 0.8.6 after users
// reported "Local Whisper server failed to start" on their first transcribe
// even though the server eventually came up fine on the second attempt.
const WHISPER_READY_TIMEOUT_MS = 240_000;
// Tracks the in-flight startup promise so concurrent requests don't trigger
// duplicate spawn attempts. Resolved (with `true`) once port 8000 is open;
// resolved with `false` when no bundle is available or the spawn failed.
let whisperReadyPromise = null;
// Buffer of the last lines of Python stdout/stderr we've seen, so we can
// include the tail in the error message when startup times out or fails.
// Capped at WHISPER_LOG_BUFFER_LINES entries; older lines fall off the front.
const WHISPER_LOG_BUFFER_LINES = 60;
const whisperLogBuffer = [];
let whisperLogStream = null;  // append-only handle into the on-disk log file

function whisperBundlePaths() {
  // process.resourcesPath is undefined during dev — fall back to the project
  // root's whisper-bundle/ so devs can test the spawn path with a hand-built
  // bundle. In production it points at <install>/resources/.
  const resBase = process.resourcesPath
    || join(__dirname, '..', 'resources')
    || join(__dirname, '..');
  const root = join(resBase, 'whisper-bundle');
  return {
    root,
    python:  join(root, 'python', 'python.exe'),
    script:  join(root, 'whisper_server.py'),
    model:   join(root, 'models', 'faster-whisper-small'),
    hfCache: join(root, 'hf-cache'),
    // Local LLM model file (0.9.0+ default full builds). When --no-local-llm
    // was used at build time, this path won't exist and the chat endpoint
    // will lazy-fail with 503 rather than crashing.
    llmModel: join(root, 'models', 'qwen2.5-3b-instruct', 'qwen2.5-3b-instruct-q4_k_m.gguf'),
  };
}

function isPortOpen(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error',   () => { socket.destroy(); resolve(false); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
  });
}

async function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(host, port, 800)) return true;
    await new Promise((r) => setTimeout(r, 700));
  }
  return false;
}

function bundleAvailable() {
  const paths = whisperBundlePaths();
  return existsSync(paths.python) && existsSync(paths.script);
}

// What flavour of bundle is installed. Used by the renderer-facing IPC
// (lexees:whisperBundleStatus) so the Settings UI can render appropriate
// labels and toggles. Detection is best-effort:
//   - "gpu" is true if a CUDA-enabled torch.dll is present in the bundle's
//     site-packages. (We don't actually probe torch.cuda.is_available() —
//     that requires loading torch, which is slow. Presence of cuda libs is
//     a reasonable proxy for "this bundle was built with --gpu".)
//   - "diarization" is true if pyannote/ exists in site-packages.
function bundleFeatures() {
  if (!bundleAvailable()) return { gpu: false, diarization: false, localLlm: false };
  const paths = whisperBundlePaths();
  const sp = join(paths.root, 'python', 'Lib', 'site-packages');
  // Conservative: just check directory presence. False positives are fine —
  // the actual capability is reported by the server's /v1/health.
  const gpu = existsSync(join(sp, 'torch', 'lib', 'cublas64_12.dll'))
           || existsSync(join(sp, 'torch', 'lib', 'cudart64_12.dll'))
           || existsSync(join(sp, 'torch', 'lib', 'cudnn64_9.dll'));
  const diarization = existsSync(join(sp, 'pyannote'));
  // Local LLM = llama-cpp-python installed AND the GGUF model exists. Either
  // missing → server's /v1/ai/chat will 503 with a clear message.
  const localLlm = existsSync(join(sp, 'llama_cpp')) && existsSync(paths.llmModel);
  return { gpu, diarization, localLlm };
}

// Where the Whisper process's stdout/stderr get written. Per-user app data
// path on Windows is %APPDATA%\Lexees.ai\logs\whisper.log — the same
// location we already document in the proxy's 502 error message ("Check the
// log file at %APPDATA%\Lexees.ai\logs\…").
function whisperLogPath() {
  const logsDir = join(app.getPath('userData'), 'logs');
  try { mkdirSync(logsDir, { recursive: true }); } catch {}
  return join(logsDir, 'whisper.log');
}

function appendWhisperLog(chunk) {
  // Maintain both an in-memory tail buffer (so we can include the last N
  // lines in the renderer error on failure) and an append-only file (so the
  // user can inspect the full log even after the app closes).
  const text = chunk.toString('utf8');
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    whisperLogBuffer.push(line);
    while (whisperLogBuffer.length > WHISPER_LOG_BUFFER_LINES) {
      whisperLogBuffer.shift();
    }
  }
  try { whisperLogStream?.write(text); } catch {}
}

// Kill any orphaned bundled-Python processes left over from a previous
// Lexees session that didn't shut down cleanly (force-close from Task
// Manager, hard crash, OOM, antivirus interruption). Run before each
// spawn so the new spawn never collides with a stale child.
//
// We use `wmic` to enumerate python.exe processes with their ExecutablePath,
// then filter to those whose path is under OUR bundle directory and kill
// each by PID. This is much safer than `taskkill /F /IM python.exe /T`,
// which would also kill any other Python the user happens to be running.
//
// Why this matters beyond startup correctness: the orphan also holds open
// handles on every DLL it loaded (ctranslate2, torch CUDA libs, …), which
// is what makes the NSIS installer fail with "Lexees.ai cannot be closed.
// Please close it manually and click Retry to continue." when the user
// upgrades. Sweeping at launch means the *next* upgrade after this fix is
// installed will have no orphan to trip over.
// PIDs of python processes running from inside `root` (Windows only).
function findBundlePythonPids(root) {
  if (process.platform !== 'win32' || !root) return [];
  const prefix = String(root).toLowerCase().replace(/'/g, "''");
  const script =
    `Get-CimInstance Win32_Process -Filter "Name LIKE 'python%'" | ` +
    `Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${prefix}') } | ` +
    `ForEach-Object { $_.ProcessId }`;
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 8_000 });
    return String(r.stdout || '').split(/\r?\n/).map((l) => parseInt(l.trim(), 10)).filter((n) => n > 0);
  } catch (e) {
    console.warn('[whisper] sweep: PowerShell failed —', e.message);
    return [];
  }
}

function sweepOrphanedWhisperProcesses() {
  if (process.platform !== 'win32') return;
  const paths = whisperBundlePaths();
  const ourPython = paths.python.toLowerCase();
  if (!existsSync(ourPython)) {
    // No bundle here — nothing to sweep. (Dev launch, or OpenAI-only build.)
    return;
  }
  // Spawn synchronously: we want this done BEFORE we attempt to spawn a new
  // server. PowerShell's Get-CimInstance replaces wmic, which Windows 11 25H2+
  // no longer ships. Every python.exe/pythonw.exe whose image lives under the
  // bundle root counts, not just the interpreter we would spawn.
  const orphans = findBundlePythonPids(paths.root);
  if (orphans.length === 0) return;

  console.log(`[whisper] Found ${orphans.length} orphaned bundled-Python process${orphans.length === 1 ? '' : 'es'}: ${orphans.join(', ')}. Killing…`);
  for (const pid of orphans) {
    try {
      spawn('taskkill', ['/pid', String(pid), '/f', '/t'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      console.warn(`[whisper] taskkill of PID ${pid} failed:`, e.message);
    }
  }
}

// sidecarEnv: { LEXEES_SIDECAR_TOKEN, LEXEES_MODELS_DIR, LEXEES_LLM_ROOTS }
// from server.js, so the embedded server and the sidecar share one token.
function spawnWhisperProcess(sidecarEnv = {}) {
  // Always sweep first so a stale child from a previous crash doesn't keep
  // port 8000 (or worse, file locks under whisper-bundle/python/) tied up.
  sweepOrphanedWhisperProcesses();

  const paths = whisperBundlePaths();
  const logPath = whisperLogPath();
  // Open the log stream in append mode so consecutive launches accumulate.
  // We rotate to a fresh marker line on every spawn so it's easy to see
  // where the latest attempt started.
  try {
    whisperLogStream?.end();
  } catch {}
  whisperLogStream = createWriteStream(logPath, { flags: 'a', encoding: 'utf8' });
  whisperLogStream.write(`\n──── ${new Date().toISOString()}  spawn ────\n`);
  whisperLogStream.write(`python:        ${paths.python}\n`);
  whisperLogStream.write(`script:        ${paths.script}\n`);
  whisperLogStream.write(`model:         ${paths.model}\n`);
  whisperLogStream.write(`hfCache:       ${paths.hfCache}\n`);
  whisperLogStream.write(`features:      gpu=${bundleFeatures().gpu}, diarization=${bundleFeatures().diarization}\n`);
  whisperLogStream.write(`────────────────────────────────────────\n`);
  whisperLogBuffer.length = 0;  // clear in-memory buffer for a fresh attempt

  console.log('[whisper] Spawning bundled server:');
  console.log('          python:', paths.python);
  console.log('          script:', paths.script);
  console.log('          model :', paths.model);
  console.log('          log   :', logPath);

  whisperProc = spawn(paths.python, [paths.script], {
    cwd: paths.root,
    env: {
      ...process.env,
      // Point the server at the on-disk model so it doesn't hit HuggingFace
      // at runtime.
      WHISPER_MODEL_PATH: paths.model,
      // Leave WHISPER_DEVICE empty so whisper_server.py auto-detects CUDA
      // when the GPU-enabled torch wheels are present. Users can pin this
      // via Settings (we'd forward the choice through here) but the default
      // is "use the GPU if you have one, otherwise CPU".
      WHISPER_HOST: '127.0.0.1',
      WHISPER_PORT: String(WHISPER_BUNDLE_PORT),
      // HF cache: pyannote's diarization model is pre-downloaded into the
      // bundle's hf-cache/ at build time. Pointing HF_HOME there means the
      // pipeline loads offline.
      HF_HOME: paths.hfCache,
      HUGGINGFACE_HUB_CACHE: join(paths.hfCache, 'hub'),
      // Informational — surfaced in the server's startup banner and via
      // /v1/health so the renderer can render Settings appropriately.
      LEXEES_DIARIZATION_BUNDLED: bundleFeatures().diarization ? '1' : '0',
      LEXEES_GPU_BUNDLED:         bundleFeatures().gpu         ? '1' : '0',
      LEXEES_LLM_BUNDLED:         bundleFeatures().localLlm    ? '1' : '0',
      // Point the server at the bundled Qwen GGUF so /v1/ai/chat can lazy-
      // load it on first use. If the bundle was built --no-local-llm, this
      // path won't exist and the endpoint will return 503 cleanly.
      LLM_MODEL_PATH: paths.llmModel,
      // Without this, the embeddable Python's stdout/stderr can get clobbered
      // by Windows console codepage mismatches when we capture them.
      PYTHONIOENCODING: 'utf-8',
      // Force unbuffered Python output so we see import progress in the log
      // file in real time rather than only after Python flushes — critical
      // for diagnosing slow startups (we want to see "Loading Whisper…"
      // before the 240s timer fires, not after).
      PYTHONUNBUFFERED: '1',
      // Isolate the embeddable Python from any other Python on the user's
      // machine. Without PYTHONNOUSERSITE=1, the embeddable's site module
      // discovers user-site-packages like %APPDATA%\Python\Python311\
      // site-packages and adds them to sys.path. Two problems:
      //   1. Version skew — the user's system pydantic might be a different
      //      version than the bundle's, causing import errors or runtime bugs.
      //   2. The user's machine usually DOESN'T have a system Python — so an
      //      import that "works" on the build host can fail in the wild.
      // PYTHONNOUSERSITE=1 forces the embeddable to use ONLY the packages
      // bundled in its own Lib/site-packages. See 0.8.8 changelog for the
      // bug that motivated this (No module named 'typing_extensions').
      PYTHONNOUSERSITE: '1',
      // PYTHONPATH inherited from process.env can also leak external sys.path
      // entries into the embeddable. Explicitly clear it.
      PYTHONPATH: '',
      // Pass our own PID so whisper_server.py's parent-watchdog thread
      // can poll us and exit when we die. Protects against orphaning if
      // the user force-closes Lexees, the renderer crashes hard, or the
      // OS kills the main process for any reason. See 0.8.7 changelog.
      LEXEES_PARENT_PID: String(process.pid),
      // Shared secret (X-Lexees-Token), Whisper download root and allowed
      // LLM folders. Must come from server.js: it sends the same token.
      ...sidecarEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,   // no flashed console window when launching from the GUI
    detached: false,
  });

  // Pipe stdout + stderr into both the in-memory tail buffer (for inclusion
  // in renderer errors) and the on-disk log file (for post-hoc debugging).
  whisperProc.stdout.on('data', (d) => { appendWhisperLog(d); process.stdout.write(`[whisper] ${d}`); });
  whisperProc.stderr.on('data', (d) => { appendWhisperLog(d); process.stderr.write(`[whisper] ${d}`); });
  whisperProc.on('exit', (code, signal) => {
    const line = `[exit] code=${code} signal=${signal} at ${new Date().toISOString()}\n`;
    appendWhisperLog(line);
    console.log(`[whisper] Bundled server exited with code ${code}${signal ? ` (${signal})` : ''}.`);
    try { whisperLogStream?.end(); } catch {}
    whisperLogStream = null;
    whisperProc = null;
    whisperReadyPromise = null;  // allow a future request to restart it
  });
  whisperProc.on('error', (err) => {
    const line = `[spawn-error] ${err.message}\n`;
    appendWhisperLog(line);
    console.warn('[whisper] Failed to spawn:', err.message);
    try { whisperLogStream?.end(); } catch {}
    whisperLogStream = null;
    whisperProc = null;
    whisperReadyPromise = null;
  });
}

// Build a short diagnostic string from the tail of the Python log + the
// path to the full file. Used in the error message returned by
// `startBundledWhisper()` when the port never opens within the timeout.
function buildWhisperFailureDiagnostic() {
  const logPath = whisperLogPath();
  const tail = whisperLogBuffer.slice(-15).join('\n');
  let size = 0;
  try { size = statSync(logPath).size; } catch {}
  return {
    logPath,
    logSize: size,
    tail: tail || '(no output captured — process may have exited immediately or failed to spawn)',
  };
}

// Public API used by both the eager app-launch path AND server.js's
// /api/whisper handler (via the ensureWhisperReady callback passed to
// startServer). Idempotent: concurrent callers share the same promise and
// don't spawn duplicates. Returns `true` once the server is reachable on
// port 8000, `false` if the bundle isn't installed or startup failed.
async function startBundledWhisper() {
  // Already running and healthy? Short-circuit.
  if (whisperProc && await isPortOpen('127.0.0.1', WHISPER_BUNDLE_PORT)) {
    return true;
  }

  // Another concurrent caller is already starting it — share their promise.
  if (whisperReadyPromise) return whisperReadyPromise;

  whisperReadyPromise = (async () => {
    // Skip in dev — the dev workflow uses `npm run serve` with a system
    // Python, or just OpenAI engine. No bundle path on disk.
    if (isDev) {
      console.log('[whisper] Dev mode — skipping bundled spawn.');
      return false;
    }
    if (!bundleAvailable()) {
      console.log('[whisper] Bundle not installed — skipping spawn.');
      return false;
    }
    // Something already on port 8000? Could be a user-started server, or a
    // stale process from a previous crash. Either way, don't fight it.
    if (await isPortOpen('127.0.0.1', WHISPER_BUNDLE_PORT)) {
      console.log('[whisper] Port already in use — assuming an external server is handling it.');
      return true;
    }

    // server.js is already loaded in prod (startEmbeddedServer ran first).
    const { sidecarEnv } = await import('../server.js');
    spawnWhisperProcess(sidecarEnv());

    // Wait for the model to load and uvicorn to bind. With the small model
    // alone this is ~5-15s; with CUDA torch on a cold cache it can be
    // 60-120s+ as Windows pages in the CUDA libraries for the first time.
    // Bumped the timeout to 240s in 0.8.6.
    console.log(`[whisper] Waiting for server to come up (up to ${WHISPER_READY_TIMEOUT_MS / 1000}s — CUDA cold-start can be slow)…`);
    const ok = await waitForPort('127.0.0.1', WHISPER_BUNDLE_PORT, WHISPER_READY_TIMEOUT_MS);
    if (ok) {
      console.log('[whisper] ✓ Server is up.');
      return true;
    } else {
      const diag = buildWhisperFailureDiagnostic();
      console.warn('[whisper] ✗ Server did not become ready within timeout.');
      console.warn('[whisper]   Log path:', diag.logPath);
      console.warn('[whisper]   Last log lines:\n' + diag.tail.split('\n').map((l) => '            ' + l).join('\n'));
      stopBundledWhisper();
      return false;
    }
  })();

  try {
    return await whisperReadyPromise;
  } finally {
    // If startup succeeded, leave whisperReadyPromise resolved so future
    // callers get an instant "true". If it failed, the promise was set to
    // null by the exit/error handlers above so a future request can retry.
  }
}

function stopBundledWhisper() {
  if (!whisperProc) return;
  try {
    if (process.platform === 'win32') {
      // Kill the whole process tree on Windows. Without /T, uvicorn workers
      // can outlive the parent and keep port 8000 held.
      spawn('taskkill', ['/pid', String(whisperProc.pid), '/f', '/t'], { stdio: 'ignore' });
    } else {
      whisperProc.kill('SIGTERM');
    }
  } catch (e) {
    /* already dead — fine */
  }
  whisperProc = null;
  whisperReadyPromise = null;
}

// ──────────────────────────────────────────────
// BrowserWindow setup
// ──────────────────────────────────────────────
async function createMainWindow() {
  const url = isDev
    ? process.env.VITE_DEV_SERVER_URL
    : await startEmbeddedServer();

  // Renderer permissions: we do NOT enable nodeIntegration. The React app talks
  // to /api over fetch and doesn't need direct Node access. The preload script
  // exposes a tiny window.lexees bridge for the few things HTTP can't do
  // (open external links in the user's default browser, read app version).
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#0a0a0a',         // matches the app's dark theme so no white flash
    autoHideMenuBar: true,              // hide the default Alt menu; we don't need it
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,                    // preload uses Node modules
      backgroundThrottling: false,       // keep the recorder timer + live captions exact while hidden in the tray
    },
  });

  // External links should open in the user's default browser, not navigate the
  // BrowserWindow to a random site.
  appOrigin = new URL(url).origin;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, navUrl) => {
    if (!navUrl.startsWith(url)) {
      event.preventDefault();
      openExternalSafe(navUrl);
    }
  });

  // ── Permissions ──
  // The renderer needs media (mic + display capture for system audio). Auto-grant
  // these silently — Electron defaults deny everything otherwise. For sensitive
  // scopes (geolocation, notifications) we still deny.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = ['media', 'mediaKeySystem', 'display-capture', 'fullscreen'];
    callback(allowed.includes(permission));
  });
  // Some sites query "isPersistent" — return true for media to keep the prompt away.
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return ['media', 'mediaKeySystem', 'display-capture'].includes(permission);
  });

  // ── Display-media handler (system-audio capture) ──
  // The renderer's `navigator.mediaDevices.getDisplayMedia({ audio: true })`
  // call needs this handler to return a source. Without it, Electron silently
  // denies the request, the renderer's catch block fires, and recording falls
  // back to mic-only — which is exactly the bug users hit when toggling
  // "+ System audio" on. We auto-pick the entire primary screen and request
  // loopback audio (which on Windows captures everything coming out of the
  // speakers; on macOS it captures via ScreenCaptureKit when available;
  // Linux/PulseAudio depends on the user's setup). The video track is
  // requested but the renderer immediately stops it — we only want audio.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      // Tiny thumbnail size — we don't show a picker, so we don't need the
      // pixels. Smaller = faster.
      // A source chosen via lexees:setCaptureSource (screen or window) wins;
      // otherwise (or if it has since disappeared) fall back to the first screen.
      const types = selectedCaptureSourceId ? ['screen', 'window'] : ['screen'];
      const sources = await desktopCapturer.getSources({ types, thumbnailSize: { width: 1, height: 1 } });
      const screen = (selectedCaptureSourceId && sources.find((s) => s.id === selectedCaptureSourceId))
        || sources.find((s) => s.id.startsWith('screen:'))
        || sources[0];
      if (!screen) {
        console.warn('[display-media] No screen sources available — denying request.');
        return callback({ video: false, audio: false });
      }
      callback({
        video: screen,
        audio: 'loopback',  // Windows: full system audio capture
      });
    } catch (e) {
      console.error('[display-media] handler error:', e);
      callback({ video: false, audio: false });
    }
  }, { useSystemPicker: false });

  await mainWindow.loadURL(url);

  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  // Closing the window while a recording or a background transcription/summary
  // is running must not kill it: hide to the tray instead. Quit for real from
  // the tray menu ("Quit Lexees.ai (end all processes)").
  mainWindow.on('close', (e) => {
    if (isQuitting || !appBusy) return;
    e.preventDefault();
    mainWindow.hide();
    if (tray && process.platform === 'win32') {
      try {
        tray.displayBalloon({
          title: 'Lexees.ai is still working',
          content: 'A recording or transcription is in progress. It keeps running in the tray. Right-click the tray icon to quit.',
        });
      } catch { /* balloon is best-effort */ }
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  createTray();
}

// ──────────────────────────────────────────────
// Tray icon + "Quit all"
// ──────────────────────────────────────────────
function showMainWindow() {
  if (!mainWindow) { createMainWindow().catch((e) => console.warn('[tray] reopen failed:', e)); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(join(__dirname, 'tray.png')).resize({ width: 32, height: 32 });
    tray = new Tray(img);
  } catch (e) {
    console.warn('[tray] could not create tray icon:', e?.message || e);
    return;
  }
  tray.setToolTip('Lexees.ai');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Lexees.ai', click: showMainWindow },
    { type: 'separator' },
    { label: 'Quit Lexees.ai (end all processes)', click: () => quitAll() },
  ]));
  tray.on('click', showMainWindow);
}

// Really exit: stop the embedded server, the Whisper/LLM sidecar (whole
// process tree) and any orphaned bundled-Python process, then quit. A watchdog
// forces the exit if something hangs, so no Lexees process can linger and
// block an installer upgrade.
let quitAllStarted = false;
function quitAll() {
  if (quitAllStarted) return;
  quitAllStarted = true;
  isQuitting = true;
  setTimeout(() => app.exit(0), 6000).unref?.();
  (async () => {
    try { tray?.destroy(); tray = null; } catch {}
    if (serverHandle) {
      try { await Promise.race([serverHandle.shutdown(), new Promise((r) => setTimeout(r, 2500))]); } catch {}
      serverHandle = null;
    }
    stopBundledWhisper();
    try { sweepOrphanedWhisperProcesses(); } catch {}
    app.quit();
    setTimeout(() => app.exit(0), 1500);
  })();
}

// ──────────────────────────────────────────────
// App lifecycle
// ──────────────────────────────────────────────
app.on('second-instance', () => { showMainWindow(); });

// Read the user's persisted settings.enc — best effort. If the file doesn't
// exist (first launch) or can't be decrypted, fall back to {} and let the
// settings module's defaults apply. We just need transcription_engine here.
async function readPersistedSettings() {
  try {
    const { readSettings } = await import('../settings.js');
    return readSettings() || {};
  } catch (e) {
    console.warn('[settings] Could not read on launch:', e?.message || e);
    return {};
  }
}

app.whenReady().then(async () => {
  setupAutoUpdater();
  await createMainWindow();

  // Eager spawn of the bundled Whisper server — but only when it's worth it.
  // The user might be on the OpenAI engine, in which case spinning up Python
  // + loading the model is wasted RAM (~1-2 GB resident for the small model
  // + ctranslate2 + Python's own footprint). We make the decision based on
  // their persisted setting:
  //
  //   transcription_engine === "local"  → eager spawn (pay startup cost now,
  //                                       transcribe button responds instantly)
  //   anything else                      → lazy spawn (server only starts on
  //                                       the first /api/whisper hit, via the
  //                                       ensureWhisperReady callback)
  //
  // Either way the on-demand path remains the safety net: if the user
  // switches engines after launch and then transcribes, the Express proxy
  // will trigger startBundledWhisper() automatically before piping any audio.
  const settings = await readPersistedSettings();
  if (settings.transcription_engine === 'local' && bundleAvailable()) {
    console.log('[whisper] Eager spawn: user has local engine selected.');
    startBundledWhisper().catch((e) => console.warn('[whisper] eager start failed:', e));
  } else {
    console.log('[whisper] Lazy spawn: server will start on first /api/whisper request.');
  }

  // macOS: re-create window on dock-icon click. We're shipping a Windows build,
  // but devs on macOS will use this too.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

// Quit when all windows are closed (also on macOS for our use case — this is
// a single-window meeting recorder, not a multi-document app).
app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { /* shutting down */ } });

app.on('before-quit', async () => {
  isQuitting = true;
  if (serverHandle) {
    try { await serverHandle.shutdown(); } catch {}
    serverHandle = null;
  }
  stopBundledWhisper();
});

// IPC: tiny exposed surface — only what the renderer truly can't get over HTTP.
ipcMain.handle('lexees:getVersion', () => app.getVersion());
// The renderer reports whether a recording / background job is in flight, so
// closing the window hides to the tray instead of discarding the work.
ipcMain.handle('lexees:setBusy', (e, busy) => {
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return false;
  appBusy = Boolean(busy);
  return appBusy;
});
ipcMain.handle('lexees:quitAll', (e) => {
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return false;
  quitAll();
  return true;
});
ipcMain.handle('lexees:openExternal', (e, url) => {
  // Only our own renderer may ask, and only for web/mail links: file:, ms-*:
  // and other protocol handlers can launch local programs.
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return false;
  return openExternalSafe(url);
});

// Screen/window sources for the video-capture picker. Thumbnails are returned
// as data URLs so the renderer can show them without extra IPC.
ipcMain.handle('lexees:listCaptureSources', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
    });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
    }));
  } catch (e) {
    console.warn('[capture] listCaptureSources failed:', e?.message || e);
    return [];
  }
});

// Choose the source used by the next getDisplayMedia call. null = first screen.
ipcMain.handle('lexees:setCaptureSource', (_e, id) => {
  selectedCaptureSourceId = id ? String(id) : null;
});

// Grab one still image of a screen or window for the meeting notes. `id` is a
// desktopCapturer id (the picker's choice); null/"screen" = the primary screen.
// When a whole screen is captured while Lexees itself is in front, the window
// is minimised for a moment so the picture shows the meeting, not our UI.
// -> { bytes: Uint8Array (JPEG), mime, width, height, source } | { error }
const SHOT_MAX_EDGE = 1920;
ipcMain.handle('lexees:captureScreenshot', async (e, id) => {
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return { error: 'untrusted sender' };
  let hidSelf = false;
  try {
    const wantId = id && id !== 'screen' ? String(id) : null;
    const display = screen.getPrimaryDisplay();
    const fullW = Math.round(display.size.width * display.scaleFactor);
    const fullH = Math.round(display.size.height * display.scaleFactor);
    const k = Math.min(1, SHOT_MAX_EDGE / Math.max(fullW, fullH));
    const thumbnailSize = { width: Math.max(1, Math.round(fullW * k)), height: Math.max(1, Math.round(fullH * k)) };
    const isScreen = !wantId || wantId.startsWith('screen:');
    if (isScreen && mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.minimize();
      hidSelf = true;
      await new Promise((r) => setTimeout(r, 350));
    }
    const sources = await desktopCapturer.getSources({ types: wantId ? ['screen', 'window'] : ['screen'], thumbnailSize });
    const src = (wantId && sources.find((s) => s.id === wantId))
      || sources.find((s) => s.id.startsWith('screen:'))
      || sources[0];
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) return { error: 'no capturable screen or window' };
    const size = src.thumbnail.getSize();
    const jpeg = src.thumbnail.toJPEG(82);
    return { bytes: new Uint8Array(jpeg), mime: 'image/jpeg', width: size.width, height: size.height, source: src.name };
  } catch (err) {
    console.warn('[capture] screenshot failed:', err?.message || err);
    return { error: String(err?.message || err) };
  } finally {
    if (hidSelf && mainWindow) { mainWindow.restore(); mainWindow.focus(); }
  }
});

// Global shortcut so a screenshot can be taken from inside the meeting app
// (Teams/Zoom/browser) without switching to Lexees first. Active only while the
// renderer has a recording running; the renderer does the actual capture.
const SHOT_HOTKEY = 'CommandOrControl+Alt+S';
ipcMain.handle('lexees:setScreenshotHotkey', (e, enabled) => {
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return false;
  try {
    globalShortcut.unregister(SHOT_HOTKEY);
    if (!enabled) return false;
    return globalShortcut.register(SHOT_HOTKEY, () => {
      try { mainWindow?.webContents.send('lexees:screenshot-hotkey'); } catch { /* window gone */ }
    });
  } catch (err) {
    console.warn('[hotkey] register failed:', err?.message || err);
    return false;
  }
});

// What flavour of bundle this user installed, and what's running. The
// renderer uses this to:
//   - Label the Local (CPU) option in Settings ("bundled" vs "not installed").
//   - Grey out the "Diarize" toggle if diarization isn't bundled.
//   - Show a "GPU available" hint next to the engine picker.
// We return the static (build-time) bundle features synchronously here. The
// live /v1/health endpoint on the running server provides the dynamic side
// of the same info (whether torch.cuda actually works on this machine).
ipcMain.handle('lexees:whisperBundleStatus', () => {
  const paths = whisperBundlePaths();
  const features = bundleFeatures();
  return {
    bundled: bundleAvailable(),
    running: whisperProc !== null,
    root: paths.root,
    features: {
      diarization: features.diarization,
      gpu:         features.gpu,
      localLlm:    features.localLlm,
    },
  };
});

// Open a folder in the OS file explorer (Finder on macOS, Explorer on Windows).
// Returns "" on success, otherwise an error message string. Renderer awaits
// the result and shows a toast if non-empty.
//
// Implementation notes:
//   1. shell.openPath() returns an error string (not a thrown exception) when
//      the path doesn't exist or the OS handler can't find an app — we surface
//      that string back so the UI can show it.
//   2. On a fresh install nobody has recorded yet, so ~/.lexees/recordings/
//      may not exist. We mkdir -p it first so the click "always works".
//   3. If openPath still fails (e.g. the user deleted the folder while the app
//      was open), fall back to showItemInFolder which opens the parent and
//      selects the missing item — better than a silent no-op.
ipcMain.handle('lexees:openPath', async (e, p) => {
  // Only our own renderer may ask; shell.openPath would also *run* a file.
  let senderOrigin = '';
  try { senderOrigin = new URL(e.senderFrame?.url || '').origin; } catch {}
  if (!appOrigin || senderOrigin !== appOrigin) return 'Not allowed.';
  const path = String(p || '').trim();
  if (!path) return 'No path provided.';
  try {
    const { isUncPath, getDataDir } = await import('../settings.js');
    // Lexical check first: touching a UNC path makes Windows authenticate to that host.
    if (isUncPath(path)) return 'Only local folders can be opened.';
    const norm = (x) => (process.platform === 'win32' ? resolve(x).toLowerCase() : resolve(x));
    const rel = relative(norm(getDataDir()), norm(path));
    const inDataDir = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    // Outside the data dir only existing folders are opened (never files, never created).
    if (!inDataDir) {
      let isDir = false;
      try { isDir = statSync(path).isDirectory(); } catch {}
      if (!isDir) return 'Only the data folder (or an existing folder) can be opened.';
    }
    if (!existsSync(path)) {
      try { mkdirSync(path, { recursive: true }); }
      catch (e) { /* fall through — openPath will error sensibly */ }
    }
    const err = await shell.openPath(path);
    if (!err) return '';
    // Fallback: show the path's parent + select it. Useful if openPath fails
    // due to a missing folder that we couldn't create (permission denied, etc.).
    try { shell.showItemInFolder(path); return ''; }
    catch { return err; }
  } catch (e) {
    return e?.message || String(e);
  }
});

// Folder-picker for the Settings → Data Folder field. Returns the selected
// absolute path, or null if cancelled.
ipcMain.handle('lexees:pickFolder', async (_e, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose where Lexees.ai should save recordings & summaries',
    defaultPath: defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.length) return null;
  return result.filePaths[0];
});
