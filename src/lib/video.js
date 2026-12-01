// Video capture helpers (pure; used by useRecorder, tested in tests/video.test.mjs).

// ~2.5 Mbps: legible screen-share text at a manageable size (~1.1 GB/hour).
export const VIDEO_BITS_PER_SECOND = 2_500_000;

// Preferred container/codec order. The server accepts video/webm and video/mp4.
export const VIDEO_MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

// First candidate the recorder supports, or "" (let MediaRecorder choose).
// `isTypeSupported` defaults to MediaRecorder.isTypeSupported when available.
export function pickVideoMime(isTypeSupported) {
  const check = isTypeSupported
    || (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported
      ? (t) => MediaRecorder.isTypeSupported(t)
      : null);
  if (!check) return "";
  return VIDEO_MIME_CANDIDATES.find((t) => { try { return check(t); } catch { return false; } }) || "";
}

// Approximate file size in bytes for `sec` seconds at `bitrate` bits/s.
export function estimateVideoBytes(sec, bitrate = VIDEO_BITS_PER_SECOND) {
  const s = Number(sec);
  const b = Number(bitrate);
  if (!Number.isFinite(s) || !Number.isFinite(b) || s <= 0 || b <= 0) return 0;
  return Math.round((s * b) / 8);
}

// File extension the server will store for a recorded video blob type.
export function videoExtForMime(mime) {
  return String(mime || "").toLowerCase().includes("mp4") ? "mp4" : "webm";
}
