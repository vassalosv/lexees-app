import { useCallback, useState } from "react";
import { EnginesPage, LanguagePage, DiarizationPage } from "./settings/GeneralPages.jsx";
import ModelsPage from "./settings/ModelsPage.jsx";
import { DevicesPage, VideoPage } from "./settings/DevicePages.jsx";
import { DataPage, KeysPage, RecoverPage } from "./settings/DataPages.jsx";
import { useT } from "../hooks/useI18n.js";

const PAGES = [
  { id: "engines", key: "settings_engines", Component: EnginesPage },
  { id: "language", key: "settings_language", Component: LanguagePage },
  { id: "diarization", key: "settings_diarization", Component: DiarizationPage },
  { id: "models", key: "settings_models", Component: ModelsPage },
  { id: "devices", key: "settings_devices", Component: DevicesPage },
  { id: "video", key: "settings_video", Component: VideoPage },
  { id: "data", key: "settings_data", Component: DataPage },
  { id: "keys", key: "settings_keys", Component: KeysPage },
  { id: "recover", key: "settings_recover", Component: RecoverPage },
];

// Settings page. Each control saves immediately through `update` (POST
// /api/settings); secrets and the data folder have explicit Save buttons.
// `save(patch)` resolves to the new settings, or null on failure (the error
// is shown at the top of the page).
export default function SettingsView({ page, onPageChange, settings, update, ...rest }) {
  const tr = useT();
  const [status, setStatus] = useState({ state: "", msg: "" });

  const save = useCallback(async (patch) => {
    setStatus({ state: "saving", msg: "" });
    try {
      const next = await update(patch);
      setStatus({ state: "saved", msg: "" });
      setTimeout(() => setStatus((s) => (s.state === "saved" ? { state: "", msg: "" } : s)), 1500);
      return next;
    } catch (e) {
      setStatus({ state: "error", msg: e.message || tr("save_failed") });
      return null;
    }
  }, [update, tr]);

  const current = PAGES.find((p) => p.id === page) || PAGES[0];
  const Page = current.Component;

  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={tr("settings")}>
        {PAGES.map((p) => (
          <button key={p.id} type="button" className="nav-link" aria-current={p.id === current.id ? "page" : undefined}
            onClick={() => { onPageChange(p.id); setStatus({ state: "", msg: "" }); }}>
            {tr(p.key)}
          </button>
        ))}
      </nav>
      <section className="settings-page" aria-labelledby="settings-title">
        <div className="row-between">
          <h2 id="settings-title">{tr(current.key)}</h2>
          <span className={`text-xs ${status.state === "error" ? "text-danger" : status.state === "saved" ? "text-success" : "dim"}`} aria-live="polite">
            {status.state === "saving" ? tr("saving") : status.state === "saved" ? `✓ ${tr("saved")}` : ""}
          </span>
        </div>
        {status.state === "error" && <div className="alert alert-danger mb-4" role="alert">{status.msg}</div>}
        {!settings
          ? <div className="dim">{tr("loading_settings")}</div>
          : <Page settings={settings} save={save} {...rest} />}
        <div className="text-xs dim mono mt-4">{tr("settings_stored_note")}</div>
      </section>
    </div>
  );
}
