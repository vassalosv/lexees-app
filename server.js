import 'dotenv/config';
import express from 'express';
import http from 'http';
import https from 'https';
import net from 'net';
import { execSync, spawn, spawnSync, exec } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join, resolve, extname, basename, delimiter } from 'path';
import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync, unlinkSync, renameSync, createWriteStream } from 'fs';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { readSettings, writeSettings, publicView, getDataDir, validateSettingsPatch, isUncPath } from './settings.js';
import { buildTranscriptRequest, normalizeTranscript, isSpeakerLabelsError, AAI_MAX_DEGRADE_LEVEL } from './assemblyai.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT   = parseInt(process.env.PORT        || '3000', 10);
const WHISPER_HOST = process.env.WHISPER_HOST   || 'localhost';
const WHISPER_PORT = parseInt(process.env.WHISPER_PORT || '8000', 10);
// Standalone listens on loopback only; LEXEES_HOST overrides (e.g. 0.0.0.0 for LAN use).
const LISTEN_HOST = process.env.LEXEES_HOST || '127.0.0.1';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// Shared secret for the Whisper/LLM sidecar. Generated once per process (or
// inherited from LEXEES_SIDECAR_TOKEN) and handed to whichever sidecar we or
// Electron spawn; sent as X-Lexees-Token on every sidecar call. A sidecar
// started without the env (legacy run.cmd) simply doesn't check it.
const SIDECAR_TOKEN = process.env.LEXEES_SIDECAR_TOKEN || randomBytes(32).toString('hex');
process.env.LEXEES_SIDECAR_TOKEN = SIDECAR_TOKEN;

// ──────────────────────────────────────────────
// 1.  Auto-build if dist/ is missing
// ──────────────────────────────────────────────
// LEXEES_DEV=1 (npm run dev / electron:dev): Vite serves the UI, so no build
// and no browser tab.
const DEV_MODE = process.env.LEXEES_DEV === '1';
const distPath = join(__dirname, 'dist');
if (!DEV_MODE && !existsSync(distPath)) {
  console.log('\n  📦  dist/ not found — running npm run build …\n');
  try {
    execSync('npm run build', { stdio: 'inherit', cwd: __dirname });
    console.log('\n  ✅  Build complete.\n');
  } catch (e) {
    console.error('\n  ❌  Build failed. Fix errors above and try again.\n');
    process.exit(1);
  }
}

// ──────────────────────────────────────────────
// 2.  Helpers: port probe + browser open
// ──────────────────────────────────────────────
function isPortOpen(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(500);
    socket.on('connect',  () => { socket.destroy(); resolve(true);  });
    socket.on('error',    () => { socket.destroy(); resolve(false); });
    socket.on('timeout',  () => { socket.destroy(); resolve(false); });
  });
}

async function waitForPort(host, port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(host, port)) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

function openBrowser(url) {
  const platform = process.platform;
  const cmd =
    platform === 'win32'  ? `start "" "${url}"` :
    platform === 'darwin' ? `open "${url}"`      :
                            `xdg-open "${url}"`;
  exec(cmd, (err) => {
    if (err) console.warn('  ⚠️  Could not open browser automatically:', err.message);
  });
}

// ──────────────────────────────────────────────
// 3.  Whisper auto-spawn
// ──────────────────────────────────────────────
let whisperProc = null;

async function ensureWhisperRunning() {
  const alreadyUp = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
  if (alreadyUp) {
    console.log(`  🎤  Whisper already running on port ${WHISPER_PORT}.`);
    return;
  }

  const scriptPath = resolve(__dirname, 'whisper_server.py');
  if (!existsSync(scriptPath)) {
    console.warn('  ⚠️  whisper_server.py not found — Whisper transcription will be unavailable.');
    return;
  }

  console.log('  🐍  Starting Whisper server …');
  // Prefer python3, fall back to python
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';

  whisperProc = spawn(pythonCmd, [scriptPath], {
    cwd: __dirname,
    env: { ...process.env, ...sidecarEnv() },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Keep alive if Node receives SIGINT (we handle shutdown manually)
    detached: false,
  });

  whisperProc.stdout.on('data', d => process.stdout.write(`  [whisper] ${d}`));
  whisperProc.stderr.on('data', d => process.stderr.write(`  [whisper] ${d}`));

  whisperProc.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`  ❌  Whisper server exited with code ${code}.`);
    }
    whisperProc = null;
  });

  const ready = await waitForPort(WHISPER_HOST, WHISPER_PORT, 120_000);
  if (ready) {
    console.log(`  ✅  Whisper server ready on port ${WHISPER_PORT}.`);
  } else {
    console.warn(`  ⚠️  Whisper server did not become ready within 120 s.`);
  }
}

// ──────────────────────────────────────────────
// 4.  Graceful shutdown
// ──────────────────────────────────────────────
function shutdown(signal) {
  console.log(`\n  🛑  ${signal} received — shutting down …`);
  killVideoRemuxes();
  if (whisperProc) {
    try {
      if (process.platform === 'win32') {
        // On Windows, kill the whole process tree
        spawn('taskkill', ['/pid', String(whisperProc.pid), '/f', '/t'], { stdio: 'ignore' });
      } else {
        whisperProc.kill('SIGTERM');
      }
    } catch (e) {
      // already dead
    }
  }
  process.exit(0);
}
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// ──────────────────────────────────────────────
// 5.  Express routes
// ──────────────────────────────────────────────
// Global JSON parser. The limit MUST be at least as large as the biggest body
// any /api/* endpoint accepts (currently /api/history at 25 MB). Earlier
// versions used '1mb' here, which caused a nasty silent failure: a global
// limit smaller than a route's own limit (e.g. the per-route
// `express.json({ limit: MAX_HISTORY_BYTES })` on /api/history) will reject
// the request with 413 BEFORE the route handler runs — the per-route limit
// never gets a chance. Once history.json exceeded 1 MB (which happens fast
// once you accumulate transcripts, chat history, and base64-encoded
// attachments) every POST /api/history was silently dropped and the UI
// showed no indication anything was wrong. Keep this in sync with
// MAX_HISTORY_BYTES below.
// DNS-rebinding guard: a loopback-bound server must only answer requests
// addressed to a loopback name. Skipped when LEXEES_HOST (or startServer's
// host) opts into a non-loopback bind: the user then wants LAN clients.
let hostCheck = LOOPBACK_HOSTS.has(LISTEN_HOST);
app.use((req, res, next) => {
  if (!hostCheck) return next();
  const host = String(req.headers.host || '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (LOOPBACK_HOSTS.has(name)) return next();
  res.status(403).json({ error: { message: 'Forbidden host.' } });
});

// CSRF guard: a web page in the user's browser can POST to localhost. Every
// state-changing request that carries an Origin must come from the page this
// server itself serves (the Electron window loads http://127.0.0.1:<port>).
// No Origin (curl, Node, Electron main process) is allowed. In dev the Vite
// proxy forwards http://localhost:5173 while rewriting Host, so any loopback
// http origin is accepted there.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin === undefined) return next();
  const o = String(origin).toLowerCase();
  if (o === `http://${String(req.headers.host || '').toLowerCase()}`) return next();
  if (DEV_MODE) {
    try {
      const u = new URL(o);
      if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname)) return next();
    } catch { /* malformed origin: rejected below */ }
  }
  res.status(403).json({ error: { message: 'Cross-origin request rejected.' } });
});

// Per-route timeouts. server.requestTimeout is 0 (Node can't lift it per
// request) so multi-GB video uploads can stream for as long as they need;
// every other route gets Node's default 5-minute "whole request received"
// deadline back here, plus a socket idle timeout. LLM routes may sit idle for
// up to the 15-min local-LLM proxy window; transcription has no idle cap (a
// long meeting on CPU can take longer than any fixed budget).
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
app.use((req, res, next) => {
  const p = req.path;
  if (req.method === 'POST' && /^\/api\/videos\/[^/]+$/.test(p)) {
    req.setTimeout(0);
    return next();
  }
  if (p === '/api/whisper' || p === '/api/assemblyai/upload') req.setTimeout(0);
  else if (p === '/api/ai' || p === '/api/chat') req.setTimeout(LOCAL_LLM_TIMEOUT_MS + 60_000);
  else req.setTimeout(DEFAULT_REQUEST_TIMEOUT_MS);
  if (!req.complete && p !== '/api/assemblyai/upload') {
    const t = setTimeout(() => { if (!req.complete) req.socket.destroy(); }, DEFAULT_REQUEST_TIMEOUT_MS);
    const clear = () => clearTimeout(t);
    req.once('end', clear);
    req.once('close', clear);
  }
  next();
});

app.use(express.json({ limit: '25mb' }));
app.use(express.static(join(__dirname, 'dist')));

// ──────────────────────────────────────────────
// /api/settings — persisted engine/key config
// ──────────────────────────────────────────────
app.get('/api/settings', (_req, res) => {
  res.json(publicView());
});

// ──────────────────────────────────────────────
// /api/version, /api/paths — read-only metadata for the UI footer + the
// "Open data folder" button. Cheap (no I/O beyond settings read).
// ──────────────────────────────────────────────
app.get('/api/version', (_req, res) => {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));
    res.json({ version: pkg.version, name: pkg.name });
  } catch (e) {
    res.json({ version: 'unknown', name: 'lexees-ai' });
  }
});

app.get('/api/paths', (_req, res) => {
  res.json({
    data_dir:       getDataDir(),
    recordings_dir: RECORDINGS_DIR(),
    summaries_dir:  SUMMARIES_DIR(),
    speakers_dir:   SPEAKERS_DIR(),
    videos_dir:     VIDEOS_DIR(),
    models_dir:     MODELS_DIR(),
  });
});

