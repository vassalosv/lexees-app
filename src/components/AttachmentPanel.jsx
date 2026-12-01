import { useRef, useState } from "react";
import { FileIcon, PaperclipIcon, XIcon } from "./icons.jsx";
import { MAX_ATTACH_BYTES } from "../lib/constants.js";
import { fmtSize } from "../lib/format.js";
import { useT } from "../hooks/useI18n.js";

// --- AttachmentPanel ---
// Renders attached files for a meeting and allows adding/removing them.
export default function AttachmentPanel({ attachments, onAdd, onRemove }) {
  const tr = useT();
  const inputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const [err, setErr] = useState("");

  const handleFiles = (files) => {
    setErr("");
    for (const file of files) {
      if (file.size > MAX_ATTACH_BYTES) {
        setErr(tr("attachment_too_large", { name: file.name }));
        continue;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        onAdd({ id: Date.now() + Math.random(), name: file.name, type: file.type, size: file.size, data: e.target.result });
      };
      reader.readAsDataURL(file);
    }
  };

  const isImage = (type) => (type || "").startsWith("image/");

  return (
    <section className="mt-4 mb-2" aria-label={tr("attachments")}>
      <div className="eyebrow row mb-2">
        <PaperclipIcon />
        {tr("attachments")} {attachments.length > 0 && <span className="dim" style={{ fontWeight: 400 }}>({attachments.length})</span>}
      </div>

      {attachments.length > 0 && (
        <div className="attach-grid">
          {attachments.map((att) => (
            <div key={att.id} className="attach-card">
              {isImage(att.type) ? (
                <a href={att.data} download={att.name} title={att.name}>
                  <img src={att.data} alt={att.name} />
                </a>
              ) : (
                <a href={att.data} download={att.name} title={att.name} className="attach-file">
                  <span className="text-accent" aria-hidden="true"><FileIcon /></span>
                  <span className="truncate">{att.name}</span>
                </a>
              )}
              <div className="attach-foot">
                <span className="truncate" style={{ maxWidth: 100 }}>{isImage(att.type) ? att.name : fmtSize(att.size, 0)}</span>
                <button type="button" className="btn-bare text-danger" onClick={() => onRemove(att.id)}
                  aria-label={tr("remove_attachment_named", { name: att.name })} title={tr("remove_attachment")}>
                  <XIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <button
        type="button"
        className={`dropzone${dragOver ? " is-over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); handleFiles(Array.from(e.dataTransfer.files)); }}
        onClick={() => inputRef.current?.click()}
      >
        <PaperclipIcon />
        <span>{tr("attach_hint")}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden-input"
        accept="image/*,application/pdf,.doc,.docx,.txt,.csv,.xlsx,.xls"
        onChange={(e) => { handleFiles(Array.from(e.target.files)); e.target.value = ""; }}
      />
      {err && <div className="text-xs text-danger mt-2" role="alert">{err}</div>}
    </section>
  );
}
