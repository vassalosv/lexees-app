// settings.js — persistent encrypted settings for Lexees.ai
//
// Stores engine selections and API keys in an AES-256-GCM-encrypted JSON file at
// ~/.lexees/settings.enc. The encryption key is derived via scrypt from a
// machine+user-bound passphrase (hostname + username), so the file cannot be
// moved to another machine and decrypted trivially. This is NOT a substitute
// for an OS keyring — anyone with the same user account on the same machine
// can still decrypt it — but it keeps plaintext keys off disk.
//
// A `.env` value for ANTHROPIC_API_KEY / OPENAI_API_KEY / ASSEMBLYAI_API_KEY is still honoured as a
// fallback when the encrypted store has nothing for that field.

import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { homedir, hostname, userInfo } from 'os';
import { join } from 'path';

const SETTINGS_DIR  = join(homedir(), '.lexees');
const SETTINGS_FILE = join(SETTINGS_DIR, 'settings.enc');

const ALGO = 'aes-256-gcm';
const KEY_LEN = 32;
const IV_LEN = 12;
const SALT_LEN = 16;
const SCRYPT_N = 1 << 14;   // 16384, light enough for every settings read

// ──────────────────────────────────────────────
// Defaults — what the app uses when the store is
// empty. All booleans have sane neutral values.
// ──────────────────────────────────────────────
export const DEFAULTS = Object.freeze({
  transcription_engine: 'local',     // 'local' | 'openai' | 'assemblyai'
  ai_engine:            'local',     // 'local' | 'claude' | 'openai' | 'none' (transcript only)
  language:             'el-en',     // 'el-en' | 'el-GR' | 'en-US'
  // Local Whisper model: 'auto' (bundled small) | 'small' | 'medium' | 'large-v3' | 'large-v3-turbo'.
  whisper_model:        'auto',
  // Local LLM: '' = auto (newest installed catalog model, else bundled 3B).
  llm_model_path:       '',
  llm_n_ctx:            16384,       // clamped to 2048-32768
  llm_n_gpu_layers:     -1,          // -1 = offload everything
  record_video:         false,
  video_source:         'screen',    // 'screen' | desktopCapturer source id
  chat_answer_length:   'short',     // 'short' | 'detailed'
  theme:                'dark',      // 'dark' | 'light' | 'system'
  diarize:              false,
  diarize_gpu:          false,       // offload pyannote pipeline to CUDA/MPS when true
  detail:               'extensive', // 'extensive' | 'trimmed'
  // Which OpenAI transcription model to use when transcription_engine === 'openai'
  // AND diarize is off. When diarize is on with engine=openai we force
  // 'gpt-4o-transcribe-diarize' regardless of this setting.
  // Valid values: 'whisper-1' | 'gpt-4o-transcribe' | 'gpt-4o-mini-transcribe'.
  openai_transcribe_model: 'whisper-1',
  openai_key:           '',
  anthropic_key:        '',
  assemblyai_key:       '',
  hf_token:             '',
  // Audio capture preferences. Empty mic_device_id = OS default input.
  mic_device_id:        '',
  capture_system_audio: false,       // mix in a second getDisplayMedia stream
  live_captions:        true,        // live transcript + speaker recognition while recording (local engine)
  // Root folder for recordings/, summaries/, speakers/. Empty = default
  // (~/.lexees). settings.enc itself always lives at ~/.lexees/settings.enc
  // since that's the bootstrap location read before this setting is known.
  data_dir:             '',
});

const SECRET_FIELDS = ['openai_key', 'anthropic_key', 'assemblyai_key', 'hf_token'];

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────
function passphrase() {
  // Machine+user-bound passphrase. Not a security boundary — just keeps plaintext off disk.
  return `lexees::${hostname()}::${userInfo().username}`;
}

function deriveKey(salt) {
  return scryptSync(passphrase(), salt, KEY_LEN, { N: SCRYPT_N });
}

function encrypt(plaintext) {
  const salt = randomBytes(SALT_LEN);
  const iv   = randomBytes(IV_LEN);
  const key  = deriveKey(salt);
  const cipher = createCipheriv(ALGO, key, iv);
  const ct  = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Layout: salt(16) | iv(12) | tag(16) | ciphertext
  return Buffer.concat([salt, iv, tag, ct]);
}

function decrypt(buf) {
  const salt = buf.subarray(0, SALT_LEN);
  const iv   = buf.subarray(SALT_LEN, SALT_LEN + IV_LEN);
  const tag  = buf.subarray(SALT_LEN + IV_LEN, SALT_LEN + IV_LEN + 16);
  const ct   = buf.subarray(SALT_LEN + IV_LEN + 16);
  const key  = deriveKey(salt);
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}

// ──────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────
export function readSettings() {
  const merged = { ...DEFAULTS };
  if (existsSync(SETTINGS_FILE)) {
    try {
      const json = decrypt(readFileSync(SETTINGS_FILE));
      Object.assign(merged, JSON.parse(json));
    } catch (err) {
      console.warn(`  ⚠️  Could not decrypt ${SETTINGS_FILE}: ${err.message}`);
    }
  }
  // Fall back to .env for keys if the encrypted store has none
  if (!merged.anthropic_key && process.env.ANTHROPIC_API_KEY) merged.anthropic_key = process.env.ANTHROPIC_API_KEY;
  if (!merged.openai_key    && process.env.OPENAI_API_KEY)    merged.openai_key    = process.env.OPENAI_API_KEY;
  if (!merged.assemblyai_key && process.env.ASSEMBLYAI_API_KEY) merged.assemblyai_key = process.env.ASSEMBLYAI_API_KEY;
  if (!merged.hf_token      && process.env.HUGGINGFACE_TOKEN) merged.hf_token      = process.env.HUGGINGFACE_TOKEN;
  return merged;
}