app.post('/api/settings', (req, res) => {
  try {
    // Only accept known fields, and treat "" on secrets as "leave unchanged".
    const allowed = ['transcription_engine', 'ai_engine', 'diarize', 'diarize_gpu', 'detail',
                     'openai_transcribe_model',
                     'openai_key', 'anthropic_key', 'assemblyai_key', 'hf_token',
                     'mic_device_id', 'capture_system_audio', 'live_captions',
                     'data_dir',
                     'language', 'whisper_model', 'llm_model_path', 'llm_n_ctx', 'llm_n_gpu_layers',
                     'record_video', 'video_source', 'chat_answer_length', 'theme'];
    const raw = {};
    for (const k of allowed) if (k in (req.body || {})) raw[k] = req.body[k];
    // Empty string on secrets means "do not overwrite". null means "clear".
    for (const k of ['openai_key', 'anthropic_key', 'assemblyai_key', 'hf_token']) {
      if (raw[k] === '') delete raw[k];
    }
    // Enum checks, llm_n_ctx clamp, llm_model_path must be '' or an existing .gguf.
    const { patch, error } = validateSettingsPatch(raw);
    if (error) return res.status(400).json({ error: { message: error } });
    res.json(writeSettings(patch));
  } catch (err) {
    console.error('settings write error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/speakers — named-speaker enrollment for OpenAI diarization.
// Stores short (~10s) audio samples on disk so the client can attach them
// as `known_speaker_references[]` on transcribe calls.
// ──────────────────────────────────────────────
// Data directories are functions, not constants — they re-read settings on
// each call so the user can change `data_dir` at runtime without restarting.
// All three live under getDataDir(), which falls back to ~/.lexees.
function SPEAKERS_DIR()   { return join(getDataDir(), 'speakers'); }
function RECORDINGS_DIR() { return join(getDataDir(), 'recordings'); }
function SUMMARIES_DIR()  { return join(getDataDir(), 'summaries'); }
function VIDEOS_DIR()     { return join(getDataDir(), 'videos'); }
function SCREENSHOTS_DIR() { return join(getDataDir(), 'screenshots'); }
function MODELS_DIR()     { return join(getDataDir(), 'models'); }
const SPEAKER_NAME_RE = /^[A-Za-z0-9 _-]{1,32}$/;
const MAX_SPEAKER_BYTES = 5 * 1024 * 1024;  // 5 MB — plenty for ~10s of WAV

// MIME → file extension for persisted samples. OpenAI's docs list WAV/MP3 as
// the supported formats for known_speaker_references; we also accept webm/m4a
// since the browser may hand us those, and the client will convert on upload.
const MIME_EXT = {
  'audio/wav':   'wav',
  'audio/wave':  'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg':  'mp3',
  'audio/mp3':   'mp3',
  'audio/mp4':   'm4a',
  'audio/m4a':   'm4a',
  'audio/x-m4a': 'm4a',
  'audio/webm':  'webm',
  'audio/ogg':   'ogg',
};

function ensureSpeakersDir() {
  if (!existsSync(SPEAKERS_DIR())) mkdirSync(SPEAKERS_DIR(), { recursive: true, mode: 0o700 });
}

function findSpeakerFile(name) {
  ensureSpeakersDir();
  const entries = readdirSync(SPEAKERS_DIR());
  // Stored as <name>.<ext> — find whichever extension we wrote.
  for (const f of entries) {
    const base = f.replace(/\.[^.]+$/, '');
    if (base === name) return join(SPEAKERS_DIR(), f);
  }
  return null;
}

app.get('/api/speakers', (_req, res) => {
  try {
    ensureSpeakersDir();
    const entries = readdirSync(SPEAKERS_DIR())
      .filter((f) => !f.startsWith('.'))
      .map((f) => {
        const full = join(SPEAKERS_DIR(), f);
        const st = statSync(full);
        return {
          name:  f.replace(/\.[^.]+$/, ''),
          ext:   extname(f).replace('.', '') || 'bin',
          size:  st.size,
          mtime: st.mtimeMs,
        };
      });
    res.json({ speakers: entries });
  } catch (err) {
    console.error('speakers list error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// Fetch one sample back as a data URL (client uses this to build the
// `known_speaker_references[]` payload for OpenAI).
app.get('/api/speakers/:name', (req, res) => {
  const name = String(req.params.name || '');
  if (!SPEAKER_NAME_RE.test(name)) {
    return res.status(400).json({ error: { message: 'Invalid speaker name.' } });
  }
  const full = findSpeakerFile(name);
  if (!full) return res.status(404).json({ error: { message: 'Speaker not found.' } });
  const ext = extname(full).replace('.', '');
  const mimeForExt = Object.entries(MIME_EXT).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';
  try {
    const buf = readFileSync(full);
    const dataUrl = `data:${mimeForExt};base64,${buf.toString('base64')}`;
    res.json({ name, ext, mime: mimeForExt, dataUrl, size: buf.length });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

// Upload a sample. Raw body; client sets Content-Type to the audio MIME and
// the speaker name goes in the URL.
app.post('/api/speakers/:name',
  express.raw({ type: () => true, limit: MAX_SPEAKER_BYTES + 1024 }),
  (req, res) => {
    const name = String(req.params.name || '');
    if (!SPEAKER_NAME_RE.test(name)) {
      return res.status(400).json({ error: { message: 'Invalid speaker name. Use 1–32 chars: letters, numbers, space, underscore, dash.' } });
    }
    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext) {
      return res.status(400).json({ error: { message: `Unsupported audio type "${mime}". Use WAV, MP3, M4A, or WebM.` } });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: { message: 'Empty upload.' } });
    }
    if (req.body.length > MAX_SPEAKER_BYTES) {
      return res.status(413).json({ error: { message: `Sample too large (${req.body.length} bytes). Keep it under ~10 s.` } });
    }
    try {
      ensureSpeakersDir();
      // Remove any prior file under this name with a different extension first,
      // so we don't end up with name.wav AND name.mp3 coexisting.
      const prior = findSpeakerFile(name);
      if (prior) unlinkSync(prior);
      const dest = join(SPEAKERS_DIR(), `${name}.${ext}`);
      writeFileSync(dest, req.body, { mode: 0o600 });
      res.json({ name, ext, size: req.body.length });
    } catch (err) {
      console.error('speaker write error:', err);
      res.status(500).json({ error: { message: err.message } });
    }
  }
);

app.delete('/api/speakers/:name', (req, res) => {
  const name = String(req.params.name || '');
  if (!SPEAKER_NAME_RE.test(name)) {
    return res.status(400).json({ error: { message: 'Invalid speaker name.' } });
  }
  const full = findSpeakerFile(name);
  if (!full) return res.status(404).json({ error: { message: 'Speaker not found.' } });
  try {
    unlinkSync(full);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/recordings — persisted audio blobs, keyed by meeting ID.
// Saved BEFORE transcription starts so a transcription error can never lose
// the audio, and so the meeting view can offer a playback <audio> element.
// ──────────────────────────────────────────────
// Meeting IDs are "m<timestamp>_<random>" (generated client-side); be strict.
const RECORDING_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_RECORDING_BYTES = 500 * 1024 * 1024;  // 500 MB ≈ many hours of opus

const REC_MIME_EXT = {
  'audio/webm': 'webm', 'audio/ogg': 'ogg',
  'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a',
  'audio/wav': 'wav', 'audio/wave': 'wav', 'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
};

function ensureRecordingsDir() {
  if (!existsSync(RECORDINGS_DIR())) mkdirSync(RECORDINGS_DIR(), { recursive: true, mode: 0o700 });
}

// Windows (and default macOS) file names are case-insensitive: "a.webm" and
// "A.webm" are the same file, so id lookups and clobber guards must compare
// that way too or a case-only rename could overwrite / truncate another file.
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const normName = (s) => (CASE_INSENSITIVE_FS ? String(s).toLowerCase() : String(s));
const sameName = (a, b) => normName(a) === normName(b);

function findRecordingFile(id) {
  ensureRecordingsDir();
  for (const f of readdirSync(RECORDINGS_DIR())) {
    if (sameName(f.replace(/\.[^.]+$/, ''), id)) return join(RECORDINGS_DIR(), f);
  }
  return null;
}

app.get('/api/recordings', (_req, res) => {
  try {
    ensureRecordingsDir();
    const entries = readdirSync(RECORDINGS_DIR())
      .filter((f) => !f.startsWith('.'))
      .map((f) => {
        const full = join(RECORDINGS_DIR(), f);
        const st = statSync(full);
        return { id: f.replace(/\.[^.]+$/, ''), ext: extname(f).replace('.', '') || 'bin', size: st.size, mtime: st.mtimeMs };
      });
    res.json({ recordings: entries });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

// Stream the blob back so <audio src="/api/recordings/:id"> works natively.
app.get('/api/recordings/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid recording id.' } });
  }
  const full = findRecordingFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Recording not found.' } });
  const ext = extname(full).replace('.', '');
  const mime = Object.entries(REC_MIME_EXT).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';
  sendMediaFile(res, full, mime);
});

// Serve a file with Range/206 support so <audio>/<video> can seek. The explicit
// Content-Type and Cache-Control win over sendFile's extension-based defaults
// (e.g. audio .webm must stay audio/webm). dotfiles:'allow' because the data
// dir lives under ~/.lexees.
function sendMediaFile(res, full, mime) {
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(resolve(full), { dotfiles: 'allow', cacheControl: false }, (err) => {
    if (err && !res.headersSent) {
      res.removeHeader('Content-Type');
      res.removeHeader('Cache-Control');
      res.status(err.status || 500).json({ error: { message: err.message } });
    }
  });
}

app.post('/api/recordings/:id',
  express.raw({ type: () => true, limit: MAX_RECORDING_BYTES + 1024 }),
  (req, res) => {
    const id = String(req.params.id || '');
    if (!RECORDING_ID_RE.test(id)) {
      return res.status(400).json({ error: { message: 'Invalid recording id.' } });
    }
    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = REC_MIME_EXT[mime];
    if (!ext) {
      return res.status(400).json({ error: { message: `Unsupported audio type "${mime}".` } });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: { message: 'Empty upload.' } });
    }
    if (req.body.length > MAX_RECORDING_BYTES) {
      return res.status(413).json({ error: { message: 'Recording exceeds 500 MB limit.' } });
    }
    try {
      ensureRecordingsDir();
      // Remove any prior file under this id with a different extension.
      const prior = findRecordingFile(id);
      if (prior) unlinkSync(prior);
      const dest = join(RECORDINGS_DIR(), `${id}.${ext}`);
      writeFileSync(dest, req.body, { mode: 0o600 });
      res.json({ id, ext, size: req.body.length });
    } catch (err) {
      console.error('recording write error:', err);
      res.status(500).json({ error: { message: err.message } });
    }
  }
);

app.delete('/api/recordings/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid recording id.' } });
  }
  const full = findRecordingFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Recording not found.' } });
  try {
    unlinkSync(full);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/screenshots — images grabbed during a meeting (slides, whiteboards,
// shared screens). Kept on disk, referenced by id from the history entry, so
// history.json stays small. Ids are generated client-side ("s<ts>_<rand>").
// ──────────────────────────────────────────────
const SCREENSHOT_MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_SCREENSHOT_BYTES = 12 * 1024 * 1024;

function ensureScreenshotsDir() {
  if (!existsSync(SCREENSHOTS_DIR())) mkdirSync(SCREENSHOTS_DIR(), { recursive: true, mode: 0o700 });
}

function findScreenshotFile(id) {
  ensureScreenshotsDir();
  for (const f of readdirSync(SCREENSHOTS_DIR())) {
    if (sameName(f.replace(/\.[^.]+$/, ''), id)) return join(SCREENSHOTS_DIR(), f);
  }
  return null;
}

// Cloud vision: short captions (incl. the visible text) for screenshots, so slides
// and shared screens reach the summary. Claude or OpenAI only; the local LLM
// cannot see images. Registered before the :id routes so "describe" is not an id.
app.post('/api/screenshots/describe', express.json({ limit: '64kb' }), async (req, res) => {
  const s = readSettings();
  const engine = String(req.body?.engine || s.ai_engine || '').toLowerCase();
  if (engine === 'local' || engine === 'none') {
    return res.status(400).json({ error: { message: 'Screenshot descriptions need the Claude or OpenAI engine (the local model cannot read images).' } });
  }
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String).filter((id) => RECORDING_ID_RE.test(id)).slice(0, 12);
  if (!ids.length) return res.status(400).json({ error: { message: 'No screenshot ids.' } });

  const images = [];
  let bytes = 0;
  for (const id of ids) {
    const full = findScreenshotFile(id);
    if (!full) continue;
    const ext = extname(full).replace('.', '');
    const mime = Object.entries(SCREENSHOT_MIME_EXT).find(([, e]) => e === ext)?.[0];
    if (!mime) continue;
    const buf = readFileSync(full);
    bytes += buf.length;
    if (bytes > 24 * 1024 * 1024) break;
    images.push({ id, mime, data: buf.toString('base64') });
  }
  if (!images.length) return res.status(404).json({ error: { message: 'Screenshots not found on disk.' } });

  const greek = /^el/i.test(String(req.body?.lang || ''));
  const instruction =
    `These are ${images.length} screenshots taken during a meeting (slides, documents, whiteboards, shared screens), numbered in order. ` +
    `For each one write a factual caption of 1-3 sentences saying what it shows and quoting the key visible text (titles, bullet points, numbers, names). ` +
    `Do not guess beyond what is visible. ${greek ? 'Write the captions in Greek.' : 'Write the captions in the language of the text shown in the image, or English.'} ` +
    `Return ONLY JSON: {"captions":[{"n":1,"caption":"..."}]}.`;

  try {
    let text = '';
    if (engine === 'openai') {
      if (!s.openai_key) return res.status(400).json({ error: { message: 'OpenAI API key not set.' } });
      const content = [];
      images.forEach((im, i) => {
        content.push({ type: 'text', text: `Screenshot ${i + 1}:` });
        content.push({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.data}` } });
      });
      content.push({ type: 'text', text: instruction });
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.openai_key}` },
        body: JSON.stringify({ model: 'gpt-4o-mini', max_tokens: 1800, temperature: 0.2, messages: [{ role: 'user', content }], response_format: { type: 'json_object' } }),
      });
      const data = await r.json();
      if (data.error) return res.status(r.status).json({ error: data.error });
      text = data.choices?.[0]?.message?.content ?? '';
    } else {
      if (!s.anthropic_key) return res.status(400).json({ error: { message: 'Anthropic API key not set.' } });
      const content = [];
      images.forEach((im, i) => {
        content.push({ type: 'text', text: `Screenshot ${i + 1}:` });
        content.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } });
      });
      content.push({ type: 'text', text: instruction });
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': s.anthropic_key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 1800, messages: [{ role: 'user', content }] }),
      });
      const data = await r.json();
      if (data.error) return res.status(r.status).json({ error: data.error });
      text = data.content?.map((c) => c.text || '').join('') ?? '';
    }
    let parsed = {};
    try { parsed = JSON.parse(String(text).replace(/```json|```/g, '').trim()); } catch { /* model ignored the format */ }
    const captions = {};
    for (const c of Array.isArray(parsed?.captions) ? parsed.captions : []) {
      const im = images[Number(c?.n) - 1];
      const cap = String(c?.caption || '').trim().slice(0, 600);
      if (im && cap) captions[im.id] = cap;
    }
    res.json({ captions });
  } catch (err) {
    console.error('describe screenshots error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

app.get('/api/screenshots/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) return res.status(400).json({ error: { message: 'Invalid screenshot id.' } });
  const full = findScreenshotFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Screenshot not found.' } });
  const ext = extname(full).replace('.', '');
  const mime = Object.entries(SCREENSHOT_MIME_EXT).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';
  sendMediaFile(res, full, mime);
});

app.post('/api/screenshots/:id',
  express.raw({ type: () => true, limit: MAX_SCREENSHOT_BYTES + 1024 }),
  (req, res) => {
    const id = String(req.params.id || '');
    if (!RECORDING_ID_RE.test(id)) return res.status(400).json({ error: { message: 'Invalid screenshot id.' } });
    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = SCREENSHOT_MIME_EXT[mime];
    if (!ext) return res.status(400).json({ error: { message: `Unsupported image type "${mime}". Use image/jpeg, image/png or image/webp.` } });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: { message: 'Empty upload.' } });
    if (req.body.length > MAX_SCREENSHOT_BYTES) return res.status(413).json({ error: { message: 'Screenshot exceeds 12 MB limit.' } });
    try {
      ensureScreenshotsDir();
      const prior = findScreenshotFile(id);
      if (prior) unlinkSync(prior);
      writeFileSync(join(SCREENSHOTS_DIR(), `${id}.${ext}`), req.body, { mode: 0o600 });
      res.json({ id, ext, size: req.body.length });
    } catch (err) {
      console.error('screenshot write error:', err);
      res.status(500).json({ error: { message: err.message } });
    }
  }
);

app.delete('/api/screenshots/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) return res.status(400).json({ error: { message: 'Invalid screenshot id.' } });
  const full = findScreenshotFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Screenshot not found.' } });
  try { unlinkSync(full); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ error: { message: err.message } }); }
});

