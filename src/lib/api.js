import { normalizeSpeakerLabel } from "./summary.js";

// Fetch JSON from the API. Throws Error(message) on non-2xx, using the
// `{error:{message}}` contract (falls back to plain text / status).
export async function apiJson(path, opts = {}) {
  const { json, headers, ...rest } = opts;
  const init = { ...rest, headers: { ...(headers || {}) } };
  if (json !== undefined) {
    init.method = init.method || "POST";
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  const r = await fetch(path, init);
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    let msg = body;
    try { const j = JSON.parse(body); msg = j?.error?.message || j?.error || body; } catch { /* plain text */ }
    throw new Error(String(msg || r.status));
  }
  return r.json();
}

// --- Settings / health / models ---
export const getSettings = () => apiJson("/api/settings");
export const saveSettings = (patch) => apiJson("/api/settings", { json: patch });
export const getHealth = () => apiJson("/api/whisper/health");
export const getModels = () => apiJson("/api/models");
export const startModelDownload = (id, kind = "llm") => apiJson("/api/models/download", { json: { kind, id } });
export const getDownloadStatus = () => apiJson("/api/models/download");
export const cancelModelDownload = () => apiJson("/api/models/download", { method: "DELETE" });

// --- History / folders (server-backed) ---
export async function loadHistory() {
  const r = await fetch("/api/history").catch(() => null);
  const d = r && r.ok ? await r.json().catch(() => ({})) : {};
  return Array.isArray(d.history) ? d.history : null;
}
export async function loadFolders() {
  const r = await fetch("/api/folders").catch(() => null);
  const d = r && r.ok ? await r.json().catch(() => ({})) : {};
  return Array.isArray(d.folders) ? d.folders : null;
}
export const saveHistory = (history) => fetch("/api/history", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ history }),
});
export const saveFolders = (folders) => fetch("/api/folders", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ folders }),
});

// --- Known-speakers helpers (OpenAI diarization only) ---
// The server persists enrolled samples at ~/.lexees/speakers/{name}.{ext}.
// We hit /api/speakers endpoints from the client.
export async function listKnownSpeakers() {
  const r = await fetch("/api/speakers");
  if (!r.ok) throw new Error(`speakers ${r.status}`);
  const data = await r.json();
  return data.speakers || [];
}
// Fetch every stored sample as a data URL. Called right before a transcription
// request so the freshest set is attached. Returns [{name, dataUrl}, ...].
export async function loadKnownSpeakers() {
  const list = await listKnownSpeakers();
  const out = [];
  for (const s of list) {
    try {
      const r = await fetch(`/api/speakers/${encodeURIComponent(s.name)}`);
      if (!r.ok) continue;
      const d = await r.json();
      if (d?.dataUrl) out.push({ name: s.name, dataUrl: d.dataUrl });
    } catch { /* skip */ }
  }
  return out;
}
export async function uploadKnownSpeaker(name, blob) {
  const r = await fetch(`/api/speakers/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "application/octet-stream" },
    body: blob,
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => String(r.status));
    throw new Error(msg);
  }
  return await r.json();
}
export async function deleteKnownSpeaker(name) {
  const r = await fetch(`/api/speakers/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!r.ok) {
    const msg = await r.text().catch(() => String(r.status));
    throw new Error(msg);
  }
  return await r.json();
}

