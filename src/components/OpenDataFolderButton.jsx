import { useEffect, useState } from "react";
import { FolderIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// Fetches /api/paths once and opens the data folder via Electron's shell,
// falling back to copying the path in the browser/dev build. Shows inline
// status for ~2 s so the user gets feedback even when the OS open fails
// silently (e.g. corporate AV policies).
export default function OpenDataFolderButton() {
  const tr = useT();
  const [paths, setPaths]   = useState(null);
  const [status, setStatus] = useState("");   // "", "copied", "opened", "error: <msg>"
  useEffect(() => {
    fetch("/api/paths").then((r) => r.json()).then(setPaths).catch(() => {});
  }, []);
  if (!paths) return null;
  const isElectron = typeof window !== "undefined" && window.lexees?.isElectron;
  // The data_dir root: recordings/, summaries/ and speakers/ are siblings under it.
  const targetPath = paths.data_dir;

  const flash = (s) => { setStatus(s); setTimeout(() => setStatus(""), 2000); };

  const handleClick = async () => {
    if (isElectron && window.lexees?.openPath) {
      const err = await window.lexees.openPath(targetPath);
      if (err) {
        console.warn("openPath returned:", err);
        flash(`error: ${err}`);
      } else {
        flash("opened");
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(targetPath);
      flash("copied");
    } catch (e) {
      flash(`error: ${e.message}`);
    }
  };

  const isErr = status.startsWith("error");
  let label;
  if (status === "copied")       label = tr("path_copied");
  else if (status === "opened")  label = tr("opened_in_explorer");
  else if (isErr)                label = tr("could_not_open");
  else                           label = isElectron ? tr("open_in_explorer") : tr("copy_folder_path");

  return (
    <button type="button" className={`btn ${isErr ? "btn-danger-outline" : "btn-ghost"}`} onClick={handleClick} title={targetPath}>
      <FolderIcon /> {label}
    </button>
  );
}
