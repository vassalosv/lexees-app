import { useState } from "react";
import { fmtTime } from "../lib/format.js";
import { screenshotUrl } from "../lib/api.js";
import { useT } from "../hooks/useI18n.js";

// Full-size view of one screenshot; click anywhere to close.
export function ShotZoom({ shot, onClose }) {
  if (!shot) return null;
  return (
    <div className="shot-zoom" role="dialog" aria-modal="true" onClick={onClose}>
      <img src={screenshotUrl(shot.id)} alt="" />
    </div>
  );
}

// The screenshots taken during a meeting: image, time (click to jump in the
// recording), the user's note (editable) and the AI description when there is one.
export default function ScreenshotGallery({ screenshots, onCaption, onSeek }) {
  const tr = useT();
  const [zoom, setZoom] = useState(null);
  return (
    <>
      <div className="shot-grid">
        {screenshots.map((s, i) => (
          <div key={s.id} className="shot-card">
            <img src={screenshotUrl(s.id)} alt={tr("screenshot_n", { n: i + 1 })} loading="lazy" onClick={() => setZoom(s)} />
            <div className="shot-card-body">
              <div className="row-between">
                <strong>{tr("screenshot_n", { n: i + 1 })}</strong>
                {typeof s.t === "number" && (onSeek
                  ? <button type="button" className="tx-time" onClick={() => onSeek(s.t)}>[{fmtTime(s.t)}]</button>
                  : <span className="tx-time">[{fmtTime(s.t)}]</span>)}
              </div>
              <input className="input input-sm" style={{ width: "100%" }} defaultValue={s.caption || ""} maxLength={300}
                placeholder={tr("caption_ph")} onBlur={(e) => { if (e.target.value !== (s.caption || "")) onCaption(s.id, e.target.value); }} />
              {s.ai_caption && <div className="text-sm muted">{s.ai_caption}</div>}
            </div>
          </div>
        ))}
      </div>
      <ShotZoom shot={zoom} onClose={() => setZoom(null)} />
    </>
  );
}
