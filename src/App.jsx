import { useCallback, useEffect, useState } from "react";
import { APP_VERSION } from "./lib/constants.js";
import { aiEngineLabel } from "./lib/i18n.js";
import { useTheme } from "./hooks/useTheme.js";
import { useSettings } from "./hooks/useSettings.js";
import { useAudioInputs } from "./hooks/useAudioInputs.js";
import { useHistory } from "./hooks/useHistory.js";
import { useRecorder } from "./hooks/useRecorder.js";
import { useMeetingPipeline } from "./hooks/useMeetingPipeline.js";
import { useLiveSession } from "./hooks/useLiveSession.js";
import { useBackgroundJobs } from "./hooks/useBackgroundJobs.js";
import { useHealth } from "./hooks/useHealth.js";
import { UiLangContext, UI_LANG_KEY, readUiLang, useT } from "./hooks/useI18n.js";
import { LogoIcon, MicIcon, HistoryIcon, GearIcon, SunIcon, MoonIcon, MonitorIcon, XIcon, PlusIcon } from "./components/icons.jsx";
import JobsBar from "./components/JobsBar.jsx";
import ConfirmDialog from "./components/ConfirmDialog.jsx";
import RecordView from "./views/RecordView.jsx";
import LibraryView from "./views/LibraryView.jsx";
import MeetingView from "./views/MeetingView.jsx";
import SettingsView from "./views/SettingsView.jsx";

// Engine/GPU indicator in the header. Local engines depend on the Python
// sidecar, so its reachability and CUDA status are what matter; cloud-only
// setups just show the AI engine.
function StatusChip({ settings, health, onClick }) {
  const tr = useT();
  const usesLocal = (settings?.transcription_engine || "local") === "local" || (settings?.ai_engine || "local") === "local";
  let dot = "ok";
  let text = aiEngineLabel(settings?.ai_engine || "local", tr);
  if (usesLocal) {
    if (!health) { dot = ""; text = tr("checking"); }
    else if (!health.reachable) { dot = "off"; text = tr("local_offline_short"); }
    else {
      const gpu = health.gpu_available || health.llm?.gpu_offload_supported;
      dot = gpu ? "ok" : "warn";
      text = `${tr("engine_local")} · ${gpu ? "GPU" : "CPU"}`;
    }
  }
  return (
    <button type="button" className="status-chip" onClick={onClick} title={tr("engine_status")} aria-label={`${tr("engine_status")}: ${text}`}>
      <span className={`status-dot ${dot}`} aria-hidden="true" />{text}
    </button>
  );
}

