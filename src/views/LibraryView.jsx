import { useCallback, useMemo, useState } from "react";
import { LANGS } from "../lib/constants.js";
import { fmtCost } from "../lib/cost.js";
import { fmtDateIso, fmtTime } from "../lib/format.js";
import { fold } from "../lib/retrieval.js";
import { getItemText } from "../lib/summary.js";
import { FolderIcon, TrashIcon } from "../components/icons.jsx";
import { Field } from "../components/Field.jsx";
import ConfirmDialog from "../components/ConfirmDialog.jsx";
import OpenDataFolderButton from "../components/OpenDataFolderButton.jsx";
import { useT } from "../hooks/useI18n.js";

const SECTION_FIELDS = ["key_points", "issues", "decisions", "next_steps"];

// Searchable text of an entry: title, summary prose + bullets, transcript.
function haystackOf(m) {
  const s = m.summary || {};
  const bullets = SECTION_FIELDS.flatMap((k) => (Array.isArray(s[k]) ? s[k].map(getItemText) : []));
  const summaryText = [s.summary || "", ...bullets].join(" ");
  const raw = [m.title || "", summaryText, m.transcript || ""].join("\n");
  return { raw, folded: fold(raw), titleLen: (m.title || "").length };
}

function snippetFor(entry, qFolded) {
  if (!qFolded) return "";
  const i = entry.folded.indexOf(qFolded);
  if (i < 0 || i <= entry.titleLen) return "";
  const start = Math.max(0, i - 50);
  return (start > 0 ? "…" : "") + entry.raw.slice(start, i + qFolded.length + 70).replace(/\s+/g, " ").trim() + "…";
}

const SORTS = {
  newest:  (a, b) => new Date(b.date) - new Date(a.date),
  oldest:  (a, b) => new Date(a.date) - new Date(b.date),
  title:   (a, b) => (a.title || "").localeCompare(b.title || ""),
  longest: (a, b) => (b.duration || 0) - (a.duration || 0),
};