// ──────────────────────────────────────────────
// /api/summaries — auto-saved markdown copies of every meeting summary.
// Filename format is "<yyyy-mm-dd>-<slug>.md", generated client-side and
// passed through here. Mirror the recordings endpoints almost exactly, but
// limit MIME to text/markdown and cap at 2 MB (a generous summary is ~50 KB).
// ──────────────────────────────────────────────
// Filename guard — must end in .md, no path traversal, no whitespace surprises.
// Length is bounded by the slug truncation in the client (40 chars + date + ext).
const SUMMARY_NAME_RE = /^[A-Za-z0-9_\-]{1,80}\.md$/;
const MAX_SUMMARY_BYTES = 2 * 1024 * 1024;  // 2 MB; ~50 KB is a fat summary

function ensureSummariesDir() {
  if (!existsSync(SUMMARIES_DIR())) mkdirSync(SUMMARIES_DIR(), { recursive: true, mode: 0o700 });
}

app.get('/api/summaries', (_req, res) => {
  try {
    ensureSummariesDir();
    const entries = readdirSync(SUMMARIES_DIR())
      .filter((f) => !f.startsWith('.') && f.endsWith('.md'))
      .map((f) => {
        const full = join(SUMMARIES_DIR(), f);
        const st = statSync(full);
        return { name: f, size: st.size, mtime: st.mtimeMs };
      });
    res.json({ summaries: entries });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

app.get('/api/summaries/:name', (req, res) => {
  const name = String(req.params.name || '');
  if (!SUMMARY_NAME_RE.test(name)) {
    return res.status(400).json({ error: { message: 'Invalid summary filename.' } });
  }
  const full = join(SUMMARIES_DIR(), name);
  if (!existsSync(full)) return res.status(404).json({ error: { message: 'Summary not found.' } });
  try {
    const buf = readFileSync(full);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

app.post('/api/summaries/:name',
  express.raw({ type: () => true, limit: MAX_SUMMARY_BYTES + 1024 }),
  (req, res) => {
    const name = String(req.params.name || '');
    if (!SUMMARY_NAME_RE.test(name)) {
      return res.status(400).json({ error: { message: 'Invalid summary filename.' } });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: { message: 'Empty upload.' } });
    }
    if (req.body.length > MAX_SUMMARY_BYTES) {
      return res.status(413).json({ error: { message: 'Summary exceeds 2 MB limit.' } });
    }
    try {
      ensureSummariesDir();
      const dest = join(SUMMARIES_DIR(), name);
      writeFileSync(dest, req.body, { mode: 0o600 });
      res.json({ name, size: req.body.length });
    } catch (err) {
      console.error('summary write error:', err);
      res.status(500).json({ error: { message: err.message } });
    }
  }
);

app.delete('/api/summaries/:name', (req, res) => {
  const name = String(req.params.name || '');
  if (!SUMMARY_NAME_RE.test(name)) {
    return res.status(400).json({ error: { message: 'Invalid summary filename.' } });
  }
  const full = join(SUMMARIES_DIR(), name);
  if (!existsSync(full)) return res.status(404).json({ error: { message: 'Summary not found.' } });
  try {
    unlinkSync(full);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/history + /api/folders — JSON state persisted to disk so the meeting
// list survives across launches. The renderer used to keep these in
// localStorage, but Electron embeds the server on a random port each launch,
// which means the renderer's origin changes and localStorage is reset every
// time. Storing under <dataDir>/ on disk fixes that.
// ──────────────────────────────────────────────
const MAX_HISTORY_BYTES = 25 * 1024 * 1024;  // 25 MB. Sized to match the
                                              // global express.json limit
                                              // above. An entry with a long
                                              // transcript is ~50 KB; with
                                              // base64-encoded photo
                                              // attachments it can be a few
                                              // MB per entry. 25 MB still
                                              // comfortably holds hundreds of
                                              // text-only meetings, but if
                                              // users routinely attach many
                                              // large photos we should
                                              // consider moving attachments
                                              // to their own on-disk store
                                              // (like recordings/) and just
                                              // referencing them by ID.
function HISTORY_FILE() { return join(getDataDir(), 'history.json'); }
function FOLDERS_FILE() { return join(getDataDir(), 'folders.json'); }

function readJsonFile(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (err) {
    console.warn(`Could not parse ${path}: ${err.message}`);
    return fallback;
  }
}

function writeJsonFile(path, data) {
  if (!existsSync(getDataDir())) mkdirSync(getDataDir(), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(data, null, 2), { mode: 0o600 });
}

app.get('/api/history', (_req, res) => {
  res.json({ history: readJsonFile(HISTORY_FILE(), []) });
});
app.post('/api/history', express.json({ limit: MAX_HISTORY_BYTES }), (req, res) => {
  const arr = req.body?.history;
  if (!Array.isArray(arr)) {
    return res.status(400).json({ error: { message: 'Body must be {history: [...]}.'} });
  }
  try { writeJsonFile(HISTORY_FILE(), arr); res.json({ ok: true, count: arr.length }); }
  catch (err) { res.status(500).json({ error: { message: err.message } }); }
});

app.get('/api/folders', (_req, res) => {
  res.json({ folders: readJsonFile(FOLDERS_FILE(), []) });
});

// ──────────────────────────────────────────────
// /api/voices — voice profiles for live speaker recognition: a name plus a
// short voice embedding (a vector of floats) learned during a meeting. Stored
// in <dataDir>/voices.json. The renderer owns the list and replaces it whole.
// ──────────────────────────────────────────────
function VOICES_FILE() { return join(getDataDir(), 'voices.json'); }
const MAX_VOICE_PROFILES = 200;
const MAX_EMBEDDING_DIM = 1024;

function sanitizeVoiceProfiles(arr) {
  const out = [];
  for (const p of arr.slice(0, MAX_VOICE_PROFILES)) {
    const name = typeof p?.name === 'string' ? p.name.trim().slice(0, 80) : '';
    const emb = Array.isArray(p?.embedding) ? p.embedding : null;
    if (!name || !emb || emb.length === 0 || emb.length > MAX_EMBEDDING_DIM) continue;
    if (!emb.every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
    out.push({
      id: String(p.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || `v${Date.now().toString(36)}${out.length}`,
      name,
      embedding: emb,
      samples: Number.isFinite(p.samples) ? Math.max(1, Math.floor(p.samples)) : 1,
      updated: typeof p.updated === 'string' ? p.updated.slice(0, 40) : new Date().toISOString(),
    });
  }
  return out;
}

app.get('/api/voices', (_req, res) => {
  const arr = readJsonFile(VOICES_FILE(), []);
  res.json({ profiles: Array.isArray(arr) ? sanitizeVoiceProfiles(arr) : [] });
});
app.put('/api/voices', express.json({ limit: '2mb' }), (req, res) => {
  const arr = req.body?.profiles;
  if (!Array.isArray(arr)) return res.status(400).json({ error: { message: 'Body must be {profiles: [...]}.' } });
  try {
    const clean = sanitizeVoiceProfiles(arr);
    writeJsonFile(VOICES_FILE(), clean);
    res.json({ ok: true, count: clean.length });
  } catch (err) { res.status(500).json({ error: { message: err.message } }); }
});

// ──────────────────────────────────────────────
// /api/recover-history — rebuild minimal history entries from the .md summary
// files and audio files on disk, for users whose history.json silently fell
// behind (e.g. because of the pre-0.6.1 1 MB JSON-body limit that rejected
// large POSTs). Returns the list of recovered entries so the client can merge
// them into its current history.
//
// What we can recover from a markdown file:
//   - title (from the first "# " line)
//   - summary text
//   - key_points, issues, decisions, next_steps (parsed from the section bodies)
//   - transcript (everything after "## Full Transcript")
//   - duration (parsed from the "> Duration: mm:ss · date" line)
//   - date (parsed from the same line)
//   - recording_id (matched against files in recordings/ by filename minus .md)
//
// What's gone for good:
//   - segment-level timestamps (diarization shape isn't in the .md)
//   - chat_history with the meeting
//   - cost data
//   - attachments
//   - speaker quote-IDs
//
// That's an acceptable loss to get the entries back into the sidebar.
// ──────────────────────────────────────────────
function parseMarkdownSummary(md, filename) {
  // Strip the .md extension; recordings on disk share this base name on 0.5.5+.
  const baseName = filename.replace(/\.md$/, '');

  // Title from the first "# " heading. Fallback to filename without date prefix.
  const titleMatch = md.match(/^# (.+)$/m);
  const fileTitle = baseName.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/-/g, ' ');
  const title = titleMatch ? titleMatch[1].trim() : (fileTitle || 'Recovered Meeting');

  // "> Duration: 12:34 · May 22, 2026" — duration and a human date stamp.
  const metaMatch = md.match(/^>\s*Duration:\s*(\d+):(\d+)\s*·\s*(.+)$/m);
  let duration = 0;
  let dateIso = null;
  if (metaMatch) {
    duration = parseInt(metaMatch[1], 10) * 60 + parseInt(metaMatch[2], 10);
    const dateStr = metaMatch[3].trim();
    const d = new Date(dateStr);
    if (!isNaN(d)) dateIso = d.toISOString();
  }
  // Fall back to the date in the filename if the meta line didn't parse cleanly.
  if (!dateIso) {
    const ymd = baseName.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd) {
      dateIso = new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T12:00:00`).toISOString();
    } else {
      dateIso = new Date().toISOString();
    }
  }

  // Helper to grab the body of a "## <heading>" section up to the next "## " or "---".
  const sectionBody = (heading) => {
    const re = new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s+|^---|\\Z)`, 'm');
    const m = md.match(re);
    return m ? m[1].trim() : '';
  };

  const summaryText = sectionBody('Summary');

  // Generic list parser — handles numbered ("1. text"), bulleted ("- text"),
  // checkbox ("- [ ] text"), and the issues format ("- ✅ **RESOLVED** — text").
  const parseList = (body) => {
    if (!body) return [];
    const lines = body.split(/\r?\n/);
    const items = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let m;
      // Issues: "- ✅ **RESOLVED** — text" or "- 🔴 **UNRESOLVED** — text"
      m = trimmed.match(/^-\s*[✅🔴]\s*\*\*(RESOLVED|UNRESOLVED)\*\*\s*[—-]\s*(.+)$/i);
      if (m) {
        items.push({ text: m[2].trim(), status: m[1].toLowerCase() });
        continue;
      }
      // Checkbox: "- [ ] text" or "- [x] text"
      m = trimmed.match(/^-\s*\[[ xX]\]\s*(.+)$/);
      if (m) { items.push({ text: m[1].trim() }); continue; }
      // Bullet: "- text"
      m = trimmed.match(/^-\s*(.+)$/);
      if (m) { items.push({ text: m[1].trim() }); continue; }
      // Numbered: "1. text"
      m = trimmed.match(/^\d+\.\s*(.+)$/);
      if (m) { items.push({ text: m[1].trim() }); continue; }
    }
    return items;
  };

  // Transcript: everything after the "## Full Transcript" line.
  let transcript = '';
  const transcriptMatch = md.match(/## Full Transcript\s*$([\s\S]*)/m);
  if (transcriptMatch) {
    transcript = transcriptMatch[1].trim();
  }

  return {
    baseName,
    title,
    duration,
    dateIso,
    summary: {
      title,
      summary: summaryText,
      key_points: parseList(sectionBody('Key Points')),
      issues:     parseList(sectionBody('Issues')),
      decisions:  parseList(sectionBody('Decisions')),
      next_steps: parseList(sectionBody('Next Steps')),
    },
    transcript,
  };
}

app.get('/api/recover-history', (_req, res) => {
  try {
    ensureSummariesDir();
    ensureRecordingsDir();
    const summaryFiles = readdirSync(SUMMARIES_DIR())
      .filter((f) => !f.startsWith('.') && f.endsWith('.md'));
    const recordingsByBase = new Map();
    for (const f of readdirSync(RECORDINGS_DIR())) {
      if (f.startsWith('.')) continue;
      const base = f.replace(/\.[^.]+$/, '');
      const ext = extname(f).replace('.', '') || 'bin';
      recordingsByBase.set(base, { id: base, ext });
    }

    const existing = readJsonFile(HISTORY_FILE(), []);
    const existingFilenames = new Set(existing.map((e) => e?.summary_filename).filter(Boolean));
    const existingRecordingIds = new Set(existing.map((e) => e?.recording_id).filter(Boolean));

    const recovered = [];
    let stableId = Date.now();
    for (const f of summaryFiles) {
      if (existingFilenames.has(f)) continue;  // already in history — skip
      try {
        const md = readFileSync(join(SUMMARIES_DIR(), f), 'utf8');
        const parsed = parseMarkdownSummary(md, f);
        // Match recording by same base name (0.5.5+ filename pairing). If the
        // recording is already referenced by another history entry, skip the
        // link to avoid double-counting.
        const rec = recordingsByBase.get(parsed.baseName);
        const recordingId  = rec && !existingRecordingIds.has(rec.id) ? rec.id : null;
        const recordingExt = rec && !existingRecordingIds.has(rec.id) ? rec.ext : null;
        recovered.push({
          id: String(stableId++),
          title: parsed.title,
          date: parsed.dateIso,
          duration: parsed.duration,
          lang: 'el-GR',  // best guess; the .md doesn't capture this
          summary: parsed.summary,
          transcript: parsed.transcript,
          segments: null,
          diarization: null,
          recording_id: recordingId,
          recording_ext: recordingExt,
          summary_filename: f,
          cost: null,
          attachments: [],
          recovered: true,
        });
      } catch (err) {
        console.warn(`Could not parse ${f}:`, err.message);
      }
    }

    // Also pick up audio-only recordings (no matching .md) so 0.6.0 "Keep
    // Audio Only" sessions can be recovered too.
    for (const [base, rec] of recordingsByBase) {
      if (existingRecordingIds.has(rec.id)) continue;
      if (summaryFiles.some((f) => f.replace(/\.md$/, '') === base)) continue;
      // Try to parse a date out of the filename ("audio-yyyy-mm-dd-..." or "yyyy-mm-dd-...").
      const ymd = base.match(/(\d{4})-(\d{2})-(\d{2})/);
      const dateIso = ymd
        ? new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T12:00:00`).toISOString()
        : new Date().toISOString();
      recovered.push({
        id: String(stableId++),
        title: `Audio ${base}`,
        date: dateIso,
        duration: 0,
        lang: 'el-GR',
        summary: null,
        transcript: null,
        segments: null,
        diarization: null,
        recording_id: rec.id,
        recording_ext: rec.ext,
        summary_filename: null,
        cost: null,
        attachments: [],
        audio_only: true,
        recovered: true,
      });
    }

    // Newest first.
    recovered.sort((a, b) => new Date(b.date) - new Date(a.date));
    res.json({ recovered, existingCount: existing.length });
  } catch (err) {
    console.error('recover-history error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});
app.post('/api/folders', express.json(), (req, res) => {
  const arr = req.body?.folders;
  if (!Array.isArray(arr)) {
    return res.status(400).json({ error: { message: 'Body must be {folders: [...]}.'} });
  }
  try { writeJsonFile(FOLDERS_FILE(), arr); res.json({ ok: true, count: arr.length }); }
  catch (err) { res.status(500).json({ error: { message: err.message } }); }
});

// ──────────────────────────────────────────────
// /api/recordings/:id/rename — rename a saved recording (and optionally
// transcode it to MP3 if ffmpeg is available on the system PATH). Used by the
// client right after saveToHistory: we then know the meeting's title-derived
// slug, so we replace the throw-away "r<ts>_<rand>" filename with one that
// matches the auto-saved markdown summary (yyyy-mm-dd-title.<ext>).
// Body: { newId: string, convertToMp3: bool }
// ──────────────────────────────────────────────
let _ffmpegPath = undefined;  // undefined=not probed yet, ""=missing, "..."=found
function detectFfmpeg() {
  if (_ffmpegPath !== undefined) return _ffmpegPath || null;
  try {
    const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8' });
    if (probe.status === 0) {
      _ffmpegPath = probe.stdout.split(/\r?\n/)[0].trim();
    } else {
      _ffmpegPath = '';
    }
  } catch { _ffmpegPath = ''; }
  return _ffmpegPath || null;
}

// Rename target that never clobbers a different file: when `newId` is taken by
// anything other than `oldFile`, append a short random suffix (kept within the
// 64-char id limit). Callers return the final id so the client can store it.
function freeRenameId(newId, oldFile, findFile) {
  let candidate = newId;
  for (let i = 0; i < 20; i++) {
    const hit = findFile(candidate);
    if (!hit || sameName(resolve(hit), resolve(oldFile))) return candidate;
    candidate = `${newId.slice(0, 57)}-${randomBytes(3).toString('hex')}`;
  }
  throw new Error('Could not find a free file name for the rename.');
}

app.post('/api/recordings/:id/rename', express.json(), (req, res) => {
  const id = String(req.params.id || '');
  const { newId, convertToMp3 } = req.body || {};
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid recording id.' } });
  }
  if (!RECORDING_ID_RE.test(String(newId || ''))) {
    return res.status(400).json({ error: { message: 'Invalid new recording id.' } });
  }
  const oldFile = findRecordingFile(id);
  if (!oldFile) return res.status(404).json({ error: { message: 'Recording not found.' } });

  const oldExt = extname(oldFile).replace('.', '') || 'webm';
  const ffmpeg = convertToMp3 ? detectFfmpeg() : null;

  try {
    ensureRecordingsDir();
    // Another meeting may already own this name (two meetings with the same
    // date+title): never delete it, pick a unique id instead.
    const finalId = freeRenameId(String(newId), oldFile, findRecordingFile);

    const mp3Dest = join(RECORDINGS_DIR(), `${finalId}.mp3`);
    if (ffmpeg && !sameName(resolve(mp3Dest), resolve(oldFile))) {
      // Transcode to MP3. -y is safe: finalId is free by construction. -vn drops
      // any video stream (recordings are audio-only but defensive); 64k mono is plenty
      // for speech and keeps file size small. -loglevel error suppresses
      // the ffmpeg banner spam in our server logs.
      const dest = mp3Dest;
      const r = spawnSync(ffmpeg, [
        '-y', '-loglevel', 'error',
        '-i', oldFile,
        '-vn', '-ac', '1', '-ar', '22050', '-b:a', '64k',
        dest,
      ], { stdio: 'pipe' });
      if (r.status === 0) {
        try { unlinkSync(oldFile); } catch {}
        return res.json({ id: finalId, ext: 'mp3', converted: true });
      }
      try { unlinkSync(dest); } catch {}  // drop a partial ffmpeg output
      console.warn('ffmpeg conversion failed; falling back to rename. stderr:', r.stderr?.toString().slice(0, 500));
    }

    // Plain rename — preserve the original extension.
    const dest = join(RECORDINGS_DIR(), `${finalId}.${oldExt}`);
    renameSync(oldFile, dest);
    res.json({ id: finalId, ext: oldExt, converted: false, ffmpegAvailable: Boolean(detectFfmpeg()) });
  } catch (err) {
    console.error('rename error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/videos — screen/meeting video, stored under <dataDir>/videos/<id>.<ext>.
// Kept apart from recordings/ because findRecordingFile matches by basename
// and a video sharing a meeting id would collide with its audio. Uploads are
// streamed to disk (never buffered: videos can run to GBs) with a 4 GB cap.
// ──────────────────────────────────────────────
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;  // 4 GB
const VIDEO_MIME_EXT = { 'video/webm': 'webm', 'video/mp4': 'mp4' };

function ensureVideosDir() {
  if (!existsSync(VIDEOS_DIR())) mkdirSync(VIDEOS_DIR(), { recursive: true, mode: 0o700 });
}

function findVideoFile(id) {
  ensureVideosDir();
  for (const f of readdirSync(VIDEOS_DIR())) {
    if (f.startsWith('.') || f.endsWith('.part')) continue;
    if (sameName(f.replace(/\.[^.]+$/, ''), id)) return join(VIDEOS_DIR(), f);
  }
  return null;
}

// MediaRecorder WebM has no duration or seek cues. When ffmpeg is on PATH,
// remux (-c copy, no re-encode) to <file>.remux.part in the background and
// rename it over the original: Range requests only ever see a complete file
// (.part names are hidden from findVideoFile). Best-effort: any failure keeps
// the original. One remux per id; a re-upload/delete cancels it.
const videoRemuxes = new Map();  // id -> { proc, done: Promise<void> }
const VIDEO_REMUX_TIMEOUT_MS = 10 * 60_000;

function remuxWebmInBackground(id, full) {
  const ffmpeg = detectFfmpeg();
  if (!ffmpeg) return false;
  let before;
  try { before = statSync(full); } catch { return false; }
  const tmp = `${full}.remux.part`;
  const drop = () => { try { unlinkSync(tmp); } catch {} };
  const proc = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-i', full, '-map', '0', '-c', 'copy', '-f', 'webm', tmp],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  proc.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d; });
  const timer = setTimeout(() => { try { proc.kill(); } catch {} }, VIDEO_REMUX_TIMEOUT_MS);
  const entry = { proc, tmp, cancelled: false };
  entry.done = new Promise((resolveDone) => {
    let finished = false;
    const finish = async (code) => {
      if (finished) return;  // 'error' and 'close' can both fire
      finished = true;
      clearTimeout(timer);
      try {
        if (entry.cancelled) return drop();
        if (code !== 0) {
          console.warn(`video remux failed for ${id} (code ${code}); keeping original.`, stderr.slice(0, 500));
          return drop();
        }
        // Source replaced or deleted meanwhile: the newer state wins.
        let now;
        try { now = statSync(full); } catch { return drop(); }
        if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) return drop();
        try { if (!statSync(tmp).size) return drop(); } catch { return drop(); }
        // Windows refuses the rename while another process holds the file
        // without FILE_SHARE_DELETE: retry a few times, then keep the original.
        for (let attempt = 0; ; attempt++) {
          if (entry.cancelled) return drop();  // re-upload / delete / shutdown during the retry wait
          try { renameSync(tmp, full); return; } catch (err) {
            if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
              console.warn(`video remux: could not replace ${id} (${err.code}); keeping original.`);
              return drop();
            }
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      } finally {
        if (videoRemuxes.get(normName(id)) === entry) videoRemuxes.delete(normName(id));
        resolveDone();
      }
    };
    proc.on('error', () => finish(-1));
    proc.on('close', (code) => finish(code));
  });
  videoRemuxes.set(normName(id), entry);
  return true;
}

// Shutdown: stop every running remux and drop its partial output now (the
// process may exit before the async close handlers run).
function killVideoRemuxes() {
  for (const entry of videoRemuxes.values()) {
    entry.cancelled = true;
    try { entry.proc.kill(); } catch {}
    try { unlinkSync(entry.tmp); } catch {}
  }
}

// Startup: a crash or kill mid-remux leaves <id>.<ext>.remux.part behind.
function sweepRemuxParts() {
  try {
    for (const f of readdirSync(VIDEOS_DIR())) {
      if (f.endsWith('.remux.part')) { try { unlinkSync(join(VIDEOS_DIR(), f)); } catch {} }
    }
  } catch { /* no videos dir yet */ }
}

async function waitVideoRemux(id, timeoutMs) {
  const entry = videoRemuxes.get(normName(id));
  if (entry) await Promise.race([entry.done, new Promise((r) => setTimeout(r, timeoutMs))]);
}

async function cancelVideoRemux(id) {
  const entry = videoRemuxes.get(normName(id));
  if (!entry) return;
  entry.cancelled = true;
  try { entry.proc.kill(); } catch {}
  await entry.done;
}

app.get('/api/videos', (_req, res) => {
  try {
    ensureVideosDir();
    const videos = readdirSync(VIDEOS_DIR())
      .filter((f) => !f.startsWith('.') && !f.endsWith('.part'))
      .map((f) => {
        const st = statSync(join(VIDEOS_DIR(), f));
        return { id: f.replace(/\.[^.]+$/, ''), ext: extname(f).replace('.', '') || 'bin', size: st.size, mtime: st.mtimeMs };
      });
    res.json({ videos });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

app.get('/api/videos/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid video id.' } });
  }
  const full = findVideoFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Video not found.' } });
  const ext = extname(full).replace('.', '');
  const mime = Object.entries(VIDEO_MIME_EXT).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';
  sendMediaFile(res, full, mime);
});

app.post('/api/videos/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid video id.' } });
  }
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = VIDEO_MIME_EXT[mime];
  if (!ext) {
    return res.status(400).json({ error: { message: `Unsupported video type "${mime}". Use video/webm or video/mp4.` } });
  }
  const tooLarge = () => res.status(413).set('Connection', 'close').json({ error: { message: 'Video exceeds 4 GB limit.' } });
  if (Number(req.headers['content-length'] || 0) > MAX_VIDEO_BYTES) return tooLarge();

  let part = null;
  try {
    ensureVideosDir();
    part = join(VIDEOS_DIR(), `${id}.${ext}.part`);
    let size = 0;
    let overLimit = false;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > MAX_VIDEO_BYTES) { overLimit = true; return cb(new Error('Video exceeds 4 GB limit.')); }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, counter, createWriteStream(part, { mode: 0o600 }));
    } catch (err) {
      try { unlinkSync(part); } catch {}
      if (overLimit) return tooLarge();
      throw err;
    }
    if (size === 0) {
      try { unlinkSync(part); } catch {}
      return res.status(400).json({ error: { message: 'Empty upload.' } });
    }
    // Replace any prior video under this id (possibly with another extension).
    // A remux still reading the prior file would hold it open on Windows.
    await cancelVideoRemux(id);
    const prior = findVideoFile(id);
    if (prior) unlinkSync(prior);
    const dest = join(VIDEOS_DIR(), `${id}.${ext}`);
    renameSync(part, dest);
    const remux = ext === 'webm' ? remuxWebmInBackground(id, dest) : false;
    res.json({ id, ext, size, remux });
  } catch (err) {
    console.error('video write error:', err);
    if (part) { try { unlinkSync(part); } catch {} }
    if (!res.headersSent) res.status(500).json({ error: { message: err.message } });
  }
});

app.delete('/api/videos/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid video id.' } });
  }
  await cancelVideoRemux(id);
  const full = findVideoFile(id);
  if (!full) return res.status(404).json({ error: { message: 'Video not found.' } });
  try {
    unlinkSync(full);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: { message: err.message } });
  }
});

app.post('/api/videos/:id/rename', express.json(), async (req, res) => {
  const id = String(req.params.id || '');
  const newId = String(req.body?.newId || '');
  if (!RECORDING_ID_RE.test(id)) {
    return res.status(400).json({ error: { message: 'Invalid video id.' } });
  }
  if (!RECORDING_ID_RE.test(newId)) {
    return res.status(400).json({ error: { message: 'Invalid new video id.' } });
  }
  // Let a running remux finish (it holds the file open on Windows); give up on it after 60 s.
  await waitVideoRemux(id, 60_000);
  await cancelVideoRemux(id);
  const oldFile = findVideoFile(id);
  if (!oldFile) return res.status(404).json({ error: { message: 'Video not found.' } });
  const ext = extname(oldFile).replace('.', '') || 'webm';
  try {
    const finalId = freeRenameId(newId, oldFile, findVideoFile);
    renameSync(oldFile, join(VIDEOS_DIR(), `${finalId}.${ext}`));
    res.json({ id: finalId, ext });
  } catch (err) {
    console.error('video rename error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/models — Whisper + local-LLM catalog, installed-state scan, and an
// opt-in LLM download (never automatic; one at a time).
//
// Layout under <dataDir>/models/:
//   whisper/   faster-whisper download root (HF cache layout, filled by the sidecar on first use)
//   llm/       *.gguf files; anything dropped in here shows up in the catalog
// The bundle (Electron install) ships a small Whisper and a 3B GGUF; its
// location comes from startServer({bundleLlmPath, bundleModelsDir}), falling
// back to env LLM_MODEL_PATH / WHISPER_MODEL_PATH, then ./whisper-bundle/models.
// ──────────────────────────────────────────────
let bundleLlmPath = '';
let bundleModelsDir = '';

function bundledLlmFile() {
  const p = bundleLlmPath || process.env.LLM_MODEL_PATH || '';
  if (p) return p;
  const dev = join(__dirname, 'whisper-bundle', 'models', 'qwen2.5-3b-instruct', 'qwen2.5-3b-instruct-q4_k_m.gguf');
  return existsSync(dev) ? dev : '';
}

function bundledModelsRoot() {
  if (bundleModelsDir) return bundleModelsDir;
  const wp = process.env.WHISPER_MODEL_PATH || '';
  if (wp) return dirname(wp);
  const dev = join(__dirname, 'whisper-bundle', 'models');
  return existsSync(dev) ? dev : '';
}

const WHISPER_CATALOG = [
  { id: 'small',          label: 'Small (bundled, fastest)',        approx_mb: 480,  recommended: false, hf: ['faster-whisper-small'] },
  { id: 'medium',         label: 'Medium',                          approx_mb: 1500, recommended: false, hf: ['faster-whisper-medium'] },
  { id: 'large-v3',       label: 'Large v3 (best accuracy, GPU)',   approx_mb: 3000, recommended: false,  hf: ['faster-whisper-large-v3'] },
  { id: 'large-v3-turbo', label: 'Large v3 Turbo (fast, good Greek)', approx_mb: 1600, recommended: true, hf: ['faster-whisper-large-v3-turbo', 'faster-whisper-large-v3-turbo-ct2'] },
];

const LLM_CATALOG = [
  {
    id: 'qwen2.5-14b-instruct-q4_k_m', label: 'Qwen2.5 14B Instruct (Q4_K_M, best quality)',
    file: 'Qwen2.5-14B-Instruct-Q4_K_M.gguf', approx_mb: 8988, recommended: true,
    url: 'https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf',
  },
  {
    id: 'qwen2.5-7b-instruct-q4_k_m', label: 'Qwen2.5 7B Instruct (Q4_K_M, balanced)',
    file: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf', approx_mb: 4683, recommended: false,
    url: 'https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf',
  },
];

function LLM_MODELS_DIR() { return join(MODELS_DIR(), 'llm'); }
function WHISPER_MODELS_DIR() { return join(MODELS_DIR(), 'whisper'); }

function whisperModelInstalled(entry) {
  if (entry.id === 'small') {
    const root = bundledModelsRoot();
    if (root && existsSync(join(root, 'faster-whisper-small', 'model.bin'))) return true;
  }
  try {
    for (const d of readdirSync(WHISPER_MODELS_DIR())) {
      if (!d.startsWith('models--') || !entry.hf.some((h) => d.endsWith(`--${h}`))) continue;
      const snaps = join(WHISPER_MODELS_DIR(), d, 'snapshots');
      if (existsSync(snaps) && readdirSync(snaps).length > 0) return true;
    }
  } catch {}
  return false;
}

// *.gguf files in the user models dir (excluding half-downloaded .part files).
function listInstalledGguf() {
  try {
    return readdirSync(LLM_MODELS_DIR())
      .filter((f) => f.toLowerCase().endsWith('.gguf') && !f.startsWith('.'))
      .map((f) => {
        const path = join(LLM_MODELS_DIR(), f);
        const st = statSync(path);
        return { file: f, path, size: st.size, mtime: st.mtimeMs };
      });
  } catch { return []; }
}

// Explicit setting wins; '' = auto = newest installed model in the llm dir,
// else the bundled 3B. Returns '' when nothing is available (the sidecar then
// falls back to its own LLM_MODEL_PATH env and reports a clear error).
function resolveLlmModelPath(s) {
  const explicit = (s.llm_model_path || '').trim();
  if (explicit && !isUncPath(explicit) && existsSync(explicit)) return explicit;
  const newest = listInstalledGguf().sort((a, b) => b.mtime - a.mtime)[0];
  if (newest) return newest.path;
  const bundled = bundledLlmFile();
  return bundled && existsSync(bundled) ? bundled : '';
}

// Folders the sidecar may load a GGUF from: the user models dir, the bundle's
// model folder and the folder of an explicitly chosen settings path.
function llmModelRoots(s = readSettings()) {
  const roots = [LLM_MODELS_DIR()];
  const bundled = bundledLlmFile();
  if (bundled) roots.push(dirname(bundled));
  const explicit = (s.llm_model_path || '').trim();
  if (explicit && !isUncPath(explicit)) roots.push(dirname(explicit));
  return roots;
}

// Environment for a sidecar spawned by us or by Electron: the shared token,
// the Whisper download root and the allowed LLM roots (validated sidecar-side).
export function sidecarEnv() {
  return {
    LEXEES_SIDECAR_TOKEN: SIDECAR_TOKEN,
    LEXEES_MODELS_DIR: WHISPER_MODELS_DIR(),
    LEXEES_LLM_ROOTS: llmModelRoots().join(delimiter),
  };
}

// 'auto' is resolved by the sidecar: large-v3-turbo on a CUDA GPU (falling back
// to the bundled small model if it can't be loaded), the bundled small model on CPU.
function resolveWhisperModel(s) {
  return (s.whisper_model || 'auto').trim() || 'auto';
}

app.get('/api/models', (_req, res) => {
  try {
    const s = readSettings();
    const installed = listInstalledGguf();
    const byFile = new Map(installed.map((m) => [m.file, m]));
    const catalogFiles = new Set(LLM_CATALOG.map((m) => m.file));

    const llm = LLM_CATALOG.map((m) => {
      const hit = byFile.get(m.file);
      return { id: m.id, label: m.label, file: m.file, url: m.url, approx_mb: m.approx_mb,
               installed: Boolean(hit), path: hit ? hit.path : null, recommended: m.recommended };
    });
    const bundled = bundledLlmFile();
    if (bundled) {
      llm.push({ id: 'bundled-3b', label: 'Qwen2.5 3B Instruct (bundled, fast, weak Greek)', file: basename(bundled),
                 url: null, approx_mb: 2000, installed: existsSync(bundled), path: existsSync(bundled) ? bundled : null,
                 recommended: false });
    }
    for (const m of installed) {
      if (catalogFiles.has(m.file) || (bundled && resolve(m.path) === resolve(bundled))) continue;
      llm.push({ id: m.file, label: m.file, file: m.file, url: null, approx_mb: Math.round(m.size / 1048576),
                 installed: true, path: m.path, recommended: false });
    }

    res.json({
      models_dir: MODELS_DIR(),
      whisper: WHISPER_CATALOG.map((m) => ({ id: m.id, label: m.label, installed: whisperModelInstalled(m),
                                              approx_mb: m.approx_mb, recommended: m.recommended })),
      llm,
      active: { whisper_model: resolveWhisperModel(s), llm_model_path_resolved: resolveLlmModelPath(s) || null },
    });
  } catch (err) {
    console.error('models list error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// In-memory progress for the single active LLM download.
const download = { id: null, state: 'idle', received: 0, total: 0, error: null, controller: null, part: null };

function downloadStatus() {
  return { id: download.id, state: download.state, received: download.received, total: download.total, error: download.error };
}

async function runLlmDownload(entry, dest) {
  const part = `${dest}.part`;
  const controller = new AbortController();
  Object.assign(download, { id: entry.id, state: 'downloading', received: 0, total: 0, error: null, controller, part });
  try {
    mkdirSync(LLM_MODELS_DIR(), { recursive: true });
    // Resume a previous partial download when the server honours Range.
    let offset = existsSync(part) ? statSync(part).size : 0;
    const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};
    let resp = await fetch(entry.url, { headers, redirect: 'follow', signal: controller.signal });
    if (resp.status === 416) {            // .part is stale/complete-but-unrenamed: start over
      try { unlinkSync(part); } catch {}
      offset = 0;
      resp = await fetch(entry.url, { redirect: 'follow', signal: controller.signal });
    }
    if (!resp.ok || !resp.body) throw new Error(`Download failed: HTTP ${resp.status}`);
    const resumed = resp.status === 206 && offset > 0;
    if (!resumed) offset = 0;
    const len = Number(resp.headers.get('content-length') || 0);
    download.total = len ? len + offset : 0;
    download.received = offset;

    const counter = new Transform({
      transform(chunk, _enc, cb) { download.received += chunk.length; cb(null, chunk); },
    });
    await pipeline(Readable.fromWeb(resp.body), counter,
                   createWriteStream(part, { flags: resumed ? 'a' : 'w', mode: 0o600 }),
                   { signal: controller.signal });

    if (download.total && download.received !== download.total) {
      throw new Error(`Incomplete download (${download.received} of ${download.total} bytes).`);
    }
    if (download.state === 'cancelling') return;   // finally discards the .part
    if (existsSync(dest)) unlinkSync(dest);
    renameSync(part, dest);
    download.state = 'done';
  } catch (err) {
    if (download.controller === controller && download.state === 'downloading') {
      // Real failure (not a user cancel). Keep the .part so a retry can resume.
      download.state = 'error';
      download.error = err?.cause?.message || err.message;
      console.error('model download error:', err);
    }
  } finally {
    if (download.controller === controller) {
      if (download.state === 'cancelling') {
        // The pipeline has settled, so the write stream no longer holds the
        // .part (Windows); retry once in case the handle closes a beat later.
        const rm = () => { try { if (existsSync(part)) unlinkSync(part); return true; } catch { return false; } };
        if (!rm()) setTimeout(rm, 1000);
        Object.assign(download, { id: null, state: 'idle', received: 0, total: 0, error: null, part: null });
      }
      download.controller = null;
    }
  }
}

app.post('/api/models/download', express.json(), (req, res) => {
  const { kind, id } = req.body || {};
  if (kind !== 'llm') {
    return res.status(400).json({ error: { message: 'Only kind "llm" can be downloaded here (Whisper models download on first use).' } });
  }
  const entry = LLM_CATALOG.find((m) => m.id === id);
  if (!entry) return res.status(404).json({ error: { message: `Unknown or non-downloadable model "${id}".` } });
  if (download.state === 'downloading') {
    return res.status(409).json({ error: { message: `A download is already running (${download.id}).` } });
  }
  if (download.state === 'cancelling') {
    return res.status(409).json({ error: { message: 'The previous download is still being cancelled; try again in a moment.' } });
  }
  const dest = join(LLM_MODELS_DIR(), entry.file);
  if (existsSync(dest)) {
    // Already installed: report done instead of re-fetching gigabytes.
    Object.assign(download, { id: entry.id, state: 'done', received: statSync(dest).size, total: statSync(dest).size, error: null });
    return res.status(202).json({ ok: true, id: entry.id });
  }
  runLlmDownload(entry, dest);   // fire and forget; progress via GET
  res.status(202).json({ ok: true, id: entry.id });
});

app.get('/api/models/download', (_req, res) => {
  res.json(downloadStatus());
});

app.delete('/api/models/download', (_req, res) => {
  if (download.state === 'downloading' && download.controller) {
    // Stay 'cancelling' until runLlmDownload's pipeline settles; it then
    // deletes the .part and resets to idle. New starts get 409 meanwhile.
    download.state = 'cancelling';
    download.controller.abort();
  } else if (download.state !== 'cancelling') {
    Object.assign(download, { id: null, state: 'idle', received: 0, total: 0, error: null, controller: null, part: null });
  }
  res.json({ ok: true, state: download.state });
});

// ──────────────────────────────────────────────
// Whisper transcription proxy
// Dispatches to either the local faster-whisper server or OpenAI Whisper,
// based on X-Engine header (set by the client from settings.transcription_engine).
//
// IMPORTANT — about "Failed to fetch"
// -----------------------------------
// Before 0.6.2, when the upstream (local Python server or OpenAI) was
// unreachable, this handler used to do:
//
//     const upstream = transport.request(..., handler);
//     upstream.on('error', (err) => { res.status(502).json({...}); });
//     req.pipe(upstream);
//
// That has a fatal race: if upstream errors immediately (ECONNREFUSED), the
// destroyed socket tears down BEFORE req.pipe(upstream) has finished
// consuming the multipart upload — meanwhile the client is still in the
// middle of streaming megabytes of audio. The server tries to write a 502
// response onto a half-broken connection, the OS resets the TCP socket
// mid-upload, and the browser's fetch() rejects with `TypeError: Failed to
// fetch`. The user sees a useless error and has no idea what's wrong.
//
// The fix is: before piping ANY body upstream, probe the upstream port
// first. If it isn't reachable, drain the client's upload (so the connection
// closes cleanly from the client's POV) and then send a proper 502 with a
// human-readable message. The probe takes ~5 ms on localhost when the port
// is open, which is well within the noise of an audio upload.
// ──────────────────────────────────────────────

// Discard the rest of the request body, then send a JSON response. Used when
// we know upstream is unreachable but the client is still uploading — without
// this drain, the client sees a TCP reset and fetch() rejects with "Failed to
// fetch" instead of a proper HTTP error.
function drainRequestThenRespond(req, res, status, body) {
  if (res.headersSent) return;  // belt-and-braces — caller already responded
  let responded = false;
  const send = () => {
    if (responded || res.headersSent) return;
    responded = true;
    res.status(status).json(body);
  };
  if (req.complete) return send();
  req.on('data', () => {});  // consume and throw away
  req.on('end',   send);
  req.on('error', send);
  req.on('close', send);
  // Safety net: if the client hangs without ever closing the upload, don't
  // leave the response pending forever. 60 s is generous for an audio
  // upload over localhost.
  setTimeout(send, 60_000);
}

// ──────────────────────────────────────────────
// /api/whisper/health — lightweight health/capability probe.
// GETs the bundled server's /v1/health (which doesn't load the model) and
// proxies the JSON back. The renderer uses this to:
//   - Show whether the local engine is reachable right now.
//   - Render the "Diarize" toggle as enabled vs greyed out, based on whether
//     pyannote.audio is actually importable in the running server.
//   - Surface "GPU available" / "running on CPU" in Settings.
// If the local server isn't running, we don't auto-start it here — that's a
// design call: a health probe shouldn't have side effects. Returns 503 if
// the port is closed; the renderer can interpret that as "local not active".
// ──────────────────────────────────────────────
app.get('/api/whisper/health', async (_req, res) => {
  const reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
  if (!reachable) {
    return res.status(503).json({
      ok: false,
      reachable: false,
      message: 'Local Whisper server not currently listening.',
    });
  }
  const transport = WHISPER_HOST === 'localhost' || WHISPER_HOST === '127.0.0.1' ? http : https;
  const upstream = transport.request(
    { hostname: WHISPER_HOST, port: WHISPER_PORT, path: '/v1/health', method: 'GET',
      headers: { 'X-Lexees-Token': SIDECAR_TOKEN } },
    (upstreamRes) => {
      let body = '';
      upstreamRes.setEncoding('utf8');
      upstreamRes.on('data', (chunk) => { body += chunk; });
      upstreamRes.on('end', () => {
        res.status(upstreamRes.statusCode || 200);
        // Pass through whatever the server returned, plus the `reachable`
        // flag for renderer convenience.
        try {
          const parsed = JSON.parse(body || '{}');
          // The sidecar only knows its env-configured LLM; fold in the model
          // the server would actually pick from settings / the models dir.
          if (parsed.llm && typeof parsed.llm === 'object') {
            const resolved = resolveLlmModelPath(readSettings());
            if (resolved) {
              parsed.llm.available = Boolean(parsed.llm.available || parsed.llm.llama_cpp_installed);
              if (!parsed.llm.loaded) parsed.llm.model_path = resolved;
            }
          }
          res.json({ ok: true, reachable: true, ...parsed });
        } catch {
          res.json({ ok: true, reachable: true, raw: body });
        }
      });
    },
  );
  upstream.on('error', (err) => {
    res.status(502).json({ ok: false, reachable: false, error: { message: err.message } });
  });
  upstream.end();
});

app.post('/api/whisper', async (req, res) => {
  const engine = (req.headers['x-engine'] || '').toString().toLowerCase();
  const s = readSettings();
  const useOpenAI = engine === 'openai' || (engine === '' && s.transcription_engine === 'openai');

  if (useOpenAI) {
    if (!s.openai_key) {
      return drainRequestThenRespond(req, res, 400, {
        error: { message: 'OpenAI API key not set. Add it in Settings.' },
      });
    }
    const headers = {
      'Content-Type':  req.headers['content-type'],
      'Authorization': `Bearer ${s.openai_key}`,
    };
    if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
    const upstream = https.request(
      { hostname: 'api.openai.com', port: 443, path: '/v1/audio/transcriptions', method: 'POST', headers },
      (upstreamRes) => { res.status(upstreamRes.statusCode); upstreamRes.pipe(res); }
    );
    let upstreamErrored = false;
    upstream.on('error', (err) => {
      upstreamErrored = true;
      console.error('OpenAI Whisper proxy error:', err);
      req.unpipe(upstream);
      drainRequestThenRespond(req, res, 502, {
        error: { message: `OpenAI Whisper unreachable: ${err.message}.` },
      });
    });
    req.pipe(upstream);
    return;
  }

  // Local faster-whisper / whisperx server.
  //
  // Pre-flight: probe the port first. If it isn't open AND we have a
  // bundled-Whisper start callback (Electron production with the 0.8.0+
  // bundle installed), trigger it and wait. This is the "auto-start on
  // demand" path — the user can switch from OpenAI to Local in Settings,
  // hit transcribe, and the bundled server spins up automatically without
  // them having to restart the app.
  let reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
  let startupDiagnostic = null;  // populated when the spawn timed out
  if (!reachable && embeddedEnsureWhisperReady) {
    try {
      console.log('[whisper-proxy] Local engine requested but server not running — invoking ensureWhisperReady.');
      const result = await embeddedEnsureWhisperReady();
      if (result === true) {
        reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
      } else if (result && result.ok === false) {
        // Spawn happened but the server didn't reach a listening state within
        // the timeout. Carry the log diagnostics into the 502.
        startupDiagnostic = result;
      } else {
        console.log('[whisper-proxy] ensureWhisperReady returned false/null (no bundle installed).');
      }
    } catch (e) {
      console.warn('[whisper-proxy] ensureWhisperReady threw:', e?.message || e);
    }
  }

  if (!reachable) {
    // Either we couldn't auto-start (no bundle, dev mode, or startup failed)
    // or the user has the local engine selected but is running an installer
    // without the bundle. Either way, return the actionable 502.
    let message;
    if (startupDiagnostic) {
      // Bundled server was spawned but never reached the listening state.
      // Include the Python log tail so the user can see why without having
      // to dig through %APPDATA%.
      const tailExcerpt = String(startupDiagnostic.tail || "").trim();
      message =
        `Local Whisper server failed to start within the timeout. ` +
        `This usually means the bundled Python process crashed or PyTorch's first-launch ` +
        `CUDA initialization is exceptionally slow on this machine.\n\n` +
        `Last lines from whisper.log (full log: ${startupDiagnostic.logPath}, ${startupDiagnostic.logSize} bytes):\n` +
        `─────────\n${tailExcerpt || '(empty — the process may have failed to spawn at all; verify whisper-bundle\\python\\python.exe exists in the install directory)'}\n─────────\n\n` +
        `If this is the first transcribe after install, try once more — CUDA libraries get cached after the first load. ` +
        `If it keeps failing, open Settings → Transcription engine and switch to "OpenAI" as a workaround while you investigate.`;
    } else if (embeddedEnsureWhisperReady) {
      message =
        `Local Whisper server failed to start. Check the log file at ` +
        `%APPDATA%\\Lexees.ai\\logs\\whisper.log for Python stderr. ` +
        `If the bundled local server isn't installed (you have the OpenAI-only build), ` +
        `open Settings → Transcription engine and switch to "OpenAI", or reinstall with the full build.`;
    } else {
      message =
        `Local Whisper server is not running at ${WHISPER_HOST}:${WHISPER_PORT}. ` +
        `Either start whisper_server.py from the Lexees install directory ` +
        `(needs Python 3.10+ with faster-whisper installed), or open Settings ` +
        `→ Transcription engine and switch to "OpenAI".`;
    }
    return drainRequestThenRespond(req, res, 502, { error: { message } });
  }

  const headers = { 'Content-Type': req.headers['content-type'] };
  if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
  // Pass through the diarize header(s) and HF token for the local server.
  // The gpu header can come either from the client (explicit per-request override)
  // or from persisted settings — whichever is set wins.
  if (req.headers['x-diarize']) headers['x-diarize'] = req.headers['x-diarize'];
  const gpuHdr = req.headers['x-diarize-gpu'];
  if (gpuHdr)                headers['x-diarize-gpu'] = gpuHdr;
  else if (s.diarize_gpu)    headers['x-diarize-gpu'] = 'true';
  if (s.hf_token)            headers['x-hf-token']    = s.hf_token;
  // Model choice is per request: the sidecar caches one WhisperModel and
  // downloads non-bundled ones into <dataDir>/models/whisper on first use.
  // The download root is fixed by the sidecar's LEXEES_MODELS_DIR env.
  headers['X-Whisper-Model'] = resolveWhisperModel(s);
  headers['X-Lexees-Token']  = SIDECAR_TOKEN;

  const transport = WHISPER_HOST === 'localhost' || WHISPER_HOST === '127.0.0.1' ? http : https;
  const upstream = transport.request(
    { hostname: WHISPER_HOST, port: WHISPER_PORT, path: '/v1/audio/transcriptions', method: 'POST', headers },
    (upstreamRes) => { res.status(upstreamRes.statusCode); upstreamRes.pipe(res); }
  );
  upstream.on('error', (err) => {
    // The pre-flight passed but the server died mid-request. Same drain path
    // as the pre-flight branch — without it the client sees "Failed to fetch".
    console.error('Whisper proxy error:', err);
    req.unpipe(upstream);
    drainRequestThenRespond(req, res, 502, {
      error: { message: `Local Whisper server dropped the connection: ${err.message}. The Python server may have crashed mid-request — check its console for a stack trace.` },
    });
  });
  req.pipe(upstream);
});

// ──────────────────────────────────────────────
// /api/live/transcribe — live captions. One utterance (16 kHz mono PCM16 WAV)
// in, text (+ optional speaker embedding) out, always served by the local
// sidecar regardless of the engine chosen for the final transcript: the cloud
// engines are batch-only, and a live preview must not cost API money.
// The first request of a recording can be a cold start (the summary model is
// unloaded, Whisper and the voice model are loaded), so the timeout is generous.
// ──────────────────────────────────────────────
app.post('/api/live/transcribe', express.raw({ type: () => true, limit: 9 * 1024 * 1024 }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.length < 64) {
    return res.status(400).json({ error: { message: 'Send one utterance as a WAV body.' } });
  }
  let reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
  if (!reachable && embeddedEnsureWhisperReady) {
    try {
      if (await embeddedEnsureWhisperReady() === true) reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
    } catch (e) { console.warn('[live] ensureWhisperReady threw:', e?.message || e); }
  }
  if (!reachable) {
    return res.status(502).json({ error: { message: 'The local engine is not running, so live captions are unavailable.' } });
  }
  const s = readSettings();
  const headers = {
    'Content-Type':   'audio/wav',
    'Content-Length': req.body.length,
    'X-Whisper-Model': resolveWhisperModel(s),
    'X-Lexees-Token':  SIDECAR_TOKEN,
  };
  // Free-text headers are forwarded URL-encoded (Greek prompt) / as plain codes.
  const lang = String(req.headers['x-live-language'] || '');
  if (/^[A-Za-z-]{0,8}$/.test(lang)) headers['X-Live-Language'] = lang;
  const prompt = String(req.headers['x-live-prompt'] || '');
  if (/^[A-Za-z0-9%._~!*'()-]{0,2000}$/.test(prompt)) headers['X-Live-Prompt'] = prompt;
  if (req.headers['x-live-embed']) headers['X-Live-Embed'] = '1';
  if (s.hf_token) headers['X-Hf-Token'] = s.hf_token;

  const upstream = http.request(
    { hostname: WHISPER_HOST, port: WHISPER_PORT, path: '/v1/live/transcribe', method: 'POST', headers, timeout: 300_000 },
    (upRes) => { res.status(upRes.statusCode || 200); res.type('application/json'); upRes.pipe(res); },
  );
  upstream.on('timeout', () => upstream.destroy(new Error('live transcription timed out')));
  upstream.on('error', (err) => {
    if (!res.headersSent) res.status(502).json({ error: { message: `Local engine error: ${err.message}` } });
  });
  upstream.end(req.body);
});

// ──────────────────────────────────────────────
// AssemblyAI cloud transcription (+ speaker diarization)
//
// Three thin proxy routes so the API key stays server-side and no request is
// held open for the whole (possibly long) transcription:
//   POST /api/assemblyai/upload          raw audio body  -> { upload_url }
//   POST /api/assemblyai/transcripts     { upload_url, language, diarize, speakers_expected? } -> { id, warnings }
//   GET  /api/assemblyai/transcripts/:id -> { status } | { status:'completed', text, segments, language, ... }
// The renderer polls the last one. Request/response shaping lives in assemblyai.js.
// ──────────────────────────────────────────────
const AAI_HOST = 'api.assemblyai.com';
const aaiErrorMessage = (data, status) =>
  String(data?.error?.message || (typeof data?.error === 'string' ? data.error : '') || data?.message || `AssemblyAI HTTP ${status}`);

app.post('/api/assemblyai/upload', (req, res) => {
  const key = readSettings().assemblyai_key;
  if (!key) {
    return drainRequestThenRespond(req, res, 400, { error: { message: 'AssemblyAI API key not set. Add it in Settings → API keys.' } });
  }
  const headers = { authorization: key, 'Content-Type': 'application/octet-stream' };
  if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
  else headers['Transfer-Encoding'] = 'chunked';
  const upstream = https.request({ hostname: AAI_HOST, port: 443, path: '/v2/upload', method: 'POST', headers }, (upRes) => {
    let buf = '';
    upRes.setEncoding('utf8');
    upRes.on('data', (c) => { buf += c; });
    upRes.on('end', () => {
      let data = {};
      try { data = JSON.parse(buf || '{}'); } catch { /* non-JSON error page */ }
      if (upRes.statusCode >= 200 && upRes.statusCode < 300 && data.upload_url) return res.json({ upload_url: data.upload_url });
      res.status(upRes.statusCode >= 400 ? upRes.statusCode : 502).json({ error: { message: aaiErrorMessage(data, upRes.statusCode) } });
    });
  });
  upstream.on('error', (err) => {
    console.error('AssemblyAI upload error:', err);
    req.unpipe(upstream);
    drainRequestThenRespond(req, res, 502, { error: { message: `AssemblyAI unreachable: ${err.message}.` } });
  });
  req.pipe(upstream);
});

app.post('/api/assemblyai/transcripts', async (req, res) => {
  const key = readSettings().assemblyai_key;
  if (!key) return res.status(400).json({ error: { message: 'AssemblyAI API key not set. Add it in Settings → API keys.' } });
  const { upload_url: audioUrl, language, diarize, speakers_expected: speakersExpected } = req.body || {};
  if (typeof audioUrl !== 'string' || !/^https:\/\/[^/]*assemblyai\.com\//i.test(audioUrl)) {
    return res.status(400).json({ error: { message: 'upload_url must be an AssemblyAI upload URL.' } });
  }
  const warnings = [];
  let wantSpeakers = Boolean(diarize);
  let level = 0;
  try {
    // AssemblyAI rejects options a language doesn't support (e.g. speaker labels
    // or code-switching for Greek). Retry with progressively fewer options so a
    // recording is never lost to an optional feature; tell the user what dropped.
    for (let attempt = 0; attempt < 6; attempt++) {
      const body = buildTranscriptRequest({ audioUrl, language, diarize: wantSpeakers, speakersExpected, level });
      const r = await fetch(`https://${AAI_HOST}/v2/transcript`, {
        method: 'POST',
        headers: { authorization: key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.id) return res.json({ id: data.id, warnings, speaker_labels: wantSpeakers });
      const msg = aaiErrorMessage(data, r.status);
      if (r.status !== 400) return res.status(r.status).json({ error: { message: msg } });
      if (wantSpeakers && isSpeakerLabelsError(msg)) {
        wantSpeakers = false;
        warnings.push(`AssemblyAI does not support speaker labels for this language/model (${msg}). The transcript has no speaker labels.`);
      } else if (level < AAI_MAX_DEGRADE_LEVEL && language === 'el-en') {
        level++;
      } else {
        return res.status(400).json({ error: { message: msg } });
      }
    }
    res.status(400).json({ error: { message: 'AssemblyAI rejected the request.' } });
  } catch (err) {
    console.error('AssemblyAI submit error:', err);
    res.status(502).json({ error: { message: `AssemblyAI unreachable: ${err.message}.` } });
  }
});

app.get('/api/assemblyai/transcripts/:id', async (req, res) => {
  const key = readSettings().assemblyai_key;
  if (!key) return res.status(400).json({ error: { message: 'AssemblyAI API key not set.' } });
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9-]{6,80}$/.test(id)) return res.status(400).json({ error: { message: 'Invalid transcript id.' } });
  try {
    const r = await fetch(`https://${AAI_HOST}/v2/transcript/${id}`, { headers: { authorization: key } });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(r.status).json({ error: { message: aaiErrorMessage(data, r.status) } });
    if (data.status === 'completed') return res.json({ status: 'completed', ...normalizeTranscript(data) });
    if (data.status === 'error') return res.json({ status: 'error', error: String(data.error || 'AssemblyAI transcription failed.') });
    res.json({ status: data.status || 'processing' });
  } catch (err) {
    console.error('AssemblyAI poll error:', err);
    res.status(502).json({ error: { message: `AssemblyAI unreachable: ${err.message}.` } });
  }
});

// ──────────────────────────────────────────────
// AI-features proxy
// Dispatches to Anthropic Claude or OpenAI Chat Completions.
// Accepts { engine, model?, max_tokens, messages/prompt, temperature? }.
// Returns a normalised { text } object so the client doesn't branch on provider.
// ──────────────────────────────────────────────
// Shared helper for the local-LLM proxy. Used by BOTH /api/ai and /api/chat.
// Forwards a chat-completion-shaped request to the bundled whisper server's
// /v1/ai/chat endpoint. Returns null if the local server isn't reachable
// (the caller then falls back to a 400 / 502 with an actionable message)
// or a {data, status} object on success.
//
// Note: the local LLM is loaded lazily on FIRST request to /v1/ai/chat, so
// the initial call after install can take 10-30s on CPU / 3-10s on GPU
// while Python pages the model in. Subsequent requests in the same session
// reuse the loaded model until the selected model / context size changes.
// A 14B model loading from disk plus a long-transcript prompt can take
// minutes, so the proxy window is 15 minutes; anything longer almost certainly
// means an OOM or some other crash.
const LOCAL_LLM_TIMEOUT_MS = 15 * 60_000;
async function proxyLocalLlmChat(body) {
  const reachable = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
  if (!reachable) {
    // Try to spawn it if we have the callback (Electron production path).
    if (typeof embeddedEnsureWhisperReady === 'function') {
      try { await embeddedEnsureWhisperReady(); } catch {}
    }
    const ok = await isPortOpen(WHISPER_HOST, WHISPER_PORT);
    if (!ok) return null;
  }
  const transport = WHISPER_HOST === 'localhost' || WHISPER_HOST === '127.0.0.1' ? http : https;
  // Model selection comes from settings; the sidecar reloads when it differs
  // from the model currently in memory.
  const s = readSettings();
  const modelPath = resolveLlmModelPath(s);
  // model_roots: the folders resolveLlmModelPath may pick from. The sidecar
  // honours them only for token-authenticated calls (settings and the data dir
  // can change after it was spawned with LEXEES_LLM_ROOTS).
  const payload = JSON.stringify({
    ...body,
    ...(modelPath ? { model_path: modelPath } : {}),
    model_roots: llmModelRoots(s),
    n_ctx: s.llm_n_ctx,
    n_gpu_layers: s.llm_n_gpu_layers,
  });
  return new Promise((resolve, reject) => {
    const upstream = transport.request({
      hostname: WHISPER_HOST,
      port:     WHISPER_PORT,
      path:     '/v1/ai/chat',
      method:   'POST',
      headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload),
                  'X-Lexees-Token': SIDECAR_TOKEN },
      timeout:  LOCAL_LLM_TIMEOUT_MS,
    }, (upstreamRes) => {
      let buf = '';
      upstreamRes.setEncoding('utf8');
      upstreamRes.on('data', (chunk) => { buf += chunk; });
      upstreamRes.on('end',   () => {
        try { resolve({ status: upstreamRes.statusCode || 200, data: JSON.parse(buf || '{}') }); }
        catch (e) { resolve({ status: upstreamRes.statusCode || 200, data: { error: { message: `Bad JSON from local LLM: ${e.message}` } } }); }
      });
    });
    upstream.on('timeout', () => { upstream.destroy(new Error('Local LLM proxy timeout (15 min). Generation was cancelled; the GPU is probably out of memory, so lower the context size in Settings > Models')); });
    upstream.on('error',   (err) => reject(err));
    upstream.write(payload);
    upstream.end();
  });
}

app.post('/api/ai', async (req, res) => {
  const s = readSettings();
  const engine = (req.body?.engine || s.ai_engine || 'claude').toLowerCase();
  const prompt = req.body?.prompt ?? '';
  const maxTokens = req.body?.max_tokens ?? 2000;

  try {
    if (engine === 'local') {
      // Route to the bundled Qwen via /v1/ai/chat on the whisper server.
      // We reshape the single-prompt input into a messages[] array since
      // llama-cpp-python's chat-completion API expects that.
      let result;
      try {
        result = await proxyLocalLlmChat({
          messages: [{ role: 'user', content: prompt }],
          max_tokens: maxTokens,
          temperature: req.body?.temperature ?? 0.3,
          response_format: { type: 'json_object' },
        });
      } catch (err) {
        return res.status(502).json({ error: { message: `Local LLM proxy error: ${err.message}` } });
      }
      if (!result) {
        return res.status(502).json({
          error: {
            message:
              'Local LLM is not running. If you have the full bundled build, the bundled Python server may have failed to start — ' +
              'see %APPDATA%\\Lexees.ai\\logs\\whisper.log. Otherwise, switch the AI engine to Claude or OpenAI in Settings.',
          },
        });
      }
      // The local server's response shape mirrors OpenAI's {text, raw}, so
      // we can pass it through unchanged. Status code propagates too —
      // 503 from the bundle (LLM not configured) reaches the renderer as
      // a clean error message instead of a crash.
      return res.status(result.status).json(result.data);
    }

    if (engine === 'openai') {
      if (!s.openai_key) return res.status(400).json({ error: { message: 'OpenAI API key not set.' } });
      const model = req.body?.model || 'gpt-4o-mini';
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${s.openai_key}` },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: req.body?.temperature ?? 0.3,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
        }),
      });
      const data = await response.json();
      if (data.error) return res.status(response.status).json({ error: data.error });
      const text = data.choices?.[0]?.message?.content ?? '';
      return res.json({ text, raw: data });
    }

    // Default: Anthropic Claude
    if (!s.anthropic_key) return res.status(400).json({ error: { message: 'Anthropic API key not set.' } });
    const model = req.body?.model || 'claude-sonnet-5-5';
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type':     'application/json',
        'x-api-key':        s.anthropic_key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    const data = await response.json();
    if (data.error) return res.status(response.status).json({ error: data.error });
    const text = data.content?.map((c) => c.text || '').join('') ?? '';
    return res.json({ text, raw: data });
  } catch (err) {
    console.error('AI proxy error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// ──────────────────────────────────────────────
// /api/chat — free-text multi-turn chat over a meeting context.
// Used by the "Ask about this meeting" panel. Differs from /api/ai in three ways:
//   1. Accepts an array of {role, content} messages instead of a single prompt.
//   2. Accepts a `system` string prepended at the model level.
//   3. Does NOT request JSON response_format — answers come back as free text.
// ──────────────────────────────────────────────
app.post('/api/chat', async (req, res) => {
  const s = readSettings();
  const engine    = (req.body?.engine || s.ai_engine || 'claude').toLowerCase();
  const messages  = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const system    = String(req.body?.system || '');
  const maxTokens = req.body?.max_tokens ?? 1500;

  if (messages.length === 0) {
    return res.status(400).json({ error: { message: 'messages[] is required.' } });
  }

  try {
    if (engine === 'local') {
      // Free-text (no JSON-mode) chat through the bundled Qwen — same proxy
      // helper as /api/ai but without response_format.
      let result;
      try {
        result = await proxyLocalLlmChat({
          messages,
          system,
          max_tokens: maxTokens,
          temperature: req.body?.temperature ?? 0.4,
        });
      } catch (err) {
        return res.status(502).json({ error: { message: `Local LLM proxy error: ${err.message}` } });
      }
      if (!result) {
        return res.status(502).json({
          error: { message: 'Local LLM is not running. See %APPDATA%\\Lexees.ai\\logs\\whisper.log, or switch AI engine to Claude / OpenAI in Settings.' },
        });
      }
      if (result.data?.error) return res.status(result.status).json({ error: result.data.error });
      return res.status(result.status).json({ text: result.data?.text || '' });
    }

    if (engine === 'openai') {
      if (!s.openai_key) return res.status(400).json({ error: { message: 'OpenAI API key not set.' } });
      const model = req.body?.model || 'gpt-4o-mini';
      const oaiMessages = system ? [{ role: 'system', content: system }, ...messages] : messages;
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${s.openai_key}` },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: req.body?.temperature ?? 0.4,
          messages: oaiMessages,
        }),
      });
      const data = await response.json();
      if (data.error) return res.status(response.status).json({ error: data.error });
      const text = data.choices?.[0]?.message?.content ?? '';
      return res.json({ text });
    }

    // Default: Anthropic Claude — `system` is a top-level field, not a role.
    if (!s.anthropic_key) return res.status(400).json({ error: { message: 'Anthropic API key not set.' } });
    const model = req.body?.model || 'claude-sonnet-5-5';
    const body = {
      model,
      max_tokens: maxTokens,
      messages,
    };
    if (system) body.system = system;
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         s.anthropic_key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (data.error) return res.status(response.status).json({ error: data.error });
    const text = data.content?.map((c) => c.text || '').join('') ?? '';
    return res.json({ text });
  } catch (err) {
    console.error('chat proxy error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// Legacy /api/claude route kept for backward compat — forwards to /api/ai with engine=claude.
app.post('/api/claude', async (req, res) => {
  try {
    const s = readSettings();
    if (!s.anthropic_key) return res.status(400).json({ error: { message: 'Anthropic API key not set.' } });
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type':     'application/json',
        'x-api-key':        s.anthropic_key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(req.body),
    });
    const data = await response.json();
    res.json(data);
  } catch (err) {
    console.error('Claude API error:', err);
    res.status(500).json({ error: { message: err.message } });
  }
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(join(__dirname, 'dist', 'index.html'));
});

// ──────────────────────────────────────────────
// 6.  Bootstrap helpers
// ──────────────────────────────────────────────
//
// startServer({ port, host, embedded, ensureWhisperReady, bundleLlmPath, bundleModelsDir })
// is exported so Electron's main process
// can embed the same Express app without using a fixed port or auto-spawning
// the local Whisper Python server. Returned object:
//   { server, port, host, shutdown }
// where `port` is the actual port the OS assigned (handy when port=0).
//
// When `embedded: true`:
//   - Skip the dist/ auto-build (the Electron build pipeline runs it).
//   - Skip the whisper_server.py auto-spawn (Windows build is OpenAI-only).
//   - Skip openBrowser (Electron loads the URL directly into a BrowserWindow).
//   - Default host to 127.0.0.1 so the API isn't reachable from other machines.
//
// Set by startServer when the Electron main process passes us its
// ensureWhisperReady callback. /api/whisper uses this to spawn the bundled
// server on demand when the user picks the local engine and nothing is
// listening on port 8000. We hold it in a module-level let so the route
// handler (which was defined before startServer was called) can reach it.
let embeddedEnsureWhisperReady = null;

export async function startServer({
  port = PORT,
  host = LISTEN_HOST,
  embedded = false,
  ensureWhisperReady = null,
  bundleLlmPath: llmPath = '',       // bundled GGUF (Electron install); falls back to env LLM_MODEL_PATH
  bundleModelsDir: modelsDir = '',   // bundle's models/ dir (holds faster-whisper-small)
} = {}) {
  if (typeof ensureWhisperReady === 'function') {
    embeddedEnsureWhisperReady = ensureWhisperReady;
  }
  if (llmPath) bundleLlmPath = llmPath;
  if (modelsDir) bundleModelsDir = modelsDir;
  hostCheck = LOOPBACK_HOSTS.has(String(host).toLowerCase());
  sweepRemuxParts();
  return await new Promise((resolve, reject) => {
    const listenPort = port === 0 ? 0 : Number(port);
    const server = app.listen(listenPort, host, async () => {
      // Multi-GB video uploads outlast Node's default 5 min request timeout.
      // Node can't lift requestTimeout per request, so it is 0 here and the
      // per-route middleware near the top re-imposes the 5 min default on
      // every route except the video upload.
      server.requestTimeout = 0;
      const actualPort = server.address().port;
      const url = `http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}`;
      console.log(`\n  🎙️  Lexees.ai running at ${url}\n`);
      if (!embedded) {
        await ensureWhisperRunning();
        if (!DEV_MODE) openBrowser(url);
      }
      const shutdownFn = () =>
        new Promise((res) => {
          if (whisperProc) { try { whisperProc.kill('SIGTERM'); } catch {} }
          killVideoRemuxes();
          server.close(() => res());
        });
      resolve({ server, port: actualPort, host, shutdown: shutdownFn });
    });
    server.on('error', reject);
  });
}

// CLI mode: only auto-start if this file is run directly (not imported).
// `import.meta.url` resolves to "file:///abs/path/server.js" when invoked via
// `node server.js`, and matches process.argv[1] in that case. When imported
// from electron/main.js, this guard is false and main.js controls startup.
const invokedDirectly = (() => {
  try {
    const argv1 = process.argv[1] ? resolve(process.argv[1]) : '';
    const here  = fileURLToPath(import.meta.url);
    return argv1 === here;
  } catch { return false; }
})();

if (invokedDirectly) {
  startServer({ port: PORT, host: LISTEN_HOST, embedded: false }).catch((e) => {
    console.error('Server failed to start:', e);
    process.exit(1);
  });
}
