import { useEffect, useState } from "react";
import { Field, ToggleRow } from "../../components/Field.jsx";
import { loadVoiceProfiles, saveVoiceProfiles } from "../../lib/api.js";
import { useT } from "../../hooks/useI18n.js";
import VideoSourcePicker, { canPickCaptureSource } from "../../components/VideoSourcePicker.jsx";

export function DevicesPage({ settings, save, devices }) {
  const tr = useT();
  return (
    <>
      <Field label={tr("microphone")} htmlFor="mic-select">
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <select id="mic-select" className="select" value={settings.mic_device_id || ""} onChange={(e) => save({ mic_device_id: e.target.value })}>
            <option value="">{tr("default_mic")}</option>
            {devices.audioInputs.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>{d.label || `${tr("microphone")} ${i + 1}`}</option>
            ))}
          </select>
          {devices.micLabelsBlocked && (
            <button type="button" className="btn btn-ghost" onClick={devices.revealDeviceNames} title={tr("show_names_hint")}>{tr("show_names")}</button>
          )}
        </div>
      </Field>
      <div className="subcard">
        <ToggleRow title={tr("system_audio")} hint={tr("system_audio_hint")} checked={settings.capture_system_audio}
          onChange={(v) => save({ capture_system_audio: v })} />
      </div>
      <div className="subcard">
        <ToggleRow title={tr("live_captions")} hint={tr("live_captions_hint")} checked={settings.live_captions !== false}
          onChange={(v) => save({ live_captions: v })} />
      </div>
      <VoiceProfiles />
    </>
  );
}

// Voices Lexees learned from speakers the user named during meetings.
function VoiceProfiles() {
  const tr = useT();
  const [profiles, setProfiles] = useState(null);
  useEffect(() => { loadVoiceProfiles().then(setProfiles); }, []);
  const remove = async (id) => {
    const next = (profiles || []).filter((p) => p.id !== id);
    setProfiles(next);
    try { await saveVoiceProfiles(next); } catch { loadVoiceProfiles().then(setProfiles); }
  };
  return (
    <div className="subcard">
      <div style={{ fontWeight: 600 }}>{tr("voice_profiles")}</div>
      <div className="text-xs dim mb-2">{tr("voice_profiles_hint")}</div>
      {profiles && profiles.length === 0 && <div className="text-sm dim" style={{ fontStyle: "italic" }}>{tr("no_voice_profiles")}</div>}
      {(profiles || []).map((p) => (
        <div key={p.id} className="row-between" style={{ padding: "4px 0" }}>
          <span>{p.name}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(p.id)}>{tr("remove")}</button>
        </div>
      ))}
    </div>
  );
}

// Video capture settings. The source picker needs Electron's desktopCapturer;
// the web build records the default screen / lets the browser ask.
export function VideoPage({ settings, save }) {
  const tr = useT();
  return (
    <>
      <div className="subcard">
        <ToggleRow title={tr("record_video")} hint={tr("record_video_hint")} checked={settings.record_video}
          onChange={(v) => save({ record_video: v })} />
      </div>
      {settings.record_video && (
        <Field label={tr("video_source")} hint={canPickCaptureSource() ? tr("video_source_hint") : tr("video_source_web_hint")}>
          <VideoSourcePicker value={settings.video_source} onChange={(v) => save({ video_source: v })} />
        </Field>
      )}
    </>
  );
}
