import { useEffect, useRef, useState } from "react";
import { FolderIcon, ChevronIcon } from "./icons.jsx";
import { useT } from "../hooks/useI18n.js";

// --- FolderPicker --- assign a meeting to a folder or create a new one.
export default function FolderPicker({ entryId, currentFolder, folders, onAssign, onCreate }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) { setOpen(false); setCreating(false); } };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleCreate = () => {
    const name = newName.trim();
    if (!name) return;
    onCreate(name);
    onAssign(entryId, name);
    setCreating(false);
    setNewName("");
    setOpen(false);
  };

  return (
    <div ref={ref} className="menu-wrap">
      <button
        type="button"
        className={`btn btn-sm ${currentFolder ? "btn-accent-outline" : "btn-ghost"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { setOpen(!open); setCreating(false); }}
      >
        <FolderIcon />
        <span>{currentFolder || tr("no_folder")}</span>
        <ChevronIcon open={open} />
      </button>

      {open && (
        <div className="menu left" role="menu">
          <button type="button" role="menuitemradio" aria-checked={!currentFolder} className="menu-item"
            onClick={() => { onAssign(entryId, null); setOpen(false); }}>
            {tr("no_folder")}
          </button>
          {folders.map((f) => (
            <button key={f} type="button" role="menuitemradio" aria-checked={f === currentFolder} className="menu-item"
              onClick={() => { onAssign(entryId, f); setOpen(false); }}>
              <FolderIcon /> {f}
            </button>
          ))}
          <div className="menu-sep" />
          {creating ? (
            <div className="row" style={{ padding: "6px 10px", flexWrap: "nowrap" }}>
              <input
                autoFocus
                className="input"
                aria-label={tr("folder_name")}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); if (e.key === "Escape") { setCreating(false); setNewName(""); } }}
                placeholder={tr("folder_name")}
              />
              <button type="button" className="btn btn-primary btn-sm" onClick={handleCreate}>{tr("add")}</button>
            </div>
          ) : (
            <button type="button" className="menu-item" onClick={() => setCreating(true)}>+ {tr("create_folder")}</button>
          )}
        </div>
      )}
    </div>
  );
}
