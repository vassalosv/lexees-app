import { useCallback, useRef, useState } from "react";
import { calcMeetingCost } from "../lib/cost.js";
import { uploadRecording, describeScreenshots } from "../lib/api.js";
import { transcribeAudio } from "../lib/transcribeAudio.js";
import { summarizeTranscript } from "../lib/summarize.js";
import { applyLiveSpeakers } from "../lib/liveMerge.js";
import { DEFAULT_LLM_N_CTX } from "../lib/constants.js";
import { callAi, transcriptOnlySummary, CLOUD_N_CTX } from "../lib/aiClient.js";

// Recordings that have been stopped and are being turned into meetings while
// the user does something else, typically starts the next recording. Each job
// saves the audio, transcribes it, folds in what happened live (speaker names,
// screenshots), summarises it and writes a history entry. Jobs run one after
// the other: two Whisper/LLM runs at once would fight over the GPU.
//
// job: { id, label, status: "queued"|"transcribing"|"processing"|"done"|"error",
//        progress, warning, error, entryId, title, durationSec, startedAt }
export function useBackgroundJobs({ settings, history }) {
  const [jobs, setJobs] = useState([]);
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const historyRef = useRef(history); historyRef.current = history;
  const payloads = useRef(new Map());   // job id -> {audio, recId, ...}; dropped once the job is done
  const queue = useRef([]);
  const running = useRef(false);

  const patch = useCallback((id, p) => setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...p } : j))), []);

  const runJob = useCallback(async (id) => {
    const payload = payloads.current.get(id);
    if (!payload) return;
    const cfg = settingsRef.current;
    const engine = cfg?.ai_engine || "local";
    patch(id, { status: "transcribing", error: "", progress: null });

    // 1. Save the audio first so a failure later never loses it.
    const warnings = [];
    if (!payload.saved) {
      try { await uploadRecording(payload.recId, payload.audio); payload.saved = true; }
      catch (e) {
        console.warn("Recording save failed:", e);
        warnings.push(`Saving the recording to disk failed: ${e.message}. If transcription fails the audio cannot be recovered.`);
      }
    }

    // 2. Transcribe.
    let t;
    try {
      t = await transcribeAudio({
        audio: payload.audio, durationSec: payload.durationSec, runLang: payload.lang, settings: cfg,
        onProgress: (p) => patch(id, { progress: p }),
      });
    } catch (err) {
      patch(id, { status: "error", error: err.message, progress: null });
      return;
    }
    if (t.warning) warnings.push(t.warning);
    patch(id, { status: "processing", progress: null });

    // 3. What happened live: speaker names on the segments, screenshots.
    let segments = t.wh?.segments || null;
    if (payload.live?.utterances?.length) segments = applyLiveSpeakers(segments, payload.live.utterances).segments;
    let shots = payload.live?.screenshots || [];
    if (shots.length && (engine === "claude" || engine === "openai")) {
      try {
        const caps = await describeScreenshots({ engine, ids: shots.map((s) => s.id), lang: payload.lang });
        shots = shots.map((s) => (caps[s.id] ? { ...s, ai_caption: caps[s.id] } : s));
      } catch (e) {
        warnings.push(`The screenshots could not be described automatically: ${e.message}`);
      }
    }

    // 4. Summarise and save.
    const dur = payload.durationSec || t.effectiveDuration;
    const whisperEngine = cfg?.transcription_engine || "local";
    const save = (summary, cost) => historyRef.current.saveToHistory(
      summary, t.text, dur, payload.lang, segments, t.diarInfo, payload.recId, payload.recExt, cost, null,
      { videoUpload: payload.videoUpload, language: cfg?.language, screenshots: shots, silent: true },
    );
    const finish = (entryId, title) => {
      payloads.current.delete(id);
      patch(id, { status: "done", entryId, title, warning: warnings.join(" "), progress: null });
    };
    const saveTranscriptOnly = () => {
      const summary = transcriptOnlySummary(t.text);
      const cost = calcMeetingCost({ engine: "none", model: "", inputTokens: 0, outputTokens: 0, audioSec: dur, whisperEngine });
      return { summary, entryId: save(summary, cost) };
    };

    if (engine === "none") {
      const { summary, entryId } = saveTranscriptOnly();
      finish(entryId, summary.title);
      return;
    }
    try {
      const nCtx = engine === "local" ? (Number(cfg?.llm_n_ctx) || DEFAULT_LLM_N_CTX) : CLOUD_N_CTX;
      const result = await summarizeTranscript({
        transcript: t.text, segments, screenshots: shots, lang: payload.lang,
        detail: cfg?.detail || "extensive", engine, nCtx, callAi,
      });
      const model = result.model || (engine === "openai" ? "gpt-4o-mini" : "claude-sonnet-5-5");
      const cost = calcMeetingCost({
        engine, model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
        audioSec: dur, whisperEngine, diarize: Boolean(cfg?.diarize),
      });
      finish(save(result.summary, cost), result.summary.title);
    } catch (err) {
      // Never lose the transcript: keep it as a transcript-only meeting; the
      // meeting view offers "Re-summarise".
      const { summary, entryId } = saveTranscriptOnly();
      warnings.push(`${err.aiError ? "AI error" : "Summary failed"}: ${err.message}. The transcript is saved; open the meeting and use Re-summarise.`);
      finish(entryId, summary.title);
    }
  }, [patch]);

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      while (queue.current.length) await runJob(queue.current.shift());
    } finally {
      running.current = false;
    }
  }, [runJob]);

  // payload: {audio, recId, recExt, durationSec, lang, label, videoUpload, live:{utterances, screenshots}}
  const enqueue = useCallback((payload) => {
    const id = `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    payloads.current.set(id, { ...payload, saved: false });
    setJobs((js) => [...js, {
      id, label: payload.label || "Recording", status: "queued", progress: null, warning: "", error: "",
      entryId: null, title: "", durationSec: payload.durationSec || 0, startedAt: Date.now(),
    }]);
    queue.current.push(id);
    pump();
    return id;
  }, [pump]);

  const retry = useCallback((id) => {
    if (!payloads.current.has(id)) return;
    patch(id, { status: "queued", error: "" });
    queue.current.push(id);
    pump();
  }, [patch, pump]);

  // Dismissing a failed job keeps its audio as an audio-only meeting instead of
  // silently dropping it.
  const dismiss = useCallback((id) => {
    const job = jobs.find((j) => j.id === id);
    const payload = payloads.current.get(id);
    if (job?.status === "error" && payload?.saved) {
      historyRef.current.saveAudioOnlyToHistory({ recId: payload.recId, ext: payload.recExt, duration: payload.durationSec, lang: payload.lang });
    }
    payloads.current.delete(id);
    queue.current = queue.current.filter((q) => q !== id);
    setJobs((js) => js.filter((j) => j.id !== id));
  }, [jobs]);

  const active = jobs.filter((j) => j.status === "queued" || j.status === "transcribing" || j.status === "processing").length;
  return { jobs, enqueue, retry, dismiss, active };
}
