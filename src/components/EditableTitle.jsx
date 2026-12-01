import { useEffect, useRef, useState } from "react";
import { PencilIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// --- EditableTitle --- click (or Enter/Space) to rename; Enter saves, Escape cancels.
export default function EditableTitle({ title, onSave }) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef(null);

  useEffect(() => { setDraft(title); }, [title]);
  useEffect(() => { if (editing && inputRef.current) inputRef.current.focus(); }, [editing]);

  const commit = () => {
    const t = draft.trim();
    if (t && t !== title) onSave(t);
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        className="title-input"
        aria-label={tr("rename")}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") { setDraft(title); setEditing(false); }
        }}
      />
    );
  }

  return (
    <button type="button" className="title-display" onClick={() => setEditing(true)} title={tr("click_to_rename")}>
      <span>{title || tr("recording_notes")}</span>
      <span className="pencil" aria-hidden="true"><PencilIcon /></span>
    </button>
  );
}
