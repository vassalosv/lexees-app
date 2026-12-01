import { useState } from "react";
import { fmtCost } from "../lib/cost.js";
import { useT } from "../hooks/useI18n.js";

// --- CostBadge --- pill with the meeting's API cost; click for a breakdown.
export default function CostBadge({ cost }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  if (!cost || cost.total === 0) return null;
  return (
    <div className="menu-wrap">
      <button
        type="button"
        className="badge badge-accent mono"
        style={{ fontSize: 11, padding: "4px 11px", cursor: "pointer" }}
        aria-expanded={open}
        title={tr("cost_breakdown")}
        onClick={() => setOpen((o) => !o)}
      >
        {fmtCost(cost.total)}
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 290 }} />
          <div className="popover">
            <div className="eyebrow mb-2">{tr("cost_breakdown")}</div>
            <div className="row-between muted mb-2">
              <span>{tr("ai_analysis")}</span>
              <span style={{ color: "var(--text)" }}>{fmtCost(cost.aiCost)}</span>
            </div>
            {cost.inputTokens > 0 && (
              <div className="dim" style={{ fontSize: 10, marginBottom: 4, paddingLeft: 10 }}>
                {tr("tokens_in_out", { in: cost.inputTokens.toLocaleString(), out: cost.outputTokens.toLocaleString() })}
              </div>
            )}
            {cost.whisperCost > 0 && (
              <div className="row-between muted mb-2">
                <span>Whisper API ({cost.audioMin?.toFixed(1)} min)</span>
                <span style={{ color: "var(--text)" }}>{fmtCost(cost.whisperCost)}</span>
              </div>
            )}
            <div className="menu-sep" />
            <div className="row-between" style={{ fontWeight: 700 }}>
              <span>{tr("total")}</span>
              <span>{fmtCost(cost.total)}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
