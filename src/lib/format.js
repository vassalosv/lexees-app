export function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// ISO calendar date in the host's local time zone — used as a prefix on the
// sidebar entry titles so they line up visually with the matching .md/.mp3
// filenames on disk (which use the same yyyy-mm-dd-slug pattern).
export function fmtDateIso(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const yyyy = d.getFullYear();
  const mm   = String(d.getMonth() + 1).padStart(2, "0");
  const dd   = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function fmtDateTime(iso) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
// "HH:MM:SS.mmm" — used by SRT (comma-separator), VTT (dot-separator), and
// the timed TXT format. SRT historically uses a comma between seconds and
// milliseconds; everyone else uses a dot. The `sep` argument lets one helper
// generate both.
export function fmtTimestampHmsMs(seconds, sep = ".") {
  const ms = Math.max(0, Math.floor((seconds || 0) * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const milli = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${sep}${String(milli).padStart(3, "0")}`;
}

// Human-readable byte size. `kbDecimals` controls precision of the KB tier
// (the speaker list shows 1 decimal, attachment chips show 0).
export function fmtSize(bytes, kbDecimals = 1) {
  return bytes < 1024 ? `${bytes} B`
    : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(kbDecimals)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