function Shell({ uiLang, setUiLang }) {
  const tr = useT();
  const [route, setRoute] = useState("record");          // record | library | settings
  const [settingsPage, setSettingsPage] = useState("engines");
  const [viewingMeeting, setViewingMeeting] = useState(null);
  const [currentEntryId, setCurrentEntryId] = useState(null);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [lang, setLang] = useState("el-en");
  const [langFromSettings, setLangFromSettings] = useState(false);

  const { settings, update: updateSettings } = useSettings();
  const { theme, setTheme, cycleTheme } = useTheme(settings, updateSettings);
  const { health, refresh: refreshHealth } = useHealth();
  const { devices: audioInputs, needsPermission: micLabelsBlocked, grantAndRefresh: revealDeviceNames } = useAudioInputs();
  const devices = { audioInputs, micLabelsBlocked, revealDeviceNames };
  const hist = useHistory({ viewingMeeting, setViewingMeeting, setCurrentEntryId });
  const recorder = useRecorder({ settings });
  const live = useLiveSession({ recorder, settings, lang });
  const jobs = useBackgroundJobs({ settings, history: hist });
  const pipeline = useMeetingPipeline({ recorder, settings, lang, setLang, history: hist, setViewingMeeting, setCurrentEntryId, live, jobs });
  const { phase } = recorder;

  // Tell the Electron shell when work is in flight: closing the window then
  // hides to the tray instead of discarding a recording or a running job.
  const working = phase !== "idle" && phase !== "done" ? true : jobs.active > 0;
  useEffect(() => { window.lexees?.setBusy?.(working)?.catch?.(() => {}); }, [working]);

  // Session language starts at the saved default (Settings > Language).
  useEffect(() => {
    if (langFromSettings || !settings) return;
    setLangFromSettings(true);
    if (settings.language) setLang(settings.language);
  }, [settings, langFromSettings]);

  // Recording / transcribing (incl. "Transcribe this audio" from the
  // library) always surfaces the Record view.
  useEffect(() => {
    if (phase === "recording" || phase === "transcribing" || phase === "processing") setRoute("record");
  }, [phase]);

  const changeLang = (code) => {
    setLang(code);
    updateSettings({ language: code }).catch(() => { /* session value still applies */ });
  };

  const renameEntry = useCallback((id, newTitle) => {
    hist.renameEntry(id, newTitle);
    if (currentEntryId === id) pipeline.setSummary((prev) => (prev ? { ...prev, title: newTitle } : prev));
  }, [hist.renameEntry, currentEntryId, pipeline.setSummary]);

  const closeConfirm = useCallback(() => setConfirmCancelOpen(false), []);

  const resetAll = () => {
    pipeline.resetSession();
    setViewingMeeting(null);
    setCurrentEntryId(null);
  };

  // "New recording" from anywhere: back to a clean Record screen. Never while a
  // take is being recorded (that would orphan it).
  const startNew = () => {
    if (phase === "recording" || phase === "paused") { setRoute("record"); return; }
    resetAll();
    setRoute("record");
  };

  // A finished background job: open its meeting in the library view.
  const openJob = (job) => {
    const entry = hist.history.find((m) => m.id === job.entryId);
    if (!entry) return;
    setCurrentEntryId(entry.id);
    setViewingMeeting(entry);
    setRoute("library");
  };

  const go = (r) => {
    setRoute(r);
    if (r === "library") setViewingMeeting(null);
  };
  const openSettings = (page) => { setSettingsPage(page || settingsPage); setRoute("settings"); };

  const meetingProps = {
    folders: hist.folders, hist, settings, updateSettings,
    onRename: renameEntry, onTranscribe: pipeline.transcribeExistingMeeting, onResummarize: pipeline.resummarizeMeeting,
    transcribeDisabled: phase !== "idle" && phase !== "done",
  };
  const openMeeting = viewingMeeting && (hist.history.find((m) => m.id === viewingMeeting.id) || viewingMeeting);
  const busy = phase === "recording" || phase === "paused";
  const themeLabel = tr(`theme_${theme}`);

  const navItems = [
    { id: "record", label: tr("nav_record"), icon: <MicIcon /> },
    { id: "library", label: tr("nav_library"), icon: <HistoryIcon /> },
    { id: "settings", label: tr("nav_settings"), icon: <GearIcon /> },
  ];

  return (
    <div className="app">
      <ConfirmDialog
        open={confirmCancelOpen}
        danger
        title={tr("cancel_recording_title")}
        cancelLabel={tr("keep_recording")}
        confirmLabel={tr("delete_everything")}
        onCancel={closeConfirm}
        onConfirm={() => { setConfirmCancelOpen(false); pipeline.cancelRecording(); }}
      >
        {tr("cancel_recording_body")}
      </ConfirmDialog>

      <header className="app-header">
        <div className="brand"><LogoIcon size={22} /><span>Lexees.ai</span></div>
        <nav className="nav" aria-label={tr("main_navigation")}>
          {navItems.map((n) => (
            <button key={n.id} type="button" className="nav-link" aria-current={route === n.id ? "page" : undefined} onClick={() => go(n.id)}>
              {n.icon}<span>{n.label}</span>
              {n.id === "record" && busy && <span className="rec-dot live" aria-label={tr("recording")} />}
              {n.id === "library" && hist.history.length > 0 && <span className="badge">{hist.history.length}</span>}
            </button>
          ))}
        </nav>
        <div className="header-tools">
          {phase !== "recording" && phase !== "paused" && route !== "settings" && (
            <button type="button" className="btn-new is-compact" onClick={startNew} title={tr("new_recording_hint")}>
              <PlusIcon /> {tr("new_recording_cta")}
            </button>
          )}
          <StatusChip settings={settings} health={health} onClick={() => openSettings("models")} />
          <button type="button" className="btn btn-ghost btn-icon" onClick={() => setUiLang(uiLang === "el" ? "en" : "el")}
            aria-label={tr("switch_ui_language")} title={tr("switch_ui_language")}>
            {uiLang === "el" ? "ΕΛ" : "EN"}
          </button>
          <button type="button" className="btn btn-ghost btn-icon" onClick={cycleTheme}
            aria-label={tr("theme_toggle", { theme: themeLabel })} title={tr("theme_toggle", { theme: themeLabel })}>
            {theme === "dark" ? <MoonIcon /> : theme === "light" ? <SunIcon /> : <MonitorIcon />}
          </button>
        </div>
      </header>

      <main className={`app-main${route === "settings" ? "" : " narrow"}`}>
        {hist.persistError && (
          <div className="alert alert-danger mb-4" role="alert">
            <div className="alert-body">
              <strong>{tr("history_save_failed")}</strong> {hist.persistError}
              <div className="mt-2">{tr("history_save_failed_hint")}</div>
            </div>
            <button type="button" className="btn-bare" onClick={() => hist.setPersistError("")} aria-label={tr("dismiss")}><XIcon /></button>
          </div>
        )}

        <JobsBar jobs={jobs.jobs} onOpen={openJob} onRetry={jobs.retry} onDismiss={jobs.dismiss} />

        {route === "record" && (
          <RecordView
            recorder={recorder}
            pipeline={pipeline}
            live={live}
            lang={lang}
            onLangChange={changeLang}
            settings={settings}
            updateSettings={updateSettings}
            devices={devices}
            currentEntryId={currentEntryId}
            history={hist.history}
            meetingProps={meetingProps}
            onOpenSettings={() => openSettings("engines")}
            onRequestCancel={() => setConfirmCancelOpen(true)}
            onReset={resetAll}
            onNewRecording={startNew}
          />
        )}

        {route === "library" && (openMeeting
          ? <MeetingView {...meetingProps} meeting={openMeeting} onBack={() => setViewingMeeting(null)} />
          : <LibraryView history={hist.history} folders={hist.folders} hist={hist} currentId={currentEntryId} onOpen={setViewingMeeting} />)}

        {route === "settings" && (
          <SettingsView
            page={settingsPage}
            onPageChange={setSettingsPage}
            settings={settings}
            update={updateSettings}
            onRecoverHistory={hist.recoverHistoryFromDisk}
            health={health}
            refreshHealth={refreshHealth}
            devices={devices}
            uiLang={uiLang}
            setUiLang={setUiLang}
            theme={theme}
            setTheme={setTheme}
          />
        )}
      </main>

      <footer className="app-footer">Lexees.ai · v{APP_VERSION}</footer>
    </div>
  );
}

export default function App() {
  const [uiLang, setUiLangState] = useState(readUiLang);
  const setUiLang = useCallback((v) => {
    setUiLangState(v);
    try { localStorage.setItem(UI_LANG_KEY, v); } catch { /* quota */ }
  }, []);
  useEffect(() => { document.documentElement.lang = uiLang; }, [uiLang]);
  return (
    <UiLangContext.Provider value={uiLang}>
      <Shell uiLang={uiLang} setUiLang={setUiLang} />
    </UiLangContext.Provider>
  );
}
