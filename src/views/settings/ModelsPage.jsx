import { useCallback, useEffect, useRef, useState } from "react";
import { Field } from "../../components/Field.jsx";
import { getModels, getDownloadStatus, startModelDownload, cancelModelDownload } from "../../lib/api.js";
import { fmtSize } from "../../lib/format.js";
import { DEFAULT_LLM_N_CTX } from "../../lib/constants.js";
import { useT } from "../../hooks/useI18n.js";

const N_CTX_OPTIONS = [4096, 8192, 16384, 24576, 32768];
// A cancel is in flight until the server reports a final state, so keep
// polling and keep the download controls locked meanwhile.
const isActive = (d) => d?.state === "downloading" || d?.state === "cancelling";
const fmtMb = (mb) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

function GpuStatus({ health, onRefresh }) {
  const tr = useT();
  if (!health) return <div className="dim text-sm">{tr("checking")}</div>;
  if (!health.reachable) {
    return (
      <div className="alert alert-warning mb-4">
        <div className="alert-body">{tr("local_engine_offline")}</div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>{tr("retry")}</button>
      </div>
    );
  }
  const llm = health.llm || {};
  return (
    <div className="subcard">
      <div className="row-between mb-2">
        <span className="field-label" style={{ margin: 0 }}>{tr("hardware_status")}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>{tr("refresh")}</button>
      </div>
      <div className="text-sm stack" style={{ gap: 4 }}>
        <div>{tr("whisper_device")}: <span className="mono">{health.whisper?.device || health.device || "?"}</span>
          {health.whisper?.compute_type && <span className="mono dim"> ({health.whisper.compute_type})</span>}
          {" · "}{health.gpu_available ? <span className="text-success">{tr("cuda_gpu_detected")}</span> : <span className="dim">{tr("no_cuda_gpu")}</span>}
        </div>
        <div>{tr("llm_gpu_offload")}:{" "}
          {llm.gpu_offload_supported === true && <span className="text-success">{tr("supported")}</span>}
          {llm.gpu_offload_supported === false && <span className="text-danger">{tr("not_supported")}</span>}
          {llm.gpu_offload_supported == null && <span className="dim">{tr("unknown")}</span>}
        </div>
        {llm.loaded && <div className="dim mono text-xs">{tr("loaded_model")}: {String(llm.model_path || "").split(/[\\/]/).pop()} · n_ctx {llm.n_ctx}</div>}
      </div>
      {llm.gpu_offload_supported === false && <div className="alert alert-warning mt-2">{tr("gpu_offload_hint")}</div>}
      {llm.error && <div className="alert alert-danger mt-2">{llm.error}</div>}
    </div>
  );
}

