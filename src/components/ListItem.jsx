import { LinkIcon } from "./icons.jsx";
import { colorForSpeaker } from "../lib/summary.js";
import { useT } from "../hooks/useI18n.js";

// One bullet in a summary section, with optional status/speaker badges and a
// "jump to quote in transcript" link.
export default function ListItem({ text, onGoTo, status, speaker, speakerIndex }) {
  const tr = useT();
  return (
    <div className="item">
      <span className="item-dot" aria-hidden="true" />
      <span className="item-text">
        {status && (
          <span className={`badge ${status === "resolved" ? "badge-success" : "badge-danger"}`} style={{ textTransform: "uppercase" }}>
            {status === "resolved" ? tr("resolved") : tr("unresolved")}
          </span>
        )}
        {speaker && (
          <span className="speaker-badge" style={{ "--spk": colorForSpeaker(speaker, speakerIndex ?? 0) }}>{speaker}</span>
        )}
        <span>{text}</span>
      </span>
      {onGoTo && (
        <button type="button" className="btn-bare item-link" onClick={onGoTo} aria-label={tr("jump_to_transcript")} title={tr("jump_to_transcript")}>
          <LinkIcon />
        </button>
      )}
    </div>
  );
}
