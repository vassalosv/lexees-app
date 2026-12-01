import { useId } from "react";
import { EyeIcon, EyeOffIcon, TrashIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// Secret input. Stored values are never read back; `stored` is the server's
// has_<key> boolean, and onClear removes the stored value.
export default function KeyField({ label, placeholder, value, onChange, stored, show, onToggleShow, onClear, hint }) {
  const tr = useT();
  const id = useId();
  return (
    <div className="field">
      <div className="row-between">
        <label className="field-label" htmlFor={id}>{label}</label>
        <span className={`text-xs ${stored ? "text-success" : "dim"}`}>{stored ? `● ${tr("stored")}` : `○ ${tr("not_set")}`}</span>
      </div>
      <div className="key-wrap">
        <input
          id={id}
          className="input input-mono"
          type={show ? "text" : "password"}
          placeholder={stored ? tr("key_keep_placeholder") : placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <div className="key-actions">
          <button type="button" className="btn-bare" onClick={onToggleShow} aria-label={show ? tr("hide") : tr("show")} title={show ? tr("hide") : tr("show")}>
            {show ? <EyeOffIcon /> : <EyeIcon />}
          </button>
          {stored && (
            <button type="button" className="btn-bare text-danger" onClick={onClear} aria-label={tr("clear_stored_key")} title={tr("clear_stored_key")}>
              <TrashIcon />
            </button>
          )}
        </div>
      </div>
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}