export default function ModelsPage({ settings, save, health, refreshHealth }) {
  const tr = useT();
  const [models, setModels] = useState(null);
  const [err, setErr] = useState("");
  const [dl, setDl] = useState(null);
  const pollRef = useRef(null);
  const dlRef = useRef(null);
  // aliveRef: no setState after unmount. genRef: each poll() call bumps it,
  // so a superseded in-flight poll drops its result and never reschedules
  // (only one polling loop at a time).
  const aliveRef = useRef(false);
  const genRef = useRef(0);

  const loadModels = useCallback(() => {
    getModels()
      .then((m) => { if (aliveRef.current) { setModels(m); setErr(""); } })
      .catch((e) => { if (aliveRef.current) setErr(e.message); });
  }, []);

  const poll = useCallback(async () => {
    clearTimeout(pollRef.current);
    const gen = ++genRef.current;
    try {
      const s = await getDownloadStatus();
      if (!aliveRef.current || gen !== genRef.current) return;
      if (isActive(dlRef.current) && !isActive(s)) loadModels();
      dlRef.current = s;
      setDl(s);
      if (isActive(s)) pollRef.current = setTimeout(poll, 1000);
    } catch (e) {
      if (aliveRef.current && gen === genRef.current) setErr(e.message);
    }
  }, [loadModels]);

  useEffect(() => {
    aliveRef.current = true;
    loadModels();
    poll();
    return () => { aliveRef.current = false; genRef.current++; clearTimeout(pollRef.current); };
  }, [loadModels, poll]);

  const download = async (id) => {
    setErr("");
    try { await startModelDownload(id); poll(); } catch (e) { setErr(e.message); }
  };
  const cancel = async () => {
    try { await cancelModelDownload(); } catch (e) { setErr(e.message); }
    poll();
  };

  const nCtx = settings.llm_n_ctx || DEFAULT_LLM_N_CTX;
  const ctxOptions = N_CTX_OPTIONS.includes(nCtx) ? N_CTX_OPTIONS : [...N_CTX_OPTIONS, nCtx].sort((a, b) => a - b);
  const chosenPath = settings.llm_model_path || "";
  const resolved = models?.active?.llm_model_path_resolved || null;

  return (
    <>
      <GpuStatus health={health} onRefresh={refreshHealth} />
      {err && <div className="alert alert-danger mb-4" role="alert">{err}</div>}

      <Field label={tr("whisper_model")} htmlFor="whisper-model" hint={tr("whisper_model_hint")}>
        <select id="whisper-model" className="select" value={settings.whisper_model || "auto"} onChange={(e) => save({ whisper_model: e.target.value })}>
          <option value="auto">{tr("auto_bundled_small")}</option>
          {(models?.whisper || []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {fmtMb(m.approx_mb)}{m.installed ? ` · ${tr("installed")}` : ` · ${tr("downloads_on_first_use")}`}
            </option>
          ))}
        </select>
      </Field>

      <div className="field">
        <span className="field-label">{tr("local_llm")}</span>
        <div className={`model-row${chosenPath === "" ? " is-active" : ""}`}>
          <div className="grow">
            <div style={{ fontWeight: 600 }}>{tr("auto")}</div>
            <div className="text-xs dim">{tr("llm_auto_hint")}{resolved ? ` → ${resolved.split(/[\\/]/).pop()}` : ""}</div>
          </div>
          {chosenPath === "" ? <span className="badge badge-accent">{tr("active")}</span>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => save({ llm_model_path: "" })}>{tr("use")}</button>}
        </div>
        {!models && !err && <div className="dim text-sm">{tr("loading")}</div>}
        {(models?.llm || []).map((m) => {
          const active = chosenPath !== "" && m.path && chosenPath === m.path;
          const downloading = isActive(dl) && dl.id === m.id;
          const cancelling = downloading && dl.state === "cancelling";
          const pct = downloading && dl.total ? Math.floor((dl.received / dl.total) * 100) : null;
          return (
            <div key={m.id} className={`model-row${active ? " is-active" : ""}`}>
              <div className="grow">
                <div className="row" style={{ fontWeight: 600 }}>
                  {m.label}
                  {m.recommended && <span className="badge badge-accent">{tr("recommended")}</span>}
                  {m.installed && <span className="badge badge-success">{tr("installed")}</span>}
                </div>
                <div className="text-xs dim mono">{m.file} · {fmtMb(m.approx_mb)}</div>
                {downloading && (
                  <>
                    <div className="progress" style={{ maxWidth: "none", margin: "8px 0 4px" }} role="progressbar"
                      aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label={tr("download_progress")}>
                      <div className="progress-bar" style={{ width: `${pct ?? 5}%` }} />
                    </div>
                    <div className="text-xs dim mono">{cancelling ? tr("cancelling") : <>{fmtSize(dl.received)}{dl.total ? ` / ${fmtSize(dl.total)} (${pct}%)` : ""}</>}</div>
                  </>
                )}
                {dl?.state === "error" && dl.id === m.id && <div className="text-xs text-danger">{dl.error}</div>}
              </div>
              {active && <span className="badge badge-accent">{tr("active")}</span>}
              {m.installed && !active && <button type="button" className="btn btn-ghost btn-sm" onClick={() => save({ llm_model_path: m.path })}>{tr("use")}</button>}
              {!m.installed && m.url && !downloading && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => download(m.id)} disabled={isActive(dl)}>
                  {dl?.state === "error" && dl.id === m.id ? tr("resume_download") : tr("download")}
                </button>
              )}
              {downloading && <button type="button" className="btn btn-danger-outline btn-sm" onClick={cancel} disabled={cancelling}>{cancelling ? tr("cancelling") : tr("cancel")}</button>}
            </div>
          );
        })}
        {models?.models_dir && <div className="field-hint mono">{tr("models_folder")}: {models.models_dir}</div>}
      </div>

      <Field label={tr("context_size")} htmlFor="n-ctx" hint={tr("context_size_hint")}>
        <select id="n-ctx" className="select" value={nCtx} onChange={(e) => save({ llm_n_ctx: Number(e.target.value) })}>
          {ctxOptions.map((n) => <option key={n} value={n}>{n.toLocaleString()} tokens</option>)}
        </select>
      </Field>
    </>
  );
}
