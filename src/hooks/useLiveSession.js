import { useCallback, useEffect, useRef, useState } from "react";
import { UtteranceSegmenter, downsampleTo16k, encodeWav16, LIVE_RATE } from "../lib/liveAudio.js";
import { SpeakerTracker } from "../lib/liveSpeakers.js";
import { liveTranscribe, loadVoiceProfiles, saveVoiceProfiles, uploadScreenshot, deleteScreenshot } from "../lib/api.js";
import { whisperLanguageFor } from "../lib/whisperPrompts.js";
import { captureScreenshot, newScreenshotId } from "../lib/screenshot.js";

const MAX_QUEUE = 6;            // utterances waiting for the engine; older ones are dropped beyond this
const DOWN_FOR_MS = 20_000;     // after the engine fails, stop asking for a while

// Everything that happens "live" during one recording: captions with a
// who-is-talking column (voices are matched to people the user named), and the
// screenshots taken along the way. It taps the very stream being recorded and
// keeps its own clock (samples heard, pauses excluded), which is the clock of
// the saved audio, so rows and screenshots line up with the final transcript.
export function useLiveSession({ recorder, settings, lang }) {
  const [rows, setRows] = useState([]);          // {id,startSec,endSec,text,speakerId,partial,pending,embedding}
  const [speakers, setSpeakers] = useState([]);  // [{id,label,named}]
  const [shots, setShots] = useState([]);        // {id,t,caption,ext,url,uploaded,error?}
  const [status, setStatus] = useState("off");   // off | listening | unavailable
  const [note, setNote] = useState("");
  const [savedVoices, setSavedVoices] = useState([]);
  const [shotBusy, setShotBusy] = useState(false);
  const [shotError, setShotError] = useState("");

  const enabled = settings?.live_captions !== false;
  const enabledRef = useRef(enabled); enabledRef.current = enabled;
  const langRef = useRef(lang); langRef.current = lang;
  const settingsRef = useRef(settings); settingsRef.current = settings;

  const rowsRef = useRef([]);
  const shotsRef = useRef([]);
  const trackerRef = useRef(new SpeakerTracker());
  const voicesRef = useRef([]);
  const graphRef = useRef(null);
  const segRef = useRef(null);
  const timelineRef = useRef(0);
  const queueRef = useRef([]);
  const workingRef = useRef(false);
  const partialBusyRef = useRef(false);
  const finalizedRef = useRef(new Set());
  const downUntilRef = useRef(0);
  const uploadsRef = useRef(new Set());
  const warmedRef = useRef(false);

  const updateRows = useCallback((fn) => { const next = fn(rowsRef.current); rowsRef.current = next; setRows(next); }, []);
  const updateShots = useCallback((fn) => { const next = fn(shotsRef.current); shotsRef.current = next; setShots(next); }, []);
  const refreshSpeakers = useCallback(() => {
    const tr = trackerRef.current;
    setSpeakers(tr.speakers.map((s) => ({ id: s.id, label: tr.label(s.id), named: Boolean(s.name) })));
  }, []);

  // Saved voices: loaded once, used to seed each meeting's tracker.
  useEffect(() => {
    let alive = true;
    loadVoiceProfiles().then((p) => { if (alive) { voicesRef.current = p; setSavedVoices(p); } });
    return () => { alive = false; };
  }, []);

  const persistVoices = useCallback(() => {
    const p = trackerRef.current.profiles();
    voicesRef.current = p;
    setSavedVoices(p);
    saveVoiceProfiles(p).catch((e) => setNote(`Could not save the voice profile: ${e.message}`));
  }, []);

  // ── utterance results ──────────────────────────────────────────────
  const sendOptions = () => {
    const { languageHint, initialPrompt } = whisperLanguageFor(langRef.current);
    return { language: languageHint, prompt: initialPrompt };
  };

  const handleResult = useCallback((rowId, ev, res) => {
    const text = String(res?.text || "").trim();
    if (!text) { updateRows((rs) => rs.filter((r) => r.id !== rowId)); return; }
    const tr = trackerRef.current;
    let speakerId = null;
    if (Array.isArray(res.embedding) && res.embedding.length) {
      speakerId = tr.identify(res.embedding).speakerId;
    } else {
      // Too short for a voiceprint: assume the previous speaker if they were just talking.
      const prev = [...rowsRef.current].reverse().find((r) => r.id !== rowId && r.speakerId && !r.pending);
      if (prev && ev.startSec - prev.endSec < 1.5) speakerId = prev.speakerId;
    }
    if (res.embedder_error && !/shorter than/.test(res.embedder_error)) {
      setNote(`Speaker recognition is unavailable: the voice model could not be loaded (${String(res.embedder_error).slice(0, 120)}). It downloads once and needs internet. Captions still work and you can name speakers by hand.`);
    }
    updateRows((rs) => rs.map((r) => (r.id === rowId
      ? { ...r, text, pending: false, partial: false, speakerId, embedding: res.embedding || null }
      : r)));
    refreshSpeakers();
  }, [updateRows, refreshSpeakers]);

  const pump = useCallback(async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    try {
      while (queueRef.current.length) {
        const { ev, rowId } = queueRef.current.shift();
        if (Date.now() < downUntilRef.current) { updateRows((rs) => rs.filter((r) => r.id !== rowId)); continue; }
        try {
          const res = await liveTranscribe(encodeWav16(ev.samples), { ...sendOptions(), embed: ev.samples.length >= LIVE_RATE });
          setStatus("listening");
          handleResult(rowId, ev, res);
        } catch (err) {
          downUntilRef.current = Date.now() + DOWN_FOR_MS;
          setStatus("unavailable");
          setNote(`Live captions paused: ${err.message}`);
          updateRows((rs) => rs.filter((r) => r.id !== rowId));
        }
      }
    } finally {
      workingRef.current = false;
    }
  }, [handleResult, updateRows]);

  const onPartial = useCallback(async (ev) => {
    if (partialBusyRef.current || workingRef.current || queueRef.current.length || Date.now() < downUntilRef.current) return;
    partialBusyRef.current = true;
    try {
      const res = await liveTranscribe(encodeWav16(ev.samples), { ...sendOptions(), embed: false });
      if (finalizedRef.current.has(ev.id)) return;
      const text = String(res?.text || "").trim();
      const rowId = `u${ev.id}`;
      updateRows((rs) => {
        const has = rs.some((r) => r.id === rowId);
        if (!has && !text) return rs;
        if (has) return rs.map((r) => (r.id === rowId ? { ...r, text, endSec: ev.endSec, partial: true } : r));
        return [...rs, { id: rowId, startSec: ev.startSec, endSec: ev.endSec, text, speakerId: null, partial: true, pending: true }];
      });
    } catch { /* partials are best-effort; the final result is what counts */ } finally {
      partialBusyRef.current = false;
    }
  }, [updateRows]);

  const onFinal = useCallback((ev) => {
    finalizedRef.current.add(ev.id);
    const rowId = `u${ev.id}`;
    updateRows((rs) => (rs.some((r) => r.id === rowId)
      ? rs.map((r) => (r.id === rowId ? { ...r, startSec: ev.startSec, endSec: ev.endSec, partial: false, pending: true } : r))
      : [...rs, { id: rowId, startSec: ev.startSec, endSec: ev.endSec, text: "", speakerId: null, partial: false, pending: true }]));
    queueRef.current.push({ ev, rowId });
    while (queueRef.current.length > MAX_QUEUE) {          // the engine is behind: skip the oldest
      const dropped = queueRef.current.shift();
      updateRows((rs) => rs.filter((r) => r.id !== dropped.rowId));
    }
    pump();
  }, [pump, updateRows]);

  const handleEvents = useCallback((events) => {
    for (const ev of events) (ev.type === "final" ? onFinal(ev) : onPartial(ev));
  }, [onFinal, onPartial]);

  // ── microphone tap ────────────────────────────────────────────────
  const detach = useCallback(() => {
    const g = graphRef.current;
    graphRef.current = null;
    if (!g) return;
    try { g.node.onaudioprocess = null; g.src.disconnect(); g.node.disconnect(); g.gain.disconnect(); } catch { /* already gone */ }
    try { g.ctx.close(); } catch { /* already closed */ }
  }, []);

  // The first request of a recording can be a cold start (the local engine
  // unloads the summary model, loads Whisper and the voice model). Ask for one
  // second of silence up front so that happens before anyone speaks.
  const warmUp = useCallback(() => {
    if (warmedRef.current || !enabledRef.current) return;
    warmedRef.current = true;
    setNote("Loading the live captions engine…");
    liveTranscribe(encodeWav16(new Float32Array(LIVE_RATE)), { ...sendOptions(), embed: true })
      .then(() => setNote((n) => (n.startsWith("Loading the live") ? "" : n)))
      .catch((err) => { warmedRef.current = false; setNote(`Live captions engine did not start: ${err.message}`); });
  }, []);

  const attach = useCallback(() => {
    const stream = recorder.liveStreamRef?.current;
    if (!stream || graphRef.current) return;
    warmUp();
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const gain = ctx.createGain();
      gain.gain.value = 0;                       // the tap must not play the meeting back
      segRef.current = new UtteranceSegmenter();
      node.onaudioprocess = (e) => {
        if (recorder.phaseRef.current !== "recording") return;   // paused: the saved audio skips this too
        const buf = e.inputBuffer;
        let mono = buf.getChannelData(0);
        if (buf.numberOfChannels > 1) {
          const r = buf.getChannelData(1);
          const mix = new Float32Array(mono.length);
          for (let i = 0; i < mix.length; i++) mix[i] = (mono[i] + r[i]) / 2;
          mono = mix;
        }
        const down = downsampleTo16k(mono, ctx.sampleRate);
        timelineRef.current += down.length / LIVE_RATE;
        if (enabledRef.current && segRef.current) handleEvents(segRef.current.push(down));
      };
      src.connect(node); node.connect(gain); gain.connect(ctx.destination);
      graphRef.current = { ctx, src, node, gain };
      setStatus(enabledRef.current ? "listening" : "off");
    } catch (e) {
      console.warn("Live capture could not start:", e);
      setStatus("unavailable");
      setNote(`Live captions could not start: ${e.message}`);
    }
  }, [recorder.liveStreamRef, recorder.phaseRef, handleEvents, warmUp]);

  useEffect(() => {
    if (recorder.phase === "recording") attach();
    else if (recorder.phase !== "paused") detach();
  }, [recorder.phase, attach, detach]);
  useEffect(() => detach, [detach]);

  // ── session lifecycle ─────────────────────────────────────────────
  const reset = useCallback(() => {
    detach();
    segRef.current = null;
    timelineRef.current = 0;
    queueRef.current = [];
    finalizedRef.current = new Set();
    downUntilRef.current = 0;
    warmedRef.current = false;
    trackerRef.current = new SpeakerTracker({ profiles: voicesRef.current });
    rowsRef.current = []; setRows([]);
    for (const s of shotsRef.current) if (s.url) URL.revokeObjectURL(s.url);
    shotsRef.current = []; setShots([]);
    setSpeakers([]); setNote(""); setShotError("");
    setStatus(enabledRef.current ? "listening" : "off");
    loadVoiceProfiles().then((p) => { voicesRef.current = p; setSavedVoices(p); });
  }, [detach]);

  // Stop: classify the utterance in progress, stop listening. Results still
  // arrive afterwards; settle() waits for them.
  const flush = useCallback(() => {
    if (segRef.current && enabledRef.current) handleEvents(segRef.current.flush());
    detach();
  }, [handleEvents, detach]);

  const settle = useCallback(async (timeoutMs = 10_000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (!workingRef.current && !queueRef.current.length && !partialBusyRef.current && uploadsRef.current.size === 0) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }, []);

  const snapshot = useCallback(() => {
    const tr = trackerRef.current;
    const utterances = rowsRef.current
      .filter((r) => !r.pending && r.text)
      .map((r) => ({ startSec: r.startSec, endSec: r.endSec, text: r.text, speaker: r.speakerId ? tr.label(r.speakerId) : null }));
    const screenshots = shotsRef.current
      .filter((s) => s.uploaded)
      .map((s) => ({ id: s.id, ext: s.ext, t: s.t, caption: s.caption || "", width: s.width, height: s.height }));
    return { utterances, screenshots };
  }, []);

  // Throw away everything of the current recording (Stop & Delete).
  const discard = useCallback(() => {
    for (const s of shotsRef.current) if (s.uploaded) deleteScreenshot(s.id);
    reset();
    setStatus("off");
  }, [reset]);

  // ── speakers ──────────────────────────────────────────────────────
  // Name a whole speaker: teaches the voice, relabels every line of theirs.
  const nameSpeaker = useCallback((speakerId, name) => {
    const res = trackerRef.current.assign(speakerId, name);
    if (res.mergedFrom) updateRows((rs) => rs.map((r) => (r.speakerId === res.mergedFrom ? { ...r, speakerId: res.speakerId } : r)));
    refreshSpeakers();
    persistVoices();
  }, [updateRows, refreshSpeakers, persistVoices]);

  // Fix one line: it belongs to an existing speaker, or to a new person `name`.
  const assignRow = useCallback((rowId, target) => {
    const tr = trackerRef.current;
    const row = rowsRef.current.find((r) => r.id === rowId);
    if (!row) return;
    let sid = target.speakerId;
    if (sid) {
      if (row.embedding) tr.reinforce(sid, row.embedding);
    } else {
      sid = tr.spawn(row.embedding);
      if (target.name) { sid = tr.assign(sid, target.name).speakerId; persistVoices(); }
    }
    updateRows((rs) => rs.map((r) => (r.id === rowId ? { ...r, speakerId: sid } : r)));
    refreshSpeakers();
  }, [updateRows, refreshSpeakers, persistVoices]);

  const removeRow = useCallback((rowId) => updateRows((rs) => rs.filter((r) => r.id !== rowId)), [updateRows]);

  const forgetVoice = useCallback((profileId) => {
    trackerRef.current.forgetProfile(profileId);
    persistVoices();
  }, [persistVoices]);

  // ── screenshots ───────────────────────────────────────────────────
  const takeScreenshot = useCallback(async () => {
    const ph = recorder.phaseRef.current;
    if (ph !== "recording" && ph !== "paused") return;
    setShotBusy(true); setShotError("");
    const t = timelineRef.current;
    try {
      const { blob, width, height } = await captureScreenshot(settingsRef.current?.video_source);
      const id = newScreenshotId();
      const shot = { id, t, caption: "", ext: blob.type.includes("png") ? "png" : "jpg", width, height, url: URL.createObjectURL(blob), uploaded: false };
      updateShots((ss) => [...ss, shot]);
      const p = uploadScreenshot(id, blob)
        .then((r) => updateShots((ss) => ss.map((s) => (s.id === id ? { ...s, uploaded: true, ext: r?.ext || s.ext } : s))))
        .catch((e) => { updateShots((ss) => ss.map((s) => (s.id === id ? { ...s, error: e.message } : s))); setShotError(`Screenshot not saved: ${e.message}`); });
      uploadsRef.current.add(p);
      p.finally(() => uploadsRef.current.delete(p));
    } catch (e) {
      setShotError(e?.message || String(e));
    } finally {
      setShotBusy(false);
    }
  }, [recorder.phaseRef, updateShots]);

  const takeRef = useRef(takeScreenshot); takeRef.current = takeScreenshot;
  const recordingActive = recorder.phase === "recording" || recorder.phase === "paused";
  useEffect(() => {
    const L = typeof window !== "undefined" ? window.lexees : null;
    if (!recordingActive || !L?.setScreenshotHotkey) return undefined;
    L.setScreenshotHotkey(true).catch(() => {});
    const off = L.onScreenshotHotkey?.(() => takeRef.current());
    return () => { off?.(); L.setScreenshotHotkey(false).catch(() => {}); };
  }, [recordingActive]);

  const setShotCaption = useCallback((id, caption) => updateShots((ss) => ss.map((s) => (s.id === id ? { ...s, caption } : s))), [updateShots]);
  const removeShot = useCallback((id) => {
    const s = shotsRef.current.find((x) => x.id === id);
    if (s?.url) URL.revokeObjectURL(s.url);
    deleteScreenshot(id);
    updateShots((ss) => ss.filter((x) => x.id !== id));
  }, [updateShots]);

  return {
    enabled, status, note, setNote,
    rows, speakers, savedVoices, shots, shotBusy, shotError, setShotError,
    reset, flush, settle, snapshot, discard,
    nameSpeaker, assignRow, removeRow, forgetVoice,
    takeScreenshot, setShotCaption, removeShot,
    getTimeline: () => timelineRef.current,
  };
}