// Full-page meeting library: accent-insensitive search over title/summary/
// transcript, filters (folder, date range, has video, language), sorting and
// folder management.
export default function LibraryView({ history, folders, hist, onOpen, currentId }) {
  const tr = useT();
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");   // "" = all, "\u0000" = no folder
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [videoOnly, setVideoOnly] = useState(false);
  const [lang, setLang] = useState("");
  const [sort, setSort] = useState("newest");
  const [newFolder, setNewFolder] = useState("");
  const [pendingDelete, setPendingDelete] = useState(null);

  const allFolders = useMemo(
    () => Array.from(new Set([...(folders || []), ...history.map((m) => m.folder).filter(Boolean)])).sort(),
    [folders, history],
  );
  const index = useMemo(() => new Map(history.map((m) => [m.id, haystackOf(m)])), [history]);
  const qFolded = fold(query.trim());

  const results = useMemo(() => {
    const fromT = from ? new Date(`${from}T00:00:00`).getTime() : null;
    const toT = to ? new Date(`${to}T23:59:59.999`).getTime() : null;
    return history.filter((m) => {
      if (folder === "\u0000" ? m.folder : folder && m.folder !== folder) return false;
      if (lang && m.lang !== lang) return false;
      if (videoOnly && !m.videoId) return false;
      const d = new Date(m.date).getTime();
      if (fromT !== null && d < fromT) return false;
      if (toT !== null && d > toT) return false;
      return !qFolded || index.get(m.id)?.folded.includes(qFolded);
    }).sort(SORTS[sort]);
  }, [history, folder, lang, videoOnly, from, to, qFolded, sort, index]);

  const closeDelete = useCallback(() => setPendingDelete(null), []);

  const addFolder = () => {
    const name = newFolder.trim();
    if (!name) return;
    hist.createFolder(name);
    setNewFolder("");
  };
  const clearFilters = () => { setQuery(""); setFolder(""); setFrom(""); setTo(""); setVideoOnly(false); setLang(""); };
  const filtersActive = query || folder || from || to || videoOnly || lang;

  return (
    <div>
      <div className="row-between mb-4">
        <h1 style={{ fontSize: 22 }}>{tr("library")}</h1>
        <OpenDataFolderButton />
      </div>

      <div className="lib-toolbar">
        <input type="search" className="input" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder={tr("search_placeholder")} aria-label={tr("search")} />
        <select className="select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={tr("sort_by")}>
          <option value="newest">{tr("sort_newest")}</option>
          <option value="oldest">{tr("sort_oldest")}</option>
          <option value="title">{tr("sort_title")}</option>
          <option value="longest">{tr("sort_longest")}</option>
        </select>
      </div>

      <div className="lib-filters">
        <Field label={tr("from_date")} htmlFor="lib-from">
          <input id="lib-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={tr("to_date")} htmlFor="lib-to">
          <input id="lib-to" type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label={tr("language")} htmlFor="lib-lang">
          <select id="lib-lang" className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="">{tr("all")}</option>
            {LANGS.map((l) => <option key={l.code} value={l.code}>{l.flag} {l.label}</option>)}
          </select>
        </Field>
        <label className="row text-sm muted" style={{ paddingBottom: 8 }}>
          <input type="checkbox" checked={videoOnly} onChange={(e) => setVideoOnly(e.target.checked)} /> {tr("has_video")}
        </label>
        {filtersActive && <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>{tr("clear_filters")}</button>}
      </div>

      <div className="chip-row" role="group" aria-label={tr("folders")}>
        <button type="button" className="pill" aria-pressed={folder === ""} onClick={() => setFolder("")}>{tr("all")}</button>
        <button type="button" className="pill" aria-pressed={folder === "\u0000"} onClick={() => setFolder("\u0000")}>{tr("no_folder")}</button>
        {allFolders.map((f) => (
          <button key={f} type="button" className="pill row" aria-pressed={folder === f} onClick={() => setFolder(folder === f ? "" : f)}>
            <FolderIcon /> {f}
          </button>
        ))}
        <span className="row" style={{ flexWrap: "nowrap" }}>
          <input className="input" style={{ width: 150, padding: "5px 9px" }} value={newFolder} placeholder={tr("new_folder")}
            aria-label={tr("new_folder")} onChange={(e) => setNewFolder(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addFolder(); }} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={addFolder} disabled={!newFolder.trim()}>+ {tr("add")}</button>
        </span>
      </div>

      <div className="text-xs dim mb-2" aria-live="polite">{tr("n_meetings", { n: results.length, total: history.length })}</div>

      {results.length === 0 ? (
        <div className="empty">
          <div style={{ fontSize: 30, marginBottom: 12 }} aria-hidden="true">📭</div>
          {history.length === 0 ? tr("library_empty") : tr("no_matches")}
        </div>
      ) : (
        <ul className="lib-list" style={{ listStyle: "none" }}>
          {results.map((m) => {
            const li = LANGS.find((l) => l.code === m.lang);
            const snippet = snippetFor(index.get(m.id) || { folded: "", raw: "", titleLen: 0 }, qFolded);
            return (
              <li key={m.id} className="meeting-card" style={m.id === currentId ? { borderColor: "var(--accent)" } : undefined}>
                <button type="button" className="meeting-card-main" onClick={() => onOpen(m)}>
                  <div className="meeting-card-title truncate">{m.title || tr("recording_notes")}</div>
                  <div className="meeting-card-meta">
                    <span>{fmtDateIso(m.date)}</span>
                    <span>{fmtTime(m.duration || 0)}</span>
                    {li && <span title={li.label}>{li.flag}</span>}
                    {m.folder && <span className="text-accent row" style={{ gap: 4 }}><FolderIcon /> {m.folder}</span>}
                    {m.audio_only && <span className="badge">{tr("audio_only")}</span>}
                    {m.videoId && <span className="badge badge-accent">{tr("video")}</span>}
                    {m.attachments?.length > 0 && <span className="badge">📎 {m.attachments.length}</span>}
                    {m.cost?.total > 0 && <span>{fmtCost(m.cost.total)}</span>}
                  </div>
                  {snippet && <div className="meeting-card-snippet">{snippet}</div>}
                </button>
                <button type="button" className="btn-bare text-danger" onClick={() => setPendingDelete(m)}
                  aria-label={tr("delete_named", { name: m.title || tr("recording_notes") })} title={tr("delete")}>
                  <TrashIcon />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        danger
        title={tr("delete_meeting_title")}
        cancelLabel={tr("cancel")}
        confirmLabel={tr("delete")}
        onCancel={closeDelete}
        onConfirm={() => { hist.deleteFromHistory(pendingDelete.id); setPendingDelete(null); }}
      >
        {tr("delete_meeting_body", { name: pendingDelete?.title || "" })}
      </ConfirmDialog>
    </div>
  );
}
