import { useEffect, useRef } from "react";
import { useT } from "../hooks/useI18n.js";

// Meeting playback. Renders <video> when the entry has a recorded video,
// otherwise <audio> for the saved recording. Both endpoints support Range
// requests, so seeking works on long files.
//   seekTo: { time: seconds, nonce } - a new object (or nonce) seeks, even to
//           the same time twice; a bare number is accepted too.
//   onTime: (seconds) => void, called on timeupdate/seeked.
// recordingExt/videoExt are accepted for the shared contract; the server
// resolves the file by id and sets the Content-Type itself.
export default function MediaPlayer({ recordingId, recordingExt, videoId, videoExt, seekTo, onTime }) {
  const tr = useT();
  const ref = useRef(null);
  // True while forcing the browser to compute a missing duration (below).
  const fixingRef = useRef(false);
  const isVideo = Boolean(videoId);
  const id = isVideo ? videoId : recordingId;
  const src = id ? `/api/${isVideo ? "videos" : "recordings"}/${encodeURIComponent(id)}` : null;

  useEffect(() => {
    const el = ref.current;
    if (!el || seekTo == null) return;
    const time = typeof seekTo === "number" ? seekTo : seekTo.time;
    if (typeof time !== "number" || !Number.isFinite(time)) return;
    el.currentTime = Math.max(0, time);
    el.play?.().catch(() => { /* autoplay blocked: position is still set */ });
  }, [seekTo]);

  if (!src) return null;
  const handleTime = (e) => { if (!fixingRef.current) onTime?.(e.currentTarget.currentTime); };
  // MediaRecorder WebM has no duration in its header (duration === Infinity),
  // which breaks seeking. Seeking far past the end makes the browser scan the
  // file and compute it; then jump back to the start.
  const fixDuration = (e) => {
    if (e.currentTarget.duration !== Infinity) return;
    fixingRef.current = true;
    e.currentTarget.currentTime = 1e101;
  };
  const onDurationChange = (e) => {
    if (!fixingRef.current || !Number.isFinite(e.currentTarget.duration)) return;
    fixingRef.current = false;
    e.currentTarget.currentTime = 0;
  };
  const common = {
    ref,
    src,
    controls: true,
    preload: "metadata",
    className: "media-player",
    onTimeUpdate: handleTime,
    onSeeked: handleTime,
    onLoadedMetadata: fixDuration,
    onDurationChange,
    "data-ext": (isVideo ? videoExt : recordingExt) || undefined,
  };
  return isVideo
    ? <video {...common} aria-label={tr("meeting_video")} />
    : <audio {...common} aria-label={tr("meeting_audio")} />;
}