export async function uploadRecording(id, blob) {
  const r = await fetch(`/api/recordings/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "application/octet-stream" },
    body: blob,
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => String(r.status));
    throw new Error(msg);
  }
  return await r.json();
}
export async function deleteRecording(id) {
  try {
    await fetch(`/api/recordings/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch { /* best-effort */ }
}

// Rename a saved recording (and optionally request server-side MP3 transcoding
// via ffmpeg). Called right after saveToHistory once the title-derived slug is
// known, so the recording file ends up named like the summary's .md.
// Returns { id, ext, converted, ffmpegAvailable } on success or null on failure.
export async function renameRecording(oldId, newId, convertToMp3 = false) {
  try {
    const r = await fetch(`/api/recordings/${encodeURIComponent(oldId)}/rename`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newId, convertToMp3 }),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

// --- Videos (<dataDir>/videos/<id>.<ext>, kept apart from recordings) ---
export async function listVideos() {
  const d = await apiJson("/api/videos");
  return Array.isArray(d.videos) ? d.videos : [];
}
// Raw-body upload; the server streams it to disk. Returns { id, ext, size }.
export async function uploadVideo(id, blob) {
  const r = await fetch(`/api/videos/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "video/webm" },
    body: blob,
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    let msg = body;
    try { const j = JSON.parse(body); msg = j?.error?.message || body; } catch { /* plain text */ }
    throw new Error(String(msg || r.status));
  }
  return await r.json();
}
export async function deleteVideo(id) {
  try {
    await fetch(`/api/videos/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch { /* best-effort */ }
}
// Returns { id, ext } on success or null on failure (mirrors renameRecording).
export async function renameVideo(oldId, newId) {
  try {
    const r = await fetch(`/api/videos/${encodeURIComponent(oldId)}/rename`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newId }),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

export async function uploadSummary(name, markdown) {
  const r = await fetch(`/api/summaries/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
    body: markdown,
  });
  if (!r.ok) {
    const msg = await r.text().catch(() => String(r.status));
    throw new Error(msg);
  }
  return await r.json();
}

export async function deleteSummary(name) {
  try {
    await fetch(`/api/summaries/${encodeURIComponent(name)}`, { method: "DELETE" });
  } catch { /* best-effort */ }
}

// --- AssemblyAI transcription ---
// Upload -> submit -> poll, all through the local server (it holds the key).
// No client-side chunking is needed: AssemblyAI accepts multi-hour files.
// Returns { text, segments?, language?, warnings?: string[], diarized }.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AAI_POLL_TIMEOUT_MS = 4 * 60 * 60 * 1000;

export async function transcribeWithAssemblyAI(audioBlob, { language, diarize, onStatus } = {}) {
  onStatus?.("uploading");
  const up = await fetch("/api/assemblyai/upload", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: audioBlob,
  });
  const upData = await up.json().catch(() => ({}));
  if (!up.ok) throw new Error(`AssemblyAI ${up.status}: ${upData?.error?.message || "upload failed"}`);

  const sub = await apiJson("/api/assemblyai/transcripts", {
    json: { upload_url: upData.upload_url, language, diarize: Boolean(diarize) },
  }).catch((e) => { throw new Error(`AssemblyAI: ${e.message}`); });

  onStatus?.("processing");
  const deadline = Date.now() + AAI_POLL_TIMEOUT_MS;
  let delay = 2000;
  for (;;) {
    await sleep(delay);
    delay = Math.min(delay + 500, 6000);
    const r = await apiJson(`/api/assemblyai/transcripts/${encodeURIComponent(sub.id)}`).catch((e) => {
      // A dropped poll (network blip) must not lose a transcript that is still running.
      if (/failed to fetch|network|load failed/i.test(e.message) && Date.now() < deadline) return { status: "processing" };
      throw new Error(`AssemblyAI: ${e.message}`);
    });
    if (r.status === "completed") {
      return { ...r, warnings: sub.warnings || [] };
    }
    if (r.status === "error") throw new Error(`AssemblyAI: ${r.error}`);
    if (Date.now() > deadline) throw new Error("AssemblyAI: timed out waiting for the transcript.");
  }
}

// --- Whisper transcription ---
// Sends the recorded audio to /api/whisper, which dispatches to either the local
// faster-whisper server or OpenAI's Whisper API based on settings.transcription_engine
// (overridable per-call via the `engine` option). If `diarize` is true:
//   - local engine  → pyannote speaker-diarization-3.1 runs alongside Whisper
//   - openai engine → gpt-4o-transcribe-diarize returns speaker-tagged segments
//
// Returns: { text, segments?: [{start,end,text,speaker?}], language? }
export async function transcribeWithWhisper(audioBlob, {
  engine,
  diarize,
  diarizeGpu,
  languageHint,                // ISO code; omit for auto-detect
  initialPrompt,               // optional decoding hint (see below)
  openaiModel,                // 'whisper-1' | 'gpt-4o-transcribe' | 'gpt-4o-mini-transcribe'
  knownSpeakerNames,           // string[] (optional, OpenAI only)
  knownSpeakerReferences,      // string[] of data URLs (optional, OpenAI only)
} = {}) {
  // Pick the filename extension OpenAI's format detector will respect. The
  // detector looks at BOTH the multipart filename and the bytes — sending WAV
  // bytes with a `.webm` filename trips a "corrupted or unsupported" 400, which
  // is what bit our client-side chunker (every chunk is WAV). Cover all the
  // formats MediaRecorder + our chunker actually produce.
  const t = (audioBlob.type || "").toLowerCase();
  const ext = t.includes("wav")  ? "wav"
    : t.includes("ogg")  ? "ogg"
    : t.includes("mp4")  ? "mp4"
    : t.includes("m4a")  ? "m4a"
    : t.includes("mpeg") || t.includes("mp3") ? "mp3"
    : t.includes("flac") ? "flac"
    : "webm";
  const fd = new FormData();
  fd.append("file", audioBlob, `recording.${ext}`);

  // Resolve which model identifier to send. Only matters for the OpenAI path —
  // the local faster-whisper server ignores the "model" form field.
  let modelId;
  if (engine === "openai") {
    modelId = diarize
      ? "gpt-4o-transcribe-diarize"
      : (openaiModel || "whisper-1");
  } else {
    modelId = "whisper-1";  // harmless filler for the local server
  }
  fd.append("model", modelId);

  if (languageHint) fd.append("language", languageHint);
  // Vocabulary/style hint. The server pipes the multipart body through
  // unchanged: faster-whisper reads `initial_prompt`, OpenAI reads `prompt`
  // (not supported by the diarize model, so it is omitted there).
  if (initialPrompt) {
    if (engine !== "openai") fd.append("initial_prompt", initialPrompt);
    else if (!diarize) fd.append("prompt", initialPrompt);
  }

  // Response format / chunking strategy.
  //   whisper-1               → "json"  (what we've always done)
  //   gpt-4o-transcribe{,mini} → "json"
  //   gpt-4o-transcribe-diarize → "diarized_json" with chunking_strategy=auto
  if (engine === "openai" && diarize) {
    fd.append("response_format", "diarized_json");
    // Required for audio >30s; "auto" lets OpenAI pick sensible chunk sizes.
    fd.append("chunking_strategy", "auto");
    // Optional named-speaker enrollment. Both arrays must line up 1:1.
    if (Array.isArray(knownSpeakerNames) && Array.isArray(knownSpeakerReferences)
        && knownSpeakerNames.length > 0
        && knownSpeakerNames.length === knownSpeakerReferences.length) {
      // OpenAI expects arrays serialised as repeated form fields with [] suffix.
      for (const n of knownSpeakerNames)      fd.append("known_speaker_names[]", n);
      for (const r of knownSpeakerReferences) fd.append("known_speaker_references[]", r);
    }
  } else {
    fd.append("response_format", "json");
  }

  const headers = {};
  if (engine)  headers["x-engine"] = engine;
  // Diarize/GPU headers only matter for the local path. The OpenAI path
  // handles diarization via the model choice + response_format above.
  if (diarize && engine !== "openai") headers["x-diarize"] = "true";
  if (diarize && diarizeGpu && engine !== "openai") headers["x-diarize-gpu"] = "true";

  const res = await fetch("/api/whisper", { method: "POST", body: fd, headers });
  if (!res.ok) {
    // OpenAI/Cloudflare errors often come back as HTML (e.g. the Cloudflare
    // 502 Bad Gateway page). Dumping that HTML into the UI is useless and
    // scary. Try JSON first (OpenAI's own error shape), then HTML <title>,
    // then fall back to status text only.
    const body = await res.text().catch(() => "");
    let msg;
    try {
      const j = JSON.parse(body);
      msg = j?.error?.message || j?.error || body;
    } catch {
      const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/i);
      msg = titleMatch ? titleMatch[1].trim() : "upstream returned an error";
    }
    // Transient upstream errors — tell the user a retry will likely succeed.
    // With recordings-on-disk (0.3.6+) the retry button is a one-click fix.
    // EXCEPTION: if the server already gave the user actionable instructions
    // (Settings, Python, whisper_server.py, API key, etc.) appending a generic
    // "retry" hint is misleading. Sniff for those words and skip it.
    const transient = [429, 502, 503, 504].includes(res.status);
    const alreadyHasInstructions = /Settings|whisper_server|Python|API key|switch to/i.test(String(msg));
    const hint = transient && !alreadyHasInstructions
      ? " This is usually a temporary upstream issue — click \"Retry transcription\" below to try again without re-recording."
      : "";
    // Strip any trailing dot from msg so we don't end up with ".." in the
    // displayed string when msg already ends in a period.
    const cleanMsg = String(msg).replace(/\.\s*$/, "");
    throw new Error(`Whisper ${res.status}: ${cleanMsg}.${hint}`);
  }
  const data = await res.json();

  // Normalise OpenAI's diarized_json response into the {start,end,text,speaker}
  // shape the rest of the app consumes. The local server already returns that shape.
  if (engine === "openai" && diarize && Array.isArray(data.segments)) {
    data.segments = data.segments.map((s) => ({
      start:   typeof s.start === "number" ? s.start : 0,
      end:     typeof s.end   === "number" ? s.end   : 0,
      text:    (s.text || "").trim(),
      speaker: normalizeSpeakerLabel(s.speaker),
    }));
  }

  return data;
}

// --- Screenshots grabbed during a meeting (files on disk, ids in the entry) ---
export const screenshotUrl = (id) => `/api/screenshots/${encodeURIComponent(id)}`;
export async function uploadScreenshot(id, blob) {
  const r = await fetch(screenshotUrl(id), { method: "POST", headers: { "Content-Type": blob.type || "image/jpeg" }, body: blob });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    let msg = body;
    try { msg = JSON.parse(body)?.error?.message || body; } catch { /* plain text */ }
    throw new Error(String(msg || r.status));
  }
  return await r.json();   // { id, ext, size }
}
export async function deleteScreenshot(id) {
  try { await fetch(screenshotUrl(id), { method: "DELETE" }); } catch { /* best-effort */ }
}

// --- Voice profiles for live speaker recognition ---
export async function loadVoiceProfiles() {
  try {
    const r = await fetch("/api/voices");
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j?.profiles) ? j.profiles : [];
  } catch { return []; }
}
export async function saveVoiceProfiles(profiles) {
  const r = await fetch("/api/voices", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profiles }) });
  if (!r.ok) throw new Error(`Saving voice profiles failed (${r.status})`);
}

// --- Live captions: one utterance (WAV bytes) -> { text, segments, language, embedding?, embedder_error? } ---
export async function liveTranscribe(wavBytes, { language, prompt, embed = false, signal } = {}) {
  const headers = { "Content-Type": "audio/wav" };
  if (language) headers["X-Live-Language"] = language;
  if (prompt) headers["X-Live-Prompt"] = encodeURIComponent(prompt);
  if (embed) headers["X-Live-Embed"] = "1";
  const r = await fetch("/api/live/transcribe", { method: "POST", headers, body: wavBytes, signal });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (!r.ok || data?.error) throw new Error(data?.error?.message || `HTTP ${r.status}`);
  return data || {};
}

// Cloud vision captions for screenshots (Claude / OpenAI engines only).
export async function describeScreenshots({ engine, ids, lang }) {
  const r = await fetch("/api/screenshots/describe", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ engine, ids, lang }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || data?.error) throw new Error(data?.error?.message || `HTTP ${r.status}`);
  return data?.captions || {};   // { [id]: "caption" }
}
