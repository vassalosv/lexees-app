import { useRef, useState } from "react";
import { LANGS } from "../lib/constants.js";
import { fmtTime } from "../lib/format.js";
import { aiEngineLabel } from "../lib/i18n.js";
import { downloadBlob } from "../lib/download.js";
import { AudioIcon, CameraIcon, DownloadIcon, FileIcon, LogoIcon, MicIcon, PauseIcon, PlayIcon, PlusIcon, StopIcon, XIcon } from "../components/icons.jsx";
import LivePanel from "../components/LivePanel.jsx";
import LiveWaveform from "../components/LiveWaveform.jsx";
import { Toggle } from "../components/Field.jsx";
import VideoSourcePicker, { canPickCaptureSource } from "../components/VideoSourcePicker.jsx";
import MeetingView from "./MeetingView.jsx";
import { useT } from "../hooks/useI18n.js";

function Banner({ kind, children, onDismiss }) {
  const tr = useT();
  return (
    <div className={`alert alert-${kind} mb-4`} role={kind === "danger" ? "alert" : "status"}>
      <div className="alert-body">{children}</div>
      {onDismiss && <button type="button" className="btn-bare" onClick={onDismiss} aria-label={tr("dismiss")}><XIcon /></button>}
    </div>
  );
}

// Record flow: idle (devices, language, start/import) -> recording/paused ->
// transcribing -> processing -> done (the saved meeting, via MeetingView).
export default function RecordView({ recorder, pipeline, live, onNewRecording, lang, onLangChange, settings, updateSettings, devices, currentEntryId, history, meetingProps, onOpenSettings, onRequestCancel, onReset }) {
  const tr = useT();
  const importRef = useRef(null);
  const [settingsError, setSettingsError] = useState("");
  const saveSetting = (patch) => {
    setSettingsError("");
    updateSettings(patch).catch((e) => setSettingsError(e.message));
  };
  const { phase, elapsed, micStatus, audioBlob } = recorder;
  const p = pipeline;
  const langInfo = LANGS.find((l) => l.code === lang) || LANGS[0];
  const isLive = phase === "recording";

  if (phase === "idle") {
    return (
      <div className="record-idle">
        {p.error && <Banner kind="danger">{p.error}</Banner>}
        {p.canRetryTranscription && p.recordingId && (
          <div className="card" style={{ width: "100%", maxWidth: 520, textAlign: "left" }}>
            <div className="text-sm muted mb-2">{tr("recording_safe")}</div>
            <audio controls className="media-player" src={`/api/recordings/${encodeURIComponent(p.recordingId)}`} aria-label={tr("meeting_audio")} />
            <button type="button" className="btn btn-primary" onClick={p.retryTranscription}>{tr("retry_transcription")}</button>
          </div>
        )}
        {p.recordingSaveError && <Banner kind="warning">{p.recordingSaveError}</Banner>}
        {p.videoSaveError && <Banner kind="warning">{p.videoSaveError}</Banner>}
        {settingsError && <Banner kind="danger" onDismiss={() => setSettingsError("")}>{settingsError}</Banner>}

        <LogoIcon size={56} />
        <button type="button" className="record-status" onClick={onOpenSettings} title={tr("change_engines")}>
          {settings?.transcription_engine === "openai" ? "OpenAI Whisper"
            : settings?.transcription_engine === "assemblyai" ? "AssemblyAI"
            : tr("local_whisper")}
          {"  ·  "}
          {aiEngineLabel(settings?.ai_engine || "local", tr)}
        </button>

        <div className="record-controls">
          <select className="select" value={lang} onChange={(e) => onLangChange(e.target.value)} aria-label={tr("meeting_language")}>
            {LANGS.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label}</option>)}
          </select>
        </div>
        <div className="record-controls">
          <select className="select" value={settings?.mic_device_id || ""} aria-label={tr("microphone")}
            onChange={(e) => saveSetting({ mic_device_id: e.target.value })}>
            <option value="">{tr("default_mic")}</option>
            {devices.audioInputs.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>{d.label || `${tr("microphone")} ${i + 1}`}</option>
            ))}
          </select>
          {devices.micLabelsBlocked && (
            <button type="button" className="btn btn-ghost" onClick={devices.revealDeviceNames} title={tr("show_names_hint")}>{tr("show_names")}</button>
          )}
        </div>
        <div className="record-controls" style={{ justifyContent: "center", gap: 20 }}>
          <label className="row text-sm muted" title={tr("system_audio_hint")}>
            <Toggle checked={settings?.capture_system_audio} label={tr("system_audio")}
              onChange={(v) => saveSetting({ capture_system_audio: v })} />
            {tr("system_audio")}
          </label>
          <label className="row text-sm muted" title={tr("record_video_hint")}>
            <Toggle checked={settings?.record_video} label={tr("record_video")}
              onChange={(v) => saveSetting({ record_video: v })} />
            {tr("record_video")}
          </label>
          <label className="row text-sm muted" title={tr("live_captions_hint")}>
            <Toggle checked={settings?.live_captions !== false} label={tr("live_captions")}
              onChange={(v) => saveSetting({ live_captions: v })} />
            {tr("live_captions")}
          </label>
        </div>
        {settings?.record_video && canPickCaptureSource() && (
          <div className="record-source">
            <VideoSourcePicker compact value={settings?.video_source} onChange={(v) => saveSetting({ video_source: v })} />
          </div>
        )}

        <button type="button" className="btn btn-primary btn-lg" onClick={p.startRecording}>
          <MicIcon /> {tr("start_recording")}
        </button>
        <span className="mono dim text-xs">{tr("or")}</span>
        <button type="button" className="btn btn-accent-outline" onClick={() => importRef.current?.click()} title={tr("import_audio_hint")}>
          <FileIcon /> {tr("import_audio")}
        </button>
        <input
          ref={importRef}
          type="file"
          className="hidden-input"
          accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac,.mp4,.aac,.aif,.aiff"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";  // allow re-importing the same file
            if (f) p.importAudioFromDisk(f);
          }}
        />
      </div>
    );
  }

  if (phase === "recording" || phase === "paused") {
    return (
      <div className="stack">
        {recorder.videoNotice && <Banner kind="warning">{recorder.videoNotice}</Banner>}
        <div className={`card record-card${isLive ? " is-live" : ""}`}>
          <div className="row" style={{ justifyContent: "center", marginBottom: 16 }}>
            <span className={`rec-dot${isLive ? " live" : ""}`} aria-hidden="true" />
            <span className="rec-timer" aria-live="off">{fmtTime(elapsed)}</span>
            <span className={`rec-state${isLive ? " live" : ""}`}>{isLive ? tr("recording") : tr("paused")}</span>
            <span className="dim" title={langInfo.label}>{langInfo.flag}</span>
          </div>
          <LiveWaveform isRecording={isLive} isPaused={phase === "paused"} />
          <div className="mono text-xs mt-2" style={{ minHeight: 18, color: micStatus === "listening" ? "var(--success)" : micStatus === "denied" || micStatus === "error" ? "var(--danger)" : "var(--text-dim)" }}>
            {micStatus && tr(`mic_${micStatus}`)}
          </div>
          <div className="row mt-4" style={{ justifyContent: "center", gap: 12 }}>
            {isLive
              ? <button type="button" className="btn btn-ghost" onClick={recorder.pause}><PauseIcon /> {tr("pause")}</button>
              : <button type="button" className="btn btn-accent-outline" onClick={recorder.resume}><PlayIcon /> {tr("resume")}</button>}
            <button type="button" className="btn btn-accent-outline" onClick={live.takeScreenshot} disabled={live.shotBusy}
              title={`${tr("take_screenshot_hint")}${window.lexees?.setScreenshotHotkey ? ` ${tr("screenshot_hotkey")}.` : ""}`}>
              <CameraIcon /> {tr("take_screenshot")}{live.shots.length > 0 ? ` (${live.shots.length})` : ""}
            </button>
            <button type="button" className="btn btn-primary" onClick={p.stopRecording}><StopIcon /> {tr("stop_transcribe")}</button>
            <button type="button" className="btn btn-accent-outline" onClick={p.stopAndKeepAudio} title={tr("keep_audio_hint")}>
              <AudioIcon /> {tr("keep_audio_only")}
            </button>
            <button type="button" className="btn btn-danger-outline" onClick={onRequestCancel} title={tr("stop_delete_hint")}>
              <XIcon /> {tr("stop_delete")}
            </button>
          </div>
        </div>
        <LivePanel live={live} />
      </div>
    );
  }

  if (phase === "transcribing") {
    const cp = p.chunkProgress;
    const title = !cp ? tr("transcribing")
      : cp.phase === "transcribing" ? tr("transcribing_chunk", { i: cp.index, n: cp.total })
      : cp.phase === "decoding" ? tr("decoding_audio")
      : cp.phase === "resampling" ? tr("resampling_audio")
      : cp.phase === "slicing" ? tr("slicing_audio", { i: cp.index, n: cp.total })
      : tr("preparing_chunks");
    return (
      <div className="phase-panel" role="status">
        <div className="spinner" aria-hidden="true" />
        <h2>{title}</h2>
        <p className="muted">{cp ? tr("chunked_hint") : tr("transcribing_hint")}</p>
        {cp && cp.total > 0 && cp.phase === "transcribing" && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={cp.total} aria-valuenow={cp.index}>
            <div className="progress-bar" style={{ width: `${(cp.index / cp.total) * 100}%` }} />
          </div>
        )}
      </div>
    );
  }

  if (phase === "processing") {
    return (
      <div className="phase-panel" role="status">
        <div className="spinner" aria-hidden="true" />
        <h2>{tr("analyzing_with", { label: aiEngineLabel(settings?.ai_engine || "local", tr) })}</h2>
        <p className="muted">{tr("generating_notes")}</p>
        <div className="card transcript-peek">
          <div className="eyebrow mb-2">{tr("transcript")}</div>
          {p.fullTranscript}
        </div>
      </div>
    );
  }

  // done
  const entry = history.find((m) => m.id === currentEntryId);
  const meeting = entry || (p.summary ? {
    id: currentEntryId || "session", title: p.summary.title, summary: p.summary, transcript: p.fullTranscript,
    segments: p.segments, duration: elapsed, lang, date: new Date().toISOString(), recording_id: p.recordingId, cost: p.meetingCost,
  } : null);
  const downloadAudio = () => {
    const ext = audioBlob.type.includes("ogg") ? "ogg" : "webm";
    downloadBlob(audioBlob, `${(meeting?.title || "recording").toLowerCase().replace(/[^a-zα-ωά-ώ0-9]+/gi, "-").slice(0, 40)}.${ext}`);
  };
  return (
    <div>
      {p.error && <Banner kind="danger">{p.error}</Banner>}
      {p.canRetrySummary && (
        <div className="row mb-4">
          <button type="button" className="btn btn-primary" onClick={p.retrySummary}>{tr("retry_summary")}</button>
        </div>
      )}
      {p.warning && <Banner kind="warning" onDismiss={() => p.setWarning("")}>{p.warning}</Banner>}
      {p.videoSaveError && <Banner kind="warning">{p.videoSaveError}</Banner>}
      <div className="new-rec-bar">
        <span className="hint">{tr("new_recording_hint")}</span>
        <button type="button" className="btn-new" onClick={onNewRecording || onReset}><PlusIcon /> {tr("new_recording_cta")}</button>
      </div>
      {meeting && (
        <MeetingView
          {...meetingProps}
          meeting={{ ...meeting, cost: meeting.cost || p.meetingCost }}
          notice={meeting.summary ? `✓ ${tr("saved_to_library")}` : `✓ ${tr("audio_saved_to_library")}`}
          extraActions={audioBlob && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={downloadAudio}><DownloadIcon /> {tr("download_audio")}</button>
          )}
        />
      )}
    </div>
  );
}
