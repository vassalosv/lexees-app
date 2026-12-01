import { useEffect, useMemo, useRef, useState } from "react";
import { fmtTime } from "../lib/format.js";
import { colorForSpeaker } from "../lib/summary.js";
import { CameraIcon, PencilIcon, XIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// Who is speaking: the avatar + name at the left of a line. Click to name the
// speaker (teaches the voice) or to fix just this line.
function SpeakerCell({ row, live, label, index }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  const named = live.speakers.filter((s) => s.named);
  const known = Array.from(new Set([...named.map((s) => s.label), ...live.savedVoices.map((v) => v.name)]));
  const apply = (n) => {
    const v = n.trim();
    if (!v) return;
    if (row.speakerId) live.nameSpeaker(row.speakerId, v); else live.assignRow(row.id, { name: v });
    setOpen(false); setName("");
  };
  const color = row.speakerId ? colorForSpeaker(label, index) : undefined;

  return (
    <div className="live-who" ref={ref}>
      <button type="button" className="live-speaker" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open}
        title={tr("who_is_this")}>
        <span className={`live-avatar${row.speakerId ? "" : " is-empty"}`} style={color ? { "--spk": color } : undefined}>
          {row.speakerId ? label.trim().charAt(0).toUpperCase() : <PencilIcon />}
        </span>
        <span className="live-name">{row.speakerId ? label : tr("speaker_unassigned")}</span>
      </button>
      {open && (
        <div className="spk-pop" role="dialog" aria-label={tr("who_is_this")}>
          <div className="spk-pop-title">{tr("who_is_this")}</div>
          <form className="row" onSubmit={(e) => { e.preventDefault(); apply(name); }}>
            <input className="input" autoFocus value={name} maxLength={80} placeholder={tr("speaker_name_ph")}
              onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn btn-primary btn-sm" disabled={!name.trim()}>{tr("save_name")}</button>
          </form>
          {known.length > 0 && (
            <div className="spk-chips">
              {known.map((n) => <button key={n} type="button" className="chip" onClick={() => apply(n)}>{n}</button>)}
            </div>
          )}
          <div className="text-xs dim mt-2">{tr("who_is_this_hint")}</div>
          {live.speakers.filter((s) => s.id !== row.speakerId).length > 0 && (
            <>
              <div className="spk-pop-sub">{tr("this_line_only")}</div>
              <div className="spk-chips">
                {live.speakers.filter((s) => s.id !== row.speakerId).map((s) => (
                  <button key={s.id} type="button" className="chip" onClick={() => { live.assignRow(row.id, { speakerId: s.id }); setOpen(false); }}>{s.label}</button>
                ))}
              </div>
            </>
          )}
          <button type="button" className="btn-bare text-xs danger-text mt-2" onClick={() => { live.removeRow(row.id); setOpen(false); }}>{tr("delete_line")}</button>
        </div>
      )}
    </div>
  );
}

function ShotRow({ shot, n, live }) {
  const tr = useT();
  return (
    <div className="live-shot">
      <div className="live-shot-head">
        <span className="live-avatar is-shot"><CameraIcon /></span>
        <span className="live-name dim">{tr("screenshot_n", { n })}</span>
        <span className="live-time">{fmtTime(shot.t)}</span>
        <button type="button" className="btn-bare" onClick={() => live.removeShot(shot.id)} aria-label={tr("remove")} title={tr("remove")}><XIcon /></button>
      </div>
      <div className="live-shot-body">
        <img src={shot.url} alt={tr("screenshot_n", { n })} className="live-shot-img" />
        <input className="input input-sm" value={shot.caption} maxLength={300} placeholder={tr("caption_ph")}
          onChange={(e) => live.setShotCaption(shot.id, e.target.value)} />
        {!shot.uploaded && !shot.error && <span className="text-xs dim">{tr("uploading")}</span>}
        {shot.error && <span className="text-xs danger-text">{shot.error}</span>}
      </div>
    </div>
  );
}

// The live transcript during a recording: lines with a who-is-talking column,
// screenshots in the order they were taken.
export default function LivePanel({ live }) {
  const tr = useT();
  const listRef = useRef(null);
  const stickRef = useRef(true);

  const items = useMemo(() => {
    const a = live.rows.map((r) => ({ kind: "row", at: r.startSec, r }));
    const b = live.shots.map((s, i) => ({ kind: "shot", at: s.t, s, n: i + 1 }));
    return [...a, ...b].sort((x, y) => x.at - y.at);
  }, [live.rows, live.shots]);

  useEffect(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const labelOf = (id) => live.speakers.find((s) => s.id === id)?.label || "";
  const indexOf = (id) => Math.max(0, live.speakers.findIndex((s) => s.id === id));

  return (
    <div className="card live-card">
      <div className="row-between mb-2">
        <div className="eyebrow">{tr("live_title")}</div>
        <span className={`live-status is-${live.status}`}>
          {live.status === "listening" && <><span className="rec-dot live" aria-hidden="true" /> {tr("live_listening")}</>}
          {live.status === "unavailable" && tr("live_unavailable")}
        </span>
      </div>
      {live.note && (
        <div className="alert alert-warning mb-2" role="status">
          <div className="alert-body text-xs">{live.note}</div>
          <button type="button" className="btn-bare" onClick={() => live.setNote("")} aria-label={tr("dismiss")}><XIcon /></button>
        </div>
      )}
      {live.shotError && (
        <div className="alert alert-danger mb-2" role="alert">
          <div className="alert-body text-xs">{live.shotError}</div>
          <button type="button" className="btn-bare" onClick={() => live.setShotError("")} aria-label={tr("dismiss")}><XIcon /></button>
        </div>
      )}
      <div className="live-list" ref={listRef}
        onScroll={(e) => { const el = e.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {!live.enabled && items.length === 0 && <div className="text-sm dim" style={{ fontStyle: "italic" }}>{tr("live_off")}</div>}
        {live.enabled && items.length === 0 && <div className="text-sm dim" style={{ fontStyle: "italic" }}>{tr("live_empty")}</div>}
        {items.map((it) => (it.kind === "shot"
          ? <ShotRow key={it.s.id} shot={it.s} n={it.n} live={live} />
          : (
            <div key={it.r.id} className={`live-row${it.r.partial || it.r.pending ? " is-partial" : ""}`}>
              <SpeakerCell row={it.r} live={live} label={labelOf(it.r.speakerId)} index={indexOf(it.r.speakerId)} />
              <div className="live-text">{it.r.text || "…"}</div>
              <div className="live-time">{fmtTime(it.r.startSec)}</div>
            </div>
          )))}
      </div>
    </div>
  );
}
