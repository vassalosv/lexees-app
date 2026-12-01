import { useCallback, useRef, useState } from "react";
import { calcMeetingCost } from "../lib/cost.js";
import { uploadRecording, deleteRecording, uploadVideo, deleteVideo } from "../lib/api.js";
import { videoExtForMime } from "../lib/video.js";
import { generateRecordingId, extForMime, probeAudioDuration } from "../lib/audio.js";
import { transcribeAudio } from "../lib/transcribeAudio.js";
import { summarizeTranscript } from "../lib/summarize.js";
import { DEFAULT_LLM_N_CTX } from "../lib/constants.js";
import { fmtTime } from "../lib/format.js";
import { callAi, transcriptOnlySummary, CLOUD_N_CTX } from "../lib/aiClient.js";

// Session pipeline: record -> save audio -> transcribe -> summarise -> save.
// Owns the session's transcript/summary/segments, diarization info, chunk
// progress, cost, error/warning and the persisted recording id/ext. Drives
// recorder.phase through transcribing/processing/done.
export function useMeetingPipeline({ recorder, settings, lang, setLang, history, setViewingMeeting, setCurrentEntryId, live = null, jobs = null }) {
  // Always-current settings for callbacks that are memoised without `settings`
  // in their deps (re-summarise used to read the settings of the first render,
  // so the "Summary detail" and AI-engine choices never took effect there).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [fullTranscript, setFullTranscript] = useState("");
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");   // non-fatal notice (e.g. diarization fallback)
  const [segments, setSegments] = useState(null);
  // { device: "cpu"|"cuda"|"mps", requested: "cpu"|"gpu", fallbackReason?: string }
  const [diarizationInfo, setDiarizationInfo] = useState(null);
  // `recordingId` identifies the blob saved to <dataDir>/recordings/<id>.<ext>.
  // It's generated and uploaded at stop-time, before transcription, so a
  // transcription error can never lose the audio; `canRetryTranscription`
  // then offers a retry against the saved file.
  const [recordingId, setRecordingId] = useState(null);
  // A ref, not state: processWithAI runs in the same tick the ext is set, so
  // state would still hold the previous take's ext.
  const recordingExtRef = useRef(null);
  const setRecordingExt = (ext) => { recordingExtRef.current = ext; };
  const [recordingSaveError, setRecordingSaveError] = useState("");
  const [canRetryTranscription, setCanRetryTranscription] = useState(false);
  // Set when summarisation failed after a transcript-only entry was saved:
  // { transcript, segments, diarInfo, recId, duration, entryId }.
  const summaryRetryRef = useRef(null);
  const [canRetrySummary, setCanRetrySummary] = useState(false);
  // null = not chunking; else { phase: "preparing"|"decoding"|"resampling"|"slicing"|"transcribing", index, total }.
  const [chunkProgress, setChunkProgress] = useState(null);
  // { aiCost, whisperCost, total, inputTokens, outputTokens, audioMin }
  const [meetingCost, setMeetingCost] = useState(null);
  // Upload of the current recording's video take: a promise (never rejects)
  // of { videoId, videoExt } | null. A ref so processWithAI (called from a
  // memoised callback) sees it fresh; transcription doesn't wait on it,
  // processWithAI awaits it right before saving.
  const videoUploadRef = useRef(null);
  // True once this session saved a history entry (which then owns the video).
  const sessionSavedRef = useRef(false);
  const [videoSaveError, setVideoSaveError] = useState("");

  const { setPhase, phaseRef, elapsed, setElapsed, setLiveText, setAudioBlob, setMicStatus } = recorder;
  const { saveToHistory, saveAudioOnlyToHistory, historyRef } = history;

  // Upload the recorder's video take (if any) under the recording id.
  // Failure only warns: it must never block saving audio or transcription.
  const saveVideoTake = async (recId) => {
    const blob = recorder.takeVideoBlob();
    if (!blob) return null;
    try {
      const res = await uploadVideo(recId, blob);
      return { videoId: res?.id || recId, videoExt: res?.ext || videoExtForMime(blob.type) };
    } catch (e) {
      console.warn("Video save failed:", e);
      setVideoSaveError(`Saving the video failed: ${e.message}. The audio and transcript are not affected.`);
      return null;
    }
  };

  // Start the video upload in the background.
  const startVideoUpload = (recId) => {
    const p = saveVideoTake(recId);
    videoUploadRef.current = p;
    return p;
  };

  // Forget the current session's video. A video from a run that never saved a
  // history entry (e.g. failed transcription) is deleted unless some entry
  // references it. Never while a run is still in flight: it saves later.
  const dropSessionVideo = () => {
    const pending = videoUploadRef.current;
    const saved = sessionSavedRef.current;
    const settled = phaseRef.current === "idle" || phaseRef.current === "done";
    videoUploadRef.current = null; sessionSavedRef.current = false;
    setVideoSaveError("");
    if (!pending || saved || !settled) return;
    pending.then((v) => {
      if (v?.videoId && !historyRef.current.some((m) => m.videoId === v.videoId)) deleteVideo(v.videoId);
    });
  };

  const startRecording = useCallback(async () => {
    setError(""); setWarning(""); setSummary(null); setFullTranscript(""); setLiveText("");
    setElapsed(0); setAudioBlob(null); setSegments(null); setCurrentEntryId(null); setDiarizationInfo(null);
    setViewingMeeting(null);
    dropSessionVideo();
    // Forget the previous take so its ext/id can't leak into this one (and
    // Stop & Delete can't delete an already-saved recording).
    setRecordingId(null); setRecordingExt(null); setRecordingSaveError("");
    setCanRetryTranscription(false); setMeetingCost(null);
    summaryRetryRef.current = null; setCanRetrySummary(false);

    // Guard: OpenAI engine without a key. Surface it before recording so
    // the user doesn't lose the take.
    if (settings?.transcription_engine === "openai" && !settings?.has_openai_key) {
      setError("OpenAI is selected for transcription but no API key is set. Open Settings (⚙) to add it.");
      setMicStatus("");
      return;
    }
    if (settings?.transcription_engine === "assemblyai" && !settings?.has_assemblyai_key) {
      setError("AssemblyAI is selected for transcription but no API key is set. Open Settings (⚙) → API keys to add it.");
      setMicStatus("");
      return;
    }

    live?.reset();
    const msg = await recorder.start();
    if (msg) setError(msg);
  }, [settings, live, recorder.start, setLiveText, setElapsed, setAudioBlob, setMicStatus, setCurrentEntryId, setViewingMeeting]);

  const processWithAI = async (transcript, transcriptSegments, capturedDiarInfo = null, capturedRecordingId = null, capturedDuration = null, capturedTargetEntryId = null, langOverride = null, keepSummaryOnFail = false) => {
    const capturedElapsed = typeof capturedDuration === "number" ? capturedDuration : elapsed;
    const capturedLang    = langOverride || lang;
    const capturedSegs    = transcriptSegments;
    const capturedDiar    = capturedDiarInfo;
    const capturedRec     = capturedRecordingId;
    const capturedRecExt  = recordingExtRef.current;
    const capturedTarget  = capturedTargetEntryId;
    const capturedVideoUpload = videoUploadRef.current;
    const cfg = settingsRef.current;
    const capturedLanguage = cfg?.language;

    const detail = cfg?.detail || "extensive";
    const engine = cfg?.ai_engine || "local";
    const whisperEngine = cfg?.transcription_engine || "local";

    // New entries carry the video take + transcription language; patches
    // don't. The entry is saved right away; saveToHistory attaches the video
    // when its upload (never rejects; failure = no videoId) resolves.
    const extra = capturedTarget ? null : { videoUpload: capturedVideoUpload, language: capturedLanguage };
    const save = async (...args) => {
      const id = saveToHistory(...args, extra);
      if (id && videoUploadRef.current === capturedVideoUpload) sessionSavedRef.current = true;
      return id;
    };

    // Save a transcript-only entry (title from the first words). Returns its id.
    const saveTranscriptOnly = () => {
      const transcriptOnly = transcriptOnlySummary(transcript);
      const cost = calcMeetingCost({ engine: "none", model: "", inputTokens: 0, outputTokens: 0, audioSec: capturedElapsed, whisperEngine });
      setMeetingCost(cost);
      setSummary(transcriptOnly);
      return save(transcriptOnly, transcript, capturedElapsed, capturedLang, capturedSegs, capturedDiar, capturedRec, capturedRecExt, cost, capturedTarget);
    };

    // "Off (transcript only)": skip the AI step.
    if (engine === "none") {
      await saveTranscriptOnly();
      setPhase("done");
      return;
    }

    try {
      const nCtx = engine === "local" ? (Number(cfg?.llm_n_ctx) || DEFAULT_LLM_N_CTX) : CLOUD_N_CTX;
      const targetShots = capturedTarget ? historyRef.current.find((m) => m.id === capturedTarget)?.screenshots : null;
      const result = await summarizeTranscript({
        transcript, segments: transcriptSegments, screenshots: targetShots, lang: capturedLang, detail, engine, nCtx, callAi,
      });
      const model = result.model || (engine === "openai" ? "gpt-4o-mini" : "claude-sonnet-5-5");
      const cost = calcMeetingCost({ engine, model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, audioSec: capturedElapsed, whisperEngine, diarize: Boolean(cfg?.diarize) });
      setMeetingCost(cost);
      setSummary(result.summary);
      await save(result.summary, transcript, capturedElapsed, capturedLang, capturedSegs, capturedDiar, capturedRec, capturedRecExt, cost, capturedTarget);
      setPhase("done");
    } catch (err) {
      // Never lose the transcript: save it (with the media ids) first, then
      // offer to retry summarising into that same entry.
      // A re-summarise of an entry that already has a summary must not replace
      // it with the transcript-only placeholder: keep the entry as it is.
      const entryId = keepSummaryOnFail && capturedTarget ? capturedTarget : await saveTranscriptOnly();
      summaryRetryRef.current = { transcript, segments: capturedSegs, diarInfo: capturedDiar, recId: capturedRec, duration: capturedElapsed, entryId, lang: capturedLang, keepSummaryOnFail };
      setCanRetrySummary(Boolean(entryId));
      setError(err.aiError ? `AI error: ${err.message}` : `Failed to process: ${err.message}`);
      setPhase("done");
    }
  };

  // Re-run summarisation for the transcript-only entry saved on failure.
  const retrySummary = () => {
    const ctx = summaryRetryRef.current;
    if (!ctx) return;
    summaryRetryRef.current = null;
    setCanRetrySummary(false);
    setError("");
    setPhase("processing");
    processWithAI(ctx.transcript, ctx.segments, ctx.diarInfo, ctx.recId, ctx.duration, ctx.entryId, ctx.lang, ctx.keepSummaryOnFail);
  };

  // Run transcription + AI summarisation against an already-captured blob.
  // `targetEntryId` routes the result into an existing history entry
  // (transcribe-existing flow) instead of creating a new one.
  const runTranscriptionPipeline = useCallback(async (audioForWhisper, durationSec, recId, { targetEntryId = null, lang: langOverride = null } = {}) => {
    const runLang = langOverride || lang;
    setCanRetryTranscription(false); summaryRetryRef.current = null; setCanRetrySummary(false);
    setPhase("transcribing");
    setChunkProgress(null);

    let t;
    try {
      t = await transcribeAudio({ audio: audioForWhisper, durationSec, runLang, settings, onProgress: setChunkProgress });
    } catch (err) {
      setChunkProgress(null);
      setError(err.message);
      setCanRetryTranscription(Boolean(recId));
      setPhase("idle");
      return;
    }
    setChunkProgress(null);
    setDiarizationInfo(t.diarInfo);
    setWarning(t.warning);
    setFullTranscript(t.text);
    setSegments(t.wh?.segments || null);
    setPhase("processing");
    processWithAI(t.text, t.wh?.segments || null, t.diarInfo, recId, durationSec, targetEntryId, runLang);
  }, [lang, settings]);

  // Stop: hand the take to a background job (save the audio, transcribe,
  // summarise, write the meeting) and go straight back to idle, so the next
  // recording can start while this one is still being processed. The job saves
  // the audio before transcribing, so a transcription error can never lose it.
  const stopRecording = useCallback(async () => {
    live?.flush();                       // classify the utterance in progress
    recorder.halt("processing");
    // Snapshot the duration before the timer state can change.
    const capturedDuration = elapsed;

    setPhase("transcribing");            // brief "finishing" state
    let audio;
    try {
      audio = await recorder.collectBlob("No audio was captured. Check microphone access and try again.");
    } catch (err) {
      setError(err.message);
      setPhase("idle");
      return;
    }

    const recId = generateRecordingId();
    const videoUpload = saveVideoTake(recId);          // background; never rejects
    await live?.settle(8000);                          // live captions still being transcribed
    const liveSnapshot = live ? live.snapshot() : { utterances: [], screenshots: [] };

    const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    jobs.enqueue({
      audio, recId, recExt: extForMime(audio.type), durationSec: capturedDuration, lang,
      label: `${stamp} · ${fmtTime(capturedDuration)}`, videoUpload, live: liveSnapshot,
    });

    // Back to a clean idle state: the recorder is free for the next take.
    setAudioBlob(null);
    setElapsed(0);
    setPhase("idle");
  }, [elapsed, lang, live, jobs, recorder.halt, recorder.collectBlob, recorder.takeVideoBlob]);

  // Re-run transcription against the saved recording (retry button).
  const retryTranscription = useCallback(async () => {
    if (!recordingId) return;
    // Never interrupt a recording or a run in progress (double click included).
    if (phaseRef.current !== "idle" && phaseRef.current !== "done") return;
    setError("");
    setPhase("transcribing");
    phaseRef.current = "transcribing";   // block a double click before the next render
    try {
      const r = await fetch(`/api/recordings/${encodeURIComponent(recordingId)}`);
      if (!r.ok) throw new Error(`Could not load saved recording: ${r.status}`);
      const blob = await r.blob();
      await runTranscriptionPipeline(blob, elapsed, recordingId);
    } catch (e) {
      setError(`Retry failed: ${e.message}`);
      setPhase("idle");
      phaseRef.current = "idle";
    }
  }, [recordingId, elapsed, runTranscriptionPipeline]);

  // Transcribe an existing audio-only history entry in place: pull the saved
  // recording back, run the normal pipeline with `targetEntryId`, and
  // saveToHistory patches the entry (keeping attachments/folder/chat).
  const transcribeExistingMeeting = useCallback(async (meetingId) => {
    // Never interrupt a recording or a run in progress.
    if (phaseRef.current !== "idle" && phaseRef.current !== "done") return;
    const entry = historyRef.current.find((m) => m.id === meetingId);
    if (!entry) {
      setError("Meeting not found in history.");
      return;
    }
    if (!entry.recording_id) {
      setError("This meeting has no audio file on disk — nothing to transcribe. (Older history entries from before 0.3.6 don't have saved audio.)");
      return;
    }

    setError("");
    setWarning("");
    setViewingMeeting(null);
    setCurrentEntryId(meetingId);
    setSummary(null);
    setFullTranscript("");
    setSegments(null);
    setDiarizationInfo(null);
    setMeetingCost(null);
    // Starting another run abandons the previous session (and its video).
    dropSessionVideo();
    // Stored duration is only a hint; the pipeline probes the real blob.
    setElapsed(entry.duration || 0);
    const entryLang = entry.lang || lang;
    setLang(entryLang);
    setRecordingId(entry.recording_id);
    setRecordingExt(entry.recording_ext || null);
    setPhase("transcribing");
    phaseRef.current = "transcribing";   // block a double click before the next render

    try {
      const r = await fetch(`/api/recordings/${encodeURIComponent(entry.recording_id)}`);
      if (!r.ok) throw new Error(`Could not load audio (HTTP ${r.status})`);
      const blob = await r.blob();
      setAudioBlob(blob);
      await runTranscriptionPipeline(blob, entry.duration || 0, entry.recording_id, { targetEntryId: meetingId, lang: entryLang });
    } catch (e) {
      setError(`Could not transcribe this recording: ${e.message}`);
      setPhase("idle");
    }
  }, [lang, runTranscriptionPipeline]);

  // Re-run only the AI summary for a saved meeting, from its stored transcript
  // and segments (no re-transcription). The entry is patched in place, keeping
  // attachments/folder/chat. If the AI call fails, an existing real summary is
  // kept (keepSummaryOnFail) and "Retry summary" is offered.
  const resummarizeMeeting = useCallback(async (meetingId) => {
    if (phaseRef.current !== "idle" && phaseRef.current !== "done") return;
    const entry = historyRef.current.find((m) => m.id === meetingId);
    if (!entry || !(entry.transcript || "").trim()) {
      setError("This meeting has no saved transcript to summarise.");
      return;
    }
    setError("");
    setWarning("");
    setViewingMeeting(null);
    setCurrentEntryId(meetingId);
    setSummary(null);
    setFullTranscript(entry.transcript);
    setSegments(entry.segments || null);
    setDiarizationInfo(entry.diarization || null);
    setMeetingCost(null);
    dropSessionVideo();
    setElapsed(entry.duration || 0);
    const entryLang = entry.lang || lang;
    setLang(entryLang);
    setRecordingId(entry.recording_id || null);
    setRecordingExt(entry.recording_ext || null);
    setCanRetryTranscription(false);
    summaryRetryRef.current = null; setCanRetrySummary(false);
    setPhase("processing");
    phaseRef.current = "processing";   // block a double click before the next render
    const hasRealSummary = Boolean(entry.summary?.summary || entry.summary?.key_points?.length);
    processWithAI(entry.transcript, entry.segments || null, entry.diarization || null, entry.recording_id || null, entry.duration || 0, meetingId, entryLang, hasRealSummary);
  }, [lang, setLang]);

  // Import an audio file from disk, upload it as a new recording, transcribe
  // it and save the result as a new history entry.
  const importAudioFromDisk = useCallback(async (file) => {
    if (!file) return;
    setError("");
    setWarning("");

    // File.type can be empty (e.g. .m4a voice memos), so also accept by
    // extension. The server rejects unknown types with a clear 400.
    const mime = (file.type || "").toLowerCase();
    const name = (file.name || "").toLowerCase();
    const looksLikeAudio = mime.startsWith("audio/")
      || /\.(mp3|wav|m4a|webm|ogg|flac|mp4|aac|aiff?)$/i.test(name);
    if (!looksLikeAudio) {
      setError(`"${file.name}" doesn't look like an audio file. Supported: .mp3, .wav, .m4a, .webm, .ogg, .flac, .mp4.`);
      return;
    }

    setSummary(null);
    setFullTranscript("");
    setSegments(null);
    setDiarizationInfo(null);
    setMeetingCost(null);
    setViewingMeeting(null);
    setCurrentEntryId(null);
    dropSessionVideo();
    setPhase("transcribing");

    let duration = 0;
    try {
      duration = await probeAudioDuration(file).catch(() => 0);
    } catch { /* keep duration=0; pipeline will probe again */ }
    setElapsed(duration);

    const recId = generateRecordingId();
    setRecordingId(recId);
    const ext = extForMime(file.type)
      || (name.match(/\.([^.]+)$/)?.[1] || "webm").toLowerCase();
    setRecordingExt(ext);
    setAudioBlob(file);

    try {
      await uploadRecording(recId, file);
    } catch (e) {
      setError(`Could not save imported audio to disk: ${e.message}`);
      setPhase("idle");
      return;
    }

    await runTranscriptionPipeline(file, duration, recId);
  }, [runTranscriptionPipeline]);

  // Stop & Delete: tear down the recorder, drop any uploaded file, and reset
  // all session state. Safe from "recording" or "paused".
  const cancelRecording = useCallback(async () => {
    recorder.halt("idle");
    recorder.discard();
    live?.discard();

    // Defensive: no upload happens until after MediaRecorder.stop in the
    // current flow, but delete any recording that did get saved.
    const ridSnapshot = recordingId;
    if (ridSnapshot) {
      deleteRecording(ridSnapshot).catch(() => {});
    }
    const pendingVideo = videoUploadRef.current;
    if (pendingVideo) pendingVideo.then((v) => { if (v?.videoId) deleteVideo(v.videoId); });
    videoUploadRef.current = null; sessionSavedRef.current = false;
    setVideoSaveError("");

    setAudioBlob(null);
    setRecordingId(null);
    setRecordingExt(null);
    setRecordingSaveError("");
    setCanRetryTranscription(false); summaryRetryRef.current = null; setCanRetrySummary(false);
    setFullTranscript("");
    setSegments(null);
    setDiarizationInfo(null);
    setSummary(null);
    setError("");
    setWarning("");
    setElapsed(0);
    setPhase("idle");
  }, [recorder.halt, recorder.discard, recordingId, live]);

  // Stop and keep only the audio: no transcription, no AI. Creates a minimal
  // audio-only history entry.
  const stopAndKeepAudio = useCallback(async () => {
    live?.flush();
    recorder.halt("processing");
    const capturedDuration = elapsed;

    let blob;
    try {
      blob = await recorder.collectBlob("No audio was captured.");
    } catch (err) {
      setError(err.message);
      setPhase("idle");
      return;
    }

    const recId = generateRecordingId();
    setRecordingId(recId);
    const ext = extForMime(blob.type);
    setRecordingExt(ext);
    const videoUpload = startVideoUpload(recId);
    try {
      await uploadRecording(recId, blob);
    } catch (e) {
      console.warn("Audio save failed:", e);
    }
    const video = await videoUpload;

    sessionSavedRef.current = true;
    await live?.settle(3000);   // screenshots still uploading
    saveAudioOnlyToHistory({ recId, ext, duration: capturedDuration, lang, ...(video || {}), language: settings?.language, screenshots: live?.snapshot().screenshots });

    setPhase("done");
    setSummary(null);  // phase done + summary null = audio-only done state
  }, [elapsed, lang, settings, live, recorder.halt, recorder.collectBlob, recorder.takeVideoBlob, saveAudioOnlyToHistory]);

  // Reset the session part of "New". App resets its own view state.
  const resetSession = useCallback(() => {
    setPhase("idle"); setElapsed(0); setLiveText(""); setFullTranscript("");
    setSummary(null); setError(""); setWarning(""); setAudioBlob(null);
    setSegments(null); setDiarizationInfo(null);
    // Clear retry state so a fresh session doesn't offer to retry a prior
    // session's (already saved) recording.
    setRecordingId(null); setRecordingExt(null);
    setRecordingSaveError(""); setCanRetryTranscription(false); summaryRetryRef.current = null; setCanRetrySummary(false);
    setChunkProgress(null); setMeetingCost(null);
    dropSessionVideo();
  }, [setPhase, setElapsed, setLiveText, setAudioBlob]);

  return {
    fullTranscript, summary, setSummary,
    error, warning, setWarning,
    segments, diarizationInfo,
    recordingId, recordingSaveError, videoSaveError, canRetryTranscription, canRetrySummary,
    chunkProgress, meetingCost,
    startRecording, stopRecording, stopAndKeepAudio, cancelRecording,
    retryTranscription, retrySummary, transcribeExistingMeeting, resummarizeMeeting, importAudioFromDisk,
    resetSession,
  };
}
