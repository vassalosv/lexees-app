import { useEffect, useRef } from "react";

// Modal yes/no dialog. Escape or a backdrop click cancels; focus starts on
// the cancel button so Enter never confirms a destructive action by accident.
export default function ConfirmDialog({ open, title, children, cancelLabel, confirmLabel, onCancel, onConfirm, danger = false }) {
  const cancelRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") onCancel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <>
      <div className="modal-backdrop" onClick={onCancel} />
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
        <div className="modal-title" id="confirm-dialog-title">
          {danger && <span aria-hidden="true" style={{ color: "var(--danger)", fontSize: 20 }}>⚠</span>}
          <span>{title}</span>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" style={{ padding: "10px 20px" }} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} style={{ padding: "10px 20px" }} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </>
  );
}
