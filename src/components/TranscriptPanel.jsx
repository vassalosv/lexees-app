import { useEffect, useMemo, useRef } from "react";
import { CopyIcon } from "./icons.jsx";
import { buildHighlightedSegments, colorForSpeaker } from "../lib/summary.js";
import { fmtTime } from "../lib/format.js";
import { screenshotUrl } from "../lib/api.js";
import { useT } from "../hooks/useI18n.js";

// Rows to render: diarized runs (consecutive segments of one speaker merged),
// plain timed segments, or null when there is no timing data at all.
function buildRows(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  const hasSpeakers = segments.some((s) => s.speaker);
  if (hasSpeakers) {
    const rows = [];
    let cur = null;
    for (const s of segments) {
      const spk = s.speaker || "SPEAKER_00";
      const start = typeof s.start === "number" ? s.start : null;
      const end = typeof s.end === "number" ? s.end : null;
      if (!cur || cur.speaker !== spk) {
        cur = { speaker: spk, text: (s.text || "").trim(), start, end };
        rows.push(cur);
      } else {
        cur.text += " " + (s.text || "").trim();
        if (end !== null) cur.end = end;
      }
    }
    return rows;
  }
  if (!segments.some((s) => typeof s.start === "number")) return null;
  return segments.map((s) => ({ speaker: null, text: s.text || "", start: s.start || 0, end: typeof s.end === "number" ? s.end : null }));
}

function Highlighted({ text, allQuotes, activeQuoteId }) {
  return buildHighlightedSegments(text, allQuotes).map((seg, i) =>
    seg.id ? (
      <span key={i} id={`quote-${seg.id}`} className={`quote-mark${seg.id === activeQuoteId ? " is-active" : ""}`} style={{ "--q": seg.color }}>
        {seg.text}
      </span>
    ) : (
      <span key={i}>{seg.text}</span>
    ),
  );
}

// Transcript with speaker labels, quote highlights and media sync: clicking a
// timestamp calls onSeek(seconds); the row containing `currentTime` is marked
// active and kept in view inside the scroll box.
export default function TranscriptPanel({ transcript, segments, allQuotes, activeQuoteId, currentTime = 0, onSeek, onCopy, copied, screenshots, onZoom }) {
  const tr = useT();
  const rows = useMemo(() => buildRows(segments), [segments]);
  const speakers = useMemo(
    () => (rows ? Array.from(new Set(rows.map((r) => r.speaker).filter(Boolean))) : []),
    [rows],
  );
  const boxRef = useRef(null);

  const activeIndex = useMemo(() => {
    if (!rows || !(currentTime > 0)) return -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r.start === null || r.start > currentTime) continue;
      const end = r.end ?? rows[i + 1]?.start ?? Infinity;
      return currentTime < end ? i : -1;
    }
    return -1;
  }, [rows, currentTime]);

  useEffect(() => {
    if (activeIndex < 0 || !boxRef.current) return;
    const box = boxRef.current;
    const el = box.querySelector(`[data-row="${activeIndex}"]`);
    if (!el) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + el.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = Math.max(0, top - box.clientHeight / 3);
    }
  }, [activeIndex]);

  const refCount = (allQuotes || []).filter((q) => q.quote).length;

  // Screenshots sit between the rows around the moment they were taken.
  const shotsBefore = useMemo(() => {
    const map = new Map();            // row index -> screenshots shown before that row
    const tail = [];
    (screenshots || []).forEach((s, n) => {
      const shot = { ...s, n: n + 1 };
      const at = rows ? rows.findIndex((r) => r.start !== null && r.start > (s.t ?? 0)) : -1;
      if (at < 0) tail.push(shot); else map.set(at, [...(map.get(at) || []), shot]);
    });
    return { map, tail };
  }, [rows, screenshots]);
  const renderShot = (s) => {
    const cap = [s.caption, s.ai_caption].filter(Boolean).join(" ");
    return (
      <div key={`shot-${s.id}`} className="tx-shot">
        <img src={screenshotUrl(s.id)} alt={tr("screenshot_n", { n: s.n })} loading="lazy" onClick={() => onZoom?.(s)} />
        <div className="tx-shot-cap">{tr("screenshot_n", { n: s.n })}{typeof s.t === "number" ? ` · ${fmtTime(s.t)}` : ""}{cap ? ` — ${cap}` : ""}</div>
      </div>
    );
  };

  return (
    <div className="card">
      <div className="row-between mb-2">
        <span className="dim text-xs">{refCount > 0 ? tr("references_linked", { n: refCount }) : ""}</span>
        {onCopy && (
          <button type="button" className={`btn-bare text-sm row ${copied ? "text-success" : ""}`} onClick={onCopy} aria-label={tr("copy_transcript")}>
            <CopyIcon /> {copied ? tr("copied") : tr("copy")}
          </button>
        )}
      </div>
      {speakers.length > 0 && (
        <div className="legend">
          {speakers.map((spk, i) => (
            <span key={spk}><span className="legend-dot" style={{ "--spk": colorForSpeaker(spk, i) }} />{spk}</span>
          ))}
        </div>
      )}
      <div className="transcript" ref={boxRef}>
        {rows ? rows.map((r, i) => {
          const si = r.speaker ? speakers.indexOf(r.speaker) : -1;
          return (
            <div key={i} style={{ display: "contents" }}>
            {(shotsBefore.map.get(i) || []).map(renderShot)}
            <div data-row={i} className={`tx-row${i === activeIndex ? " is-active" : ""}`} aria-current={i === activeIndex ? "true" : undefined}>
              {r.start !== null && (
                onSeek ? (
                  <button type="button" className="tx-time" onClick={() => onSeek(r.start)} aria-label={tr("play_from", { time: fmtTime(r.start) })}>
                    [{fmtTime(r.start)}]
                  </button>
                ) : <span className="tx-time">[{fmtTime(r.start)}]</span>
              )}
              {r.speaker && <span className="tx-speaker" style={{ "--spk": colorForSpeaker(r.speaker, si < 0 ? i : si) }}>{r.speaker}:</span>}
              <span className="tx-text"><Highlighted text={r.text} allQuotes={allQuotes} activeQuoteId={activeQuoteId} /></span>
            </div>
            </div>
          );
        }) : (
          <div className="tx-text"><Highlighted text={transcript || ""} allQuotes={allQuotes} activeQuoteId={activeQuoteId} /></div>
        )}
        {shotsBefore.tail.map(renderShot)}
      </div>
    </div>
  );
}
