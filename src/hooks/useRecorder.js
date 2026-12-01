import { useCallback, useEffect, useRef, useState } from "react";
import { pickVideoMime, VIDEO_BITS_PER_SECOND } from "../lib/video.js";

// Owns the capture side of a session: the `phase` state machine, the
// MediaRecorder + streams + Web Audio mix, the elapsed timer, mic status and
// the last captured blob. The transcription/AI side lives in
// useMeetingPipeline, which drives `phase` through transcribing/processing/done
// via `setPhase`.
//
// Whisper is the transcription backend for every mode, so we always capture
// audio via MediaRecorder. No live preview is shown.
//
// With settings.record_video a second MediaRecorder captures the screen/window
// video track plus the same audio the audio recorder gets. It never feeds
// transcription; after stop the blob is handed out via takeVideoBlob().
export function useRecorder({ settings }) {
  const [phase, setPhase] = useState("idle");
  const [elapsed, setElapsed] = useState(0);
  const [liveText, setLiveText] = useState("");
  const [micStatus, setMicStatus] = useState("");
  const [audioBlob, setAudioBlob] = useState(null);
  // Mid-recording notice about the video take (e.g. screen sharing ended).
  const [videoNotice, setVideoNotice] = useState("");

  const phaseRef = useRef("idle");
  const timerRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const streamRef = useRef(null);
  // When system audio is mixed in, these let us release extra resources on stop.
  const displayStreamRef = useRef(null);   // getDisplayMedia stream
  const audioCtxRef      = useRef(null);   // Web Audio graph used for the mix
  // Optional video capture (settings.record_video).
  const videoRecorderRef = useRef(null);
  const videoChunksRef   = useRef([]);
  const videoTrackRef    = useRef(null);
  const videoBlobRef     = useRef(null);   // last stopped take, consumed by takeVideoBlob
  const liveStreamRef    = useRef(null);   // the (mixed) stream being recorded, for live captions

  useEffect(() => { phaseRef.current = phase; }, [phase]);

  const startTimer = () => { timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000); };

  // Release every track + audio graph so the browser tab-indicator turns off.
  const releaseStreams = useCallback(() => {
    liveStreamRef.current = null;
    if (streamRef.current) { streamRef.current.getTracks().forEach((t) => t.stop()); streamRef.current = null; }
    if (displayStreamRef.current) { displayStreamRef.current.getTracks().forEach((t) => t.stop()); displayStreamRef.current = null; }
    if (audioCtxRef.current) { try { audioCtxRef.current.close(); } catch {} audioCtxRef.current = null; }
    if (videoTrackRef.current) { videoTrackRef.current.stop(); videoTrackRef.current = null; }
  }, []);

  // Throw away any in-flight video take and stop its track.
  const dropVideo = useCallback(() => {
    const vr = videoRecorderRef.current;
    if (vr && vr.state !== "inactive") {
      vr.onstop = null;
      try { vr.stop(); } catch {}
    }
    videoRecorderRef.current = null;
    videoChunksRef.current = [];
    if (videoTrackRef.current) { videoTrackRef.current.stop(); videoTrackRef.current = null; }
  }, []);

  // Stop the video recorder and resolve with its blob (or null). Resolves
  // after at most 5 s so a stuck recorder can never hold up transcription.
  const stopVideo = useCallback(() => new Promise((resolve) => {
    const vr = videoRecorderRef.current;
    videoRecorderRef.current = null;
    if (!vr) { resolve(null); return; }
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const chunks = videoChunksRef.current;
      videoChunksRef.current = [];
      resolve(chunks.length ? new Blob(chunks, { type: vr.mimeType || "video/webm" }) : null);
    };
    if (vr.state === "inactive") { finish(); return; }
    vr.onstop = finish;
    timer = setTimeout(finish, 5000);
    try { vr.stop(); } catch { finish(); }
  }), []);

  // Release everything if the app unmounts mid-recording.
  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
    const mr = mediaRecorderRef.current;
    if (mr && mr.state !== "inactive") { mr.onstop = null; try { mr.stop(); } catch {} }
    mediaRecorderRef.current = null;
    dropVideo(); releaseStreams();
  }, [dropVideo, releaseStreams]);

  // Acquire mic (+ optional system audio) and start recording.
  // Resolves to an error message (string) or "" — a message with phase
  // "recording" is a non-fatal notice (e.g. screen share had no audio).
  const start = useCallback(async () => {
    setMicStatus("requesting");
    setVideoNotice("");

    // 1. Acquire the microphone, honouring the saved deviceId when we have one.
    //    If the exact device fails (e.g. unplugged), drop back to {audio: true}.
    let micStream;
    let notice = "";
    const micId = settings?.mic_device_id || "";
    const micConstraints = micId
      ? { audio: { deviceId: { exact: micId } } }
      : { audio: true };
    try {
      micStream = await navigator.mediaDevices.getUserMedia(micConstraints);
      setMicStatus("granted");
    } catch (err) {
      if (micId) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          setMicStatus("granted");
          console.warn(`Previously selected mic unavailable, falling back to default: ${err.message}`);
        } catch (err2) {
          setMicStatus("denied");
          return `Microphone access denied: ${err2.message}. Click the lock/site-settings icon in your address bar to allow mic access, then try again.`;
        }
      } else {
        setMicStatus("denied");
        return `Microphone access denied: ${err.message}. Click the lock/site-settings icon in your address bar to allow mic access, then try again.`;
      }
    }

    // 2. Optionally pull in the meeting's audio via getDisplayMedia. The video
    //    track is stopped immediately unless record_video keeps it; the audio
    //    track is mixed with the mic only when capture_system_audio is on.
    //    If the user cancels or the source has no audio, continue mic-only.
    const wantVideo = Boolean(settings?.record_video);
    let displayStream = null;
    let systemAudioTrack = null;
    let videoTrack = null;
    if (settings?.capture_system_audio || wantVideo) {
      if (typeof window.lexees?.setCaptureSource === "function") {
        // Electron: choose the screen/window the main-process handler grants.
        // Audio-only capture resets it so a stale window choice isn't reused.
        const src = wantVideo ? settings?.video_source : null;
        try { await window.lexees.setCaptureSource(src && src !== "screen" ? src : null); }
        catch (err) { console.warn("setCaptureSource failed:", err?.message || err); }
      }
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,           // required by spec; kept only for record_video
          audio: true,
        });
        const at = settings?.capture_system_audio ? displayStream.getAudioTracks()[0] : null;
        if (wantVideo) videoTrack = displayStream.getVideoTracks()[0] || null;
        if (at) systemAudioTrack = at;
        displayStream.getTracks().forEach((t) => { if (t !== at && t !== videoTrack) t.stop(); });
        if (!at && !videoTrack) displayStream = null;
        if (settings?.capture_system_audio && !at) {
          notice = "Screen share didn't include audio. On macOS only tab audio is supported — pick the tab running your meeting and tick 'Share tab audio'. Recording with mic only.";
        }
        if (wantVideo && !videoTrack) {
          notice = [notice, "Screen share had no video track. Recording audio only."].filter(Boolean).join(" ");
        }
      } catch (err) {
        console.warn("System audio capture declined:", err.message);
        if (wantVideo) notice = "Screen capture was declined, so no video is being recorded. Recording audio only.";
      }
    }

    // Track the acquired streams first so a failure below can release them.
    streamRef.current        = micStream;
    displayStreamRef.current = displayStream;
    try {
      // 3. Build the final MediaStream: mix mic + system audio through Web
      //    Audio when both are present.
      let recordStream;
      if (systemAudioTrack) {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC();
        audioCtxRef.current = ctx;
        const dest = ctx.createMediaStreamDestination();
        ctx.createMediaStreamSource(micStream).connect(dest);
        ctx.createMediaStreamSource(new MediaStream([systemAudioTrack])).connect(dest);
        recordStream = dest.stream;
      } else {
        recordStream = micStream;
      }

      liveStreamRef.current = recordStream;   // tapped by useLiveSession (captions, screenshot clock)
      audioChunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const mr = mimeType ? new MediaRecorder(recordStream, { mimeType }) : new MediaRecorder(recordStream);
      mr.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      mr.start(1000);
      mediaRecorderRef.current = mr;

      // 4. Video take: the kept screen track + the same (mixed) audio.
      videoChunksRef.current = [];
      videoBlobRef.current = null;
      if (videoTrack) {
        videoTrackRef.current = videoTrack;
        try {
          const vMime = pickVideoMime();
          const vStream = new MediaStream([videoTrack, ...recordStream.getAudioTracks()]);
          const vr = new MediaRecorder(vStream, {
            videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
            ...(vMime ? { mimeType: vMime } : {}),
          });
          vr.ondataavailable = (e) => { if (e.data.size > 0) videoChunksRef.current.push(e.data); };
          vr.start(5000);
          videoRecorderRef.current = vr;
          // The user clicked the browser's "Stop sharing": end the video take
          // (keeping what was captured) while audio carries on.
          videoTrack.onended = () => {
            if (videoRecorderRef.current !== vr || vr.state === "inactive") return;
            try { vr.stop(); } catch {}
            setVideoNotice("Screen sharing ended, so video recording stopped. Audio is still recording; the video captured so far will be saved.");
          };
        } catch (err) {
          console.warn("Video recorder failed to start:", err);
          dropVideo();
          notice = [notice, `Video recording couldn't start (${err.message}). Recording audio only.`].filter(Boolean).join(" ");
        }
      }
    } catch (err) {
      console.warn("Recorder failed to start:", err);
      const mr = mediaRecorderRef.current;
      if (mr && mr.state !== "inactive") { try { mr.stop(); } catch {} }
      mediaRecorderRef.current = null;
      audioChunksRef.current = [];
      dropVideo();
      releaseStreams();
      setMicStatus("");
      return `Recording couldn't start: ${err.message}`;
    }
    setMicStatus("listening");

    setPhase("recording");
    startTimer();
    return notice;
  }, [settings, dropVideo, releaseStreams]);

  const pause = useCallback(() => {
    phaseRef.current = "paused";
    if (timerRef.current) clearInterval(timerRef.current);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      try { mediaRecorderRef.current.pause(); } catch (e) {}
    }
    if (videoRecorderRef.current?.state === "recording") {
      try { videoRecorderRef.current.pause(); } catch {}
    }
    setPhase("paused");
  }, []);

  const resume = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "paused") {
      try { mediaRecorderRef.current.resume(); } catch (e) {}
    }
    if (videoRecorderRef.current?.state === "paused") {
      try { videoRecorderRef.current.resume(); } catch {}
    }
    startTimer();
    setPhase("recording");
  }, []);

  // Synchronous part of stopping: freeze the timer and UI indicators.
  const halt = useCallback((nextPhase) => {
    phaseRef.current = nextPhase;
    if (timerRef.current) clearInterval(timerRef.current);
    setLiveText("");
    setMicStatus("");
  }, []);

  // Stop the MediaRecorder and resolve with the captured audio blob. Any
  // video take is stopped alongside and kept for takeVideoBlob().
  const collectBlob = useCallback((emptyMessage) => new Promise((resolve, reject) => {
    const mr = mediaRecorderRef.current;
    if (!mr || mr.state === "inactive") {
      dropVideo();
      reject(new Error(emptyMessage));
      return;
    }
    const videoDone = stopVideo();
    mr.onstop = async () => {
      const blob = new Blob(audioChunksRef.current, { type: mr.mimeType || "audio/webm" });
      setAudioBlob(blob);
      videoBlobRef.current = await videoDone;
      releaseStreams();
      resolve(blob);
    };
    mr.stop();
    mediaRecorderRef.current = null;
  }), [releaseStreams, stopVideo, dropVideo]);

  // Hand out (once) the video blob from the last collectBlob, or null.
  const takeVideoBlob = useCallback(() => {
    const b = videoBlobRef.current;
    videoBlobRef.current = null;
    return b;
  }, []);

  // Stop without keeping any data (Stop & Delete).
  const discard = useCallback(() => {
    try {
      const mr = mediaRecorderRef.current;
      if (mr && mr.state !== "inactive") {
        // Drop any onstop handler so the discarded buffer is never processed.
        mr.onstop = null;
        try { mr.stop(); } catch {}
      }
    } catch {}
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    dropVideo();
    videoBlobRef.current = null;
    releaseStreams();
  }, [releaseStreams, dropVideo]);

  return {
    phase, setPhase, phaseRef,
    elapsed, setElapsed,
    liveText, setLiveText,
    micStatus, setMicStatus,
    audioBlob, setAudioBlob,
    videoNotice, liveStreamRef,
    start, pause, resume, halt, collectBlob, takeVideoBlob, discard,
  };
}
