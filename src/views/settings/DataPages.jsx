import { useEffect, useState } from "react";
import { Field } from "../../components/Field.jsx";
import KeyField from "../../components/KeyField.jsx";
import OpenDataFolderButton from "../../components/OpenDataFolderButton.jsx";
import { useT } from "../../hooks/useI18n.js";

export function DataPage({ settings, save }) {
  const tr = useT();
  const [dir, setDir] = useState(settings.data_dir || "");
  useEffect(() => { setDir(settings.data_dir || ""); }, [settings.data_dir]);
  const canBrowse = typeof window !== "undefined" && window.lexees?.pickFolder;
  const dirty = dir.trim() !== (settings.data_dir || "");
  return (
    <>
      <Field label={tr("data_folder")} htmlFor="data-dir" hint={tr("data_folder_hint")}>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input id="data-dir" type="text" className="input input-mono" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="~/.lexees" />
          {canBrowse && (
            <button type="button" className="btn btn-ghost" onClick={async () => {
              const picked = await window.lexees.pickFolder(dir || undefined);
              if (picked) setDir(picked);
            }}>{tr("browse")}</button>
          )}
          <button type="button" className="btn btn-primary" disabled={!dirty} onClick={() => save({ data_dir: dir.trim() })}>{tr("save")}</button>
        </div>
      </Field>
      <OpenDataFolderButton />
    </>
  );
}

const KEYS = [
  { field: "openai_key", label: "OpenAI API Key", placeholder: "sk-..." },
  { field: "anthropic_key", label: "Anthropic API Key", placeholder: "sk-ant-..." },
  { field: "assemblyai_key", label: "AssemblyAI API Key", placeholder: "32-character key from assemblyai.com/dashboard" },
  { field: "hf_token", labelKey: "hf_token_label", placeholder: "hf_...", hintKey: "hf_token_hint" },
];

export function KeysPage({ settings, save }) {
  const tr = useT();
  const [values, setValues] = useState({});
  const [shown, setShown] = useState({});
  const typed = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));

  const saveKeys = async () => {
    if (await save(typed)) setValues({});
  };

  return (
    <>
      <div className="alert alert-info mb-4">{tr("keys_optional_note")}</div>
      {KEYS.map((k) => (
        <KeyField
          key={k.field}
          label={k.label || tr(k.labelKey)}
          placeholder={k.placeholder}
          value={values[k.field] || ""}
          onChange={(v) => setValues((s) => ({ ...s, [k.field]: v }))}
          stored={settings[`has_${k.field}`]}
          show={Boolean(shown[k.field])}
          onToggleShow={() => setShown((s) => ({ ...s, [k.field]: !s[k.field] }))}
          onClear={() => save({ [k.field]: null })}
          hint={k.hintKey ? tr(k.hintKey) : undefined}
        />
      ))}
      <button type="button" className="btn btn-primary" disabled={Object.keys(typed).length === 0} onClick={saveKeys}>{tr("save_keys")}</button>
    </>
  );
}

// Scan <data>/summaries and /recordings for files missing from history and
// merge them back after the user confirms the preview.
export function RecoverPage({ onRecoverHistory }) {
  const tr = useT();
  const [phase, setPhase] = useState("idle");   // idle | scanning | preview | merged
  const [candidates, setCandidates] = useState([]);
  const [err, setErr] = useState("");

  const scan = async () => {
    setErr("");
    setPhase("scanning");
    try {
      const r = await fetch("/api/recover-history");
      if (!r.ok) throw new Error(`Server returned ${r.status}`);
      const data = await r.json();
      setCandidates(data.recovered || []);
      setPhase("preview");
    } catch (e) {
      setErr(e.message || tr("recover_failed"));
      setPhase("idle");
    }
  };

  const confirm = async () => {
    try {
      await onRecoverHistory(candidates);
      setPhase("merged");
      setTimeout(() => { setPhase("idle"); setCandidates([]); }, 2500);
    } catch (e) {
      setErr(e.message || tr("recover_failed"));
    }
  };

  return (
    <div className="subcard">
      <div className="field-hint mb-4">{tr("recover_hint")}</div>
      {phase === "idle" && <button type="button" className="btn btn-accent-outline" onClick={scan}>{tr("scan_disk")}</button>}
      {phase === "scanning" && <div className="mono muted text-sm" role="status">{tr("scanning")}</div>}
      {phase === "preview" && (candidates.length === 0 ? (
        <div className="text-sm text-success">✓ {tr("recover_none")}</div>
      ) : (
        <>
          <div className="text-sm mb-2">{tr("recover_found", { n: candidates.length })}</div>
          <div className="recover-list">
            {candidates.slice(0, 30).map((c) => (
              <div key={c.id} className="row-between mono text-xs muted" style={{ padding: "2px 0", flexWrap: "nowrap" }}>
                <span className="truncate">{c.audio_only ? "🎙️" : "📝"} {c.title}</span>
                <span className="dim">{new Date(c.date).toLocaleDateString()}</span>
              </div>
            ))}
            {candidates.length > 30 && <div className="text-xs dim" style={{ fontStyle: "italic" }}>{tr("and_n_more", { n: candidates.length - 30 })}</div>}
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={confirm}>{tr("add_n_meetings", { n: candidates.length })}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setPhase("idle"); setCandidates([]); }}>{tr("cancel")}</button>
          </div>
        </>
      ))}
      {phase === "merged" && <div className="text-sm text-success mono">✓ {tr("recover_merged")}</div>}
      {err && <div className="text-xs text-danger mt-2" role="alert">{err}</div>}
    </div>
  );
}
