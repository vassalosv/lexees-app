import { useCallback, useEffect, useState } from "react";
import { useT } from "../hooks/useI18n.js";

// Screen/window chooser for video capture. Shared by the Record screen (shown
// right after "Record video" is switched on, before Start) and Settings >
// Video. Needs Electron's desktopCapturer (window.lexees.listCaptureSources);
// the web build renders nothing because the browser asks when recording starts.
// `value` is settings.video_source: "screen" (first screen) or a capturer id.
export const canPickCaptureSource = () =>
  typeof window !== "undefined" && typeof window.lexees?.listCaptureSources === "function";

export default function VideoSourcePicker({ value, onChange, compact = false }) {
  const tr = useT();
  const [sources, setSources] = useState(null);
  const [err, setErr] = useState("");
  const source = value || "screen";

  const load = useCallback(async () => {
    setErr("");
    try { setSources(await window.lexees.listCaptureSources()); }
    catch (e) { setErr(e.message || String(e)); }
  }, []);

  useEffect(() => { if (canPickCaptureSource()) load(); }, [load]);

  if (!canPickCaptureSource()) return null;

  // A window that has since closed can't be captured; the main process then
  // falls back to the first screen, so show that instead of a dead selection.
  const stale = sources !== null && source !== "screen" && !sources.some((s) => s.id === source);
  const selected = stale ? "screen" : source;

  return (
    <div className="stack" style={{ width: "100%", gap: 8 }}>
      <div className="row-between">
        <span className="text-sm muted">{tr("video_source")}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={load}>{tr("refresh")}</button>
      </div>
      {err && <div className="alert alert-danger">{err}</div>}
      {stale && <div className="alert alert-warning" role="status">{tr("video_source_gone")}</div>}
      <div className={`source-grid${compact ? " source-grid-compact" : ""}`} role="group" aria-label={tr("video_source")}>
        <button type="button" className="source-card" aria-pressed={selected === "screen"} onClick={() => onChange("screen")}>
          <span style={{ fontWeight: 600 }}>{tr("entire_screen_default")}</span>
          <span className="dim">{tr("first_screen")}</span>
        </button>
        {(sources || []).map((s) => (
          <button key={s.id} type="button" className="source-card" aria-pressed={selected === s.id} onClick={() => onChange(s.id)}>
            {s.thumbnail && <img src={s.thumbnail} alt="" />}
            <span className="truncate" title={s.name}>{s.kind === "window" ? "🗔" : "🖥"} {s.name}</span>
          </button>
        ))}
      </div>
      {sources && sources.length === 0 && <div className="dim text-sm">{tr("no_sources")}</div>}
    </div>
  );
}
