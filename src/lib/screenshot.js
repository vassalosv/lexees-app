// Grab one still image of the screen / a window.
//   Electron: the main process captures through desktopCapturer (no permission
//   prompt, can minimise Lexees itself out of the picture).
//   Browser:  getDisplayMedia, first frame -> canvas -> JPEG.
// -> { blob, width, height, source }; throws an Error with a user-readable message.

export const newScreenshotId = () => `s${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

async function viaElectron(sourceId) {
  const r = await window.lexees.captureScreenshot(sourceId || null);
  if (!r || r.error || !r.bytes) throw new Error(r?.error || "The screen could not be captured.");
  return { blob: new Blob([r.bytes], { type: r.mime || "image/jpeg" }), width: r.width, height: r.height, source: r.source || "" };
}

async function viaBrowser() {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen capture is not available here.");
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // The first frame can be blank right after play(); wait for a decoded one.
    await new Promise((res) => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(() => res()) : setTimeout(res, 250)));
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) throw new Error("The screen capture produced no image.");
    const k = Math.min(1, 1920 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.82));
    if (!blob) throw new Error("The screenshot could not be encoded.");
    return { blob, width: canvas.width, height: canvas.height, source: stream.getVideoTracks()[0]?.label || "" };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

export async function captureScreenshot(sourceId) {
  if (typeof window !== "undefined" && typeof window.lexees?.captureScreenshot === "function") return viaElectron(sourceId);
  return viaBrowser();
}
