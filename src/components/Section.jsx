import { CopyIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// Summary card with a colored left rule and a copy button.
export default function Section({ label, accentColor, onCopy, copied, children }) {
  const tr = useT();
  return (
    <section className="section" style={{ "--section-color": accentColor }} aria-label={label}>
      <div className="row-between mb-2">
        <span className="section-label">{label}</span>
        {onCopy && (
          <button type="button" className={`btn-bare text-sm row ${copied ? "text-success" : ""}`} onClick={onCopy} aria-label={`${tr("copy")}: ${label}`}>
            <CopyIcon /> {copied ? tr("copied") : tr("copy")}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}
