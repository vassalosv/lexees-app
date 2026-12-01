import { CheckIcon, XIcon } from "./icons.jsx";
import { fmtTime } from "../lib/format.js";
import { useT } from "../hooks/useI18n.js";

// Recordings being turned into meetings in the background (and the ones that
// just finished). Shown above every view so the user can start the next
// recording and still see what is happening to the previous one.
export default function JobsBar({ jobs, onOpen, onRetry, onDismiss }) {
  const tr = useT();
  if (!jobs.length) return null;
  return (
    <div className="jobs-bar" role="region" aria-label={tr("jobs_title")}>
      {jobs.map((j) => {
        const busy = j.status === "queued" || j.status === "transcribing" || j.status === "processing";
        const cp = j.progress;
        const sub = j.status === "queued" ? tr("job_queued")
          : j.status === "transcribing" ? (cp?.phase === "transcribing" && cp.total ? tr("transcribing_chunk", { i: cp.index, n: cp.total }) : tr("job_transcribing"))
          : j.status === "processing" ? tr("job_processing")
          : j.status === "done" ? [tr("job_done"), j.warning].filter(Boolean).join(" · ")
          : j.error;
        return (
          <div key={j.id} className={`job-row is-${j.status}`} role="status">
            {busy && <div className="spinner spinner-sm" aria-hidden="true" />}
            {j.status === "done" && <span className="text-success" aria-hidden="true"><CheckIcon /></span>}
            <div className="job-main">
              <div className="job-title">{j.status === "done" && j.title ? j.title : `${tr("nav_record")} ${j.label}`}</div>
              <div className="job-sub" title={sub}>{sub}</div>
              {busy && cp?.phase === "transcribing" && cp.total > 0 && (
                <div className="progress job-progress" role="progressbar" aria-valuemin={0} aria-valuemax={cp.total} aria-valuenow={cp.index}>
                  <div className="progress-bar" style={{ width: `${(cp.index / cp.total) * 100}%` }} />
                </div>
              )}
            </div>
            <span className="dim text-xs">{fmtTime(j.durationSec || 0)}</span>
            {j.status === "done" && j.entryId && <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpen(j)}>{tr("job_open")}</button>}
            {j.status === "error" && <button type="button" className="btn btn-primary btn-sm" onClick={() => onRetry(j.id)}>{tr("job_retry")}</button>}
            {!busy && (
              <button type="button" className="btn-bare" onClick={() => onDismiss(j.id)} aria-label={j.status === "error" ? tr("job_dismiss_keep") : tr("job_dismiss")}
                title={j.status === "error" ? tr("job_dismiss_keep") : tr("job_dismiss")}><XIcon /></button>
            )}
          </div>
        );
      })}
    </div>
  );
}