export function writeSettings(partial) {
  if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
  const current = readSettingsRaw();
  const next = { ...current, ...partial };
  // Strip keys that were cleared explicitly — keep the store tidy
  for (const k of SECRET_FIELDS) if (next[k] === null) delete next[k];
  writeFileSync(SETTINGS_FILE, encrypt(JSON.stringify(next)), { mode: 0o600 });
  return publicView(next);
}

// Raw read: encrypted file only, no .env fallback. Used internally by writeSettings
// so .env values don't get baked into the encrypted store silently.
function readSettingsRaw() {
  if (!existsSync(SETTINGS_FILE)) return {};
  try { return JSON.parse(decrypt(readFileSync(SETTINGS_FILE))); }
  catch { return {}; }
}

export function publicView(settings = readSettings()) {
  const pub = { ...settings };
  for (const f of SECRET_FIELDS) {
    pub[`has_${f}`] = Boolean(pub[f] && pub[f].length > 0);
    delete pub[f];
  }
  return pub;
}

// Resolve the active data directory from a settings object, with a default.
// All callers should use this rather than re-deriving the default themselves so
// changes to the default location are localized. The settings file itself is
// not affected — that always lives at ~/.lexees/settings.enc.
export function getDataDir(s = readSettings()) {
  const dir = (s?.data_dir || '').trim();
  // A stored value that fails today's check (e.g. saved by an older build) falls back to the default.
  return dir && !isUncPath(dir) ? dir : join(homedir(), '.lexees');
}

// Enum fields and their allowed values.
const ENUMS = {
  transcription_engine: ['local', 'openai', 'assemblyai'],
  detail:               ['extensive', 'trimmed'],
  ai_engine:            ['local', 'claude', 'openai', 'none'],
  language:             ['el-en', 'el-GR', 'en-US'],
  whisper_model:        ['auto', 'small', 'medium', 'large-v3', 'large-v3-turbo'],
  chat_answer_length:   ['short', 'detailed'],
  theme:                ['dark', 'light', 'system'],
};

// True unless p is a plain local absolute path, checked lexically (before any
// fs call: touching a UNC path makes Windows authenticate to that host). On
// Windows only drive-absolute paths (C:\...) pass, which rejects \\server\share,
// //server/share, \/host/share, \\?\UNC\..., \??\UNC\..., \\.\ devices and
// relative / drive-relative forms.
export function isUncPath(p, platform = process.platform) {
  if (typeof p !== 'string') return true;
  const s = p.trim();
  if (!s || s.includes('\0')) return true;
  if (platform === 'win32') return !/^[A-Za-z]:[\\/]/.test(s);
  return /^[\\/]{2}/.test(s) || !s.startsWith('/');
}

// Validate and normalise the model/language/video fields of a settings patch.
// Returns { patch, error }: `patch` has clamped/normalised values for the
// fields it contains; `error` is a message string when a value is invalid.
export function validateSettingsPatch(input) {
  const patch = { ...input };
  for (const [k, allowed] of Object.entries(ENUMS)) {
    if (k in patch && !allowed.includes(patch[k])) {
      return { patch, error: `Invalid ${k}: must be one of ${allowed.join(', ')}.` };
    }
  }
  if ('llm_n_ctx' in patch) {
    const n = Number(patch.llm_n_ctx);
    if (!Number.isFinite(n)) return { patch, error: 'llm_n_ctx must be a number.' };
    patch.llm_n_ctx = Math.min(32768, Math.max(2048, Math.round(n)));
  }
  if ('llm_n_gpu_layers' in patch) {
    const n = Number(patch.llm_n_gpu_layers);
    if (!Number.isFinite(n)) return { patch, error: 'llm_n_gpu_layers must be a number.' };
    patch.llm_n_gpu_layers = Math.max(-1, Math.round(n));
  }
  if ('llm_model_path' in patch) {
    const p = typeof patch.llm_model_path === 'string' ? patch.llm_model_path.trim() : null;
    if (p === null) return { patch, error: 'llm_model_path must be a string.' };
    // Checked before existsSync: touching a UNC path makes Windows authenticate to that host.
    if (p !== '' && isUncPath(p)) return { patch, error: 'llm_model_path must be a local absolute path (no network / UNC paths).' };
    if (p !== '' && !(p.toLowerCase().endsWith('.gguf') && existsSync(p))) {
      return { patch, error: 'llm_model_path must be empty or the path of an existing .gguf file.' };
    }
    patch.llm_model_path = p;
  }
  if ('data_dir' in patch) {
    const d = typeof patch.data_dir === 'string' ? patch.data_dir.trim() : null;
    if (d === null) return { patch, error: 'data_dir must be a string.' };
    if (d !== '' && isUncPath(d)) return { patch, error: 'data_dir must be a local absolute path (no network / UNC paths).' };
    patch.data_dir = d;
  }
  if ('record_video' in patch) patch.record_video = Boolean(patch.record_video);
  if ('video_source' in patch) {
    const v = typeof patch.video_source === 'string' ? patch.video_source.trim() : '';
    patch.video_source = v || 'screen';
  }
  return { patch, error: null };
}

export { SETTINGS_FILE, SETTINGS_DIR };
