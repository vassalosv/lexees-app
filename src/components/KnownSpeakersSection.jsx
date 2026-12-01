import { useCallback, useEffect, useState } from "react";
import { TrashIcon } from "./icons.jsx";
import { listKnownSpeakers, uploadKnownSpeaker, deleteKnownSpeaker } from "../lib/api.js";
import { fmtSize } from "../lib/format.js";
import { useT } from "../hooks/useI18n.js";

// --- Known speakers section ---
// List/upload/delete audio samples that will be sent as known_speaker_references[]
// on OpenAI diarize requests. Only rendered when engine=openai + diarize=on.
export default function KnownSpeakersSection() {
  const tr = useT();
  const [list, setList] = useState([]);
  const [name, setName] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err,  setErr]  = useState("");
  const [flash, setFlash] = useState("");

  const refresh = useCallback(async () => {
    try { setList(await listKnownSpeakers()); }
    catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const add = async () => {
    setErr(""); setFlash("");
    const trimmed = name.trim();
    if (!/^[A-Za-z0-9 _-]{1,32}$/.test(trimmed)) {
      setErr(tr("speaker_name_invalid"));
      return;
    }
    if (!file) { setErr(tr("speaker_pick_file")); return; }
    setBusy(true);
    try {
      await uploadKnownSpeaker(trimmed, file);
      setName(""); setFile(null);
      setFlash(tr("saved_name", { name: trimmed }));
      setTimeout(() => setFlash(""), 1500);
      await refresh();
    } catch (e) {
      // Server returns JSON on error; try to pull out the message.
      let msg = e.message || "Upload failed";
      try { const parsed = JSON.parse(msg); msg = parsed?.error?.message || msg; } catch { /* plain text */ }
      setErr(msg);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (n) => {
    setErr("");
    try { await deleteKnownSpeaker(n); await refresh(); }
    catch (e) { setErr(e.message); }
  };

  return (
    <div className="subcard mt-4">
      <div className="field-label">{tr("known_speakers")} <span className="dim" style={{ fontWeight: 400, textTransform: "none" }}>({tr("known_speakers_scope")})</span></div>
      <div className="field-hint mb-2">{tr("known_speakers_hint")}</div>

      {list.length === 0 ? (
        <div className="text-xs dim" style={{ padding: "8px 0", fontStyle: "italic" }}>{tr("no_samples")}</div>
      ) : (
        <div className="stack mb-2" style={{ gap: 4 }}>
          {list.map((s) => (
            <div key={s.name} className="model-row" style={{ marginBottom: 0, padding: "6px 10px" }}>
              <div className="grow">
                <div className="text-sm" style={{ fontWeight: 600 }}>{s.name}</div>
                <div className="mono dim" style={{ fontSize: 10 }}>{s.ext.toUpperCase()} · {fmtSize(s.size)}</div>
              </div>
              <button type="button" className="btn-bare text-danger" onClick={() => remove(s.name)}
                aria-label={tr("remove_sample_named", { name: s.name })} title={tr("remove_sample")}>
                <TrashIcon />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="row" style={{ flexWrap: "nowrap", alignItems: "stretch" }}>
        <input
          type="text"
          className="input"
          aria-label={tr("speaker_name")}
          placeholder={tr("speaker_name_placeholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={32}
        />
        <label className="btn btn-ghost" style={{ fontSize: 12 }}>
          {file ? file.name.slice(0, 18) + (file.name.length > 18 ? "…" : "") : tr("choose_audio")}
          <input
            type="file"
            className="hidden-input"
            accept="audio/wav,audio/wave,audio/mpeg,audio/mp3,audio/mp4,audio/m4a,audio/webm,audio/ogg"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
        </label>
        <button type="button" className="btn btn-primary" onClick={add} disabled={busy || !name.trim() || !file}>
          {busy ? "…" : tr("add")}
        </button>
      </div>

      {flash && <div className="text-xs text-success mt-2">{flash}</div>}
      {err   && <div className="text-xs text-danger mt-2" role="alert">{err}</div>}
    </div>
  );
}
