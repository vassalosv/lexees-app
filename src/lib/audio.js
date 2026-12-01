// --- Recording persistence helpers ---
// Every recording is pushed to the server BEFORE transcription starts, so
// transcription errors never lose the audio. Files live at
// ~/.lexees/recordings/<id>.<ext> and are streamed back for playback via
// GET /api/recordings/:id (which <audio> tags can source directly).
export function generateRecordingId() {
  // "r" prefix + ms timestamp + short random suffix. Matches the server regex
  // /^[A-Za-z0-9_-]{1,64}$/.
  const rand = Math.random().toString(36).slice(2, 8);
  return `r${Date.now()}_${rand}`;
}
export function extForMime(mime) {
  const m = (mime || "").toLowerCase();
  if (m.includes("webm")) return "webm";
  if (m.includes("ogg"))  return "ogg";
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  if (m.includes("wav"))  return "wav";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  return "webm";  // MediaRecorder default
}
// Measure the actual playback duration of an audio blob. The recording timer
// (state `elapsed`) is the wall-clock time we displayed during recording, but
// pause/resume edge cases and MediaRecorder quirks can let the two diverge.
// The blob's <audio>.duration is the ground truth OpenAI will see, so we use
// it for the long-audio guardrail. Returns a Promise<number|null>; `null` on
// any failure (we fall back to the timer estimate then).
//
// Note: WebM/Opus blobs sometimes report `Infinity` for duration on first read
// because the duration metadata is at the end of the stream and the browser
// hasn't seeked there. The standard workaround is seek-to-end then re-read.
export function probeAudioDuration(blob) {
  return new Promise((resolve) => {
    if (!blob || !(blob instanceof Blob)) return resolve(null);
    const url = URL.createObjectURL(blob);
    const a = new Audio();
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { URL.revokeObjectURL(url); } catch {}
      resolve(typeof val === "number" && isFinite(val) && val > 0 ? val : null);
    };
    a.preload = "metadata";
    a.addEventListener("error", () => finish(null), { once: true });
    a.addEventListener("loadedmetadata", () => {
      if (a.duration === Infinity) {
        // Force the browser to walk to the end of the stream so the duration
        // metadata gets populated. Safari/Chromium WebM trick.
        a.currentTime = Number.MAX_SAFE_INTEGER;
        a.addEventListener("timeupdate", function tu() {
          a.removeEventListener("timeupdate", tu);
          finish(a.duration);
        });
      } else {
        finish(a.duration);
      }
    }, { once: true });
    a.src = url;
    // Hard timeout — never let the probe hang the transcription pipeline.
    setTimeout(() => finish(null), 5000);
  });
}

// ── Long-audio client-side chunking ──
//
// OpenAI caps every transcription model (whisper-1, gpt-4o-transcribe,
// gpt-4o-mini-transcribe, AND gpt-4o-transcribe-diarize) at 1400 s of audio
// per request. The `chunking_strategy=auto` parameter is only for the 25 MB
// FILE size limit — it doesn't bypass the duration cap. So for long
// recordings we have to split the audio ourselves before sending.
//
// chunkAudioToWav(blob, chunkSec):
//   1. Decode the blob via Web Audio (handles WebM/Opus, MP4/AAC, WAV, etc.)
//   2. Resample to 16 kHz mono using OfflineAudioContext (speech-quality;
//      keeps WAV chunks under the 25 MB API limit)
//   3. Slice into ~600 s pieces and encode each as PCM WAV
//   4. Return an array of { blob, startSec, endSec }
//
// 16 kHz mono 16-bit PCM = 32 KB/s, so 600 s ≈ 19 MB — comfortably under both
// the 25 MB file cap and the 1400 s duration cap.
export async function chunkAudioToWav(blob, chunkSec = 600, onProgress) {
  if (!blob || !(blob instanceof Blob)) throw new Error("No audio blob to chunk.");
  const TARGET_RATE = 16000;

  if (typeof onProgress === "function") onProgress({ phase: "decoding" });

  // Decode the source blob at the device sample rate.
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const decodeCtx = new Ctx();
  let srcBuffer;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    srcBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
  } finally {
    try { decodeCtx.close(); } catch {}
  }

  if (typeof onProgress === "function") onProgress({ phase: "resampling" });

  // Resample to 16 kHz mono via OfflineAudioContext. This rendering pass also
  // mixes stereo→mono if needed (channelCount=1 on the destination).
  const targetLength = Math.ceil(srcBuffer.duration * TARGET_RATE);
  const offline = new OfflineAudioContext(1, targetLength, TARGET_RATE);
  const src = offline.createBufferSource();
  src.buffer = srcBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  // We're done with the original PCM — release it so the slicing pass below
  // doesn't keep both buffers alive simultaneously.
  srcBuffer = null;

  // Slice into chunks.
  const samples = rendered.getChannelData(0);
  const chunkSamples = Math.floor(chunkSec * TARGET_RATE);
  const chunks = [];
  for (let i = 0; i * chunkSamples < samples.length; i++) {
    const start = i * chunkSamples;
    const end = Math.min(start + chunkSamples, samples.length);
    const slice = samples.subarray(start, end);
    const wavBlob = floatTo16BitWav(slice, TARGET_RATE);
    chunks.push({
      blob: wavBlob,
      startSec: start / TARGET_RATE,
      endSec: end / TARGET_RATE,
    });
    if (typeof onProgress === "function") {
      onProgress({ phase: "slicing", index: i + 1, total: Math.ceil(samples.length / chunkSamples) });
    }
  }
  return chunks;
}

// PCM-WAV encoder for a Float32Array of mono samples at the given sample rate.
// Returns a Blob with type="audio/wav". Standard 44-byte RIFF header followed
// by clipped 16-bit signed-integer little-endian samples.
export function floatTo16BitWav(samples, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF / WAVE / fmt header
  let p = 0;
  const writeStr = (s) => { for (let i = 0; i < s.length; i++) view.setUint8(p++, s.charCodeAt(i)); };
  writeStr("RIFF");
  view.setUint32(p, 36 + dataSize, true); p += 4;
  writeStr("WAVE");
  writeStr("fmt ");
  view.setUint32(p, 16, true); p += 4;            // fmt chunk size
  view.setUint16(p, 1, true);  p += 2;            // PCM format
  view.setUint16(p, numChannels, true); p += 2;
  view.setUint32(p, sampleRate, true); p += 4;
  view.setUint32(p, sampleRate * numChannels * bitsPerSample / 8, true); p += 4;
  view.setUint16(p, numChannels * bitsPerSample / 8, true); p += 2;
  view.setUint16(p, bitsPerSample, true); p += 2;
  writeStr("data");
  view.setUint32(p, dataSize, true); p += 4;

  // Samples — clip to [-1, 1] and convert to signed 16-bit.
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    p += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}
