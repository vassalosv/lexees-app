import { migrateSummary, getItemText, getItemStatus } from "./summary.js";
import { fmtTime, fmtDateTime, fmtTimestampHmsMs } from "./format.js";

export function formatTranscriptPlain(transcript, segments) {
  // If speaker-diarized segments are available, format them as a speaker-prefixed
  // plain-text block. Otherwise return the raw transcript string.
  if (!segments || !segments.length) return transcript || "";
  const lines = [];
  let lastSpeaker = null;
  let buf = [];
  const flush = () => { if (buf.length) lines.push(`**${lastSpeaker || "SPEAKER_00"}:** ${buf.join(" ")}`); buf = []; };
  for (const s of segments) {
    if (s.speaker !== lastSpeaker) { flush(); lastSpeaker = s.speaker; }
    buf.push((s.text || "").trim());
  }
  flush();
  return lines.join("\n");
}

// "Screenshot 2 (01:05): caption" lines for exports; the caption is the user's
// note plus the AI description when there is one.
function screenshotLines(screenshots) {
  return (screenshots || []).filter(Boolean).map((sh, i) => ({
    n: i + 1,
    when: typeof sh.t === "number" ? fmtTime(Math.max(0, Math.floor(sh.t))) : "",
    caption: [sh.caption, sh.ai_caption].map((x) => String(x || "").trim()).filter(Boolean).join(" "),
    file: `${sh.id}.${sh.ext || "jpg"}`,
  }));
}

export function generateMarkdown(summary, transcript, elapsed, segments, screenshots) {
  const s = migrateSummary(summary);
  const date = fmtDateTime(new Date().toISOString());
  let md = `# ${s.title || "Recording Notes"}\n\n`;
  md += `> Duration: ${fmtTime(elapsed)} · ${date}\n\n`;
  if (s.summary) md += `## Summary\n\n${s.summary}\n\n`;
  const sections = [
    { key: "key_points", label: "Key Points", numbered: true },
    { key: "issues",     label: "Issues",     issue: true },
    { key: "decisions",  label: "Decisions",  numbered: true },
    { key: "next_steps", label: "Next Steps", checkbox: true },
  ];
  for (const { key, label, numbered, checkbox, issue } of sections) {
    const items = s[key];
    if (!items?.length) continue;
    md += `## ${label}\n\n`;
    items.forEach((item, i) => {
      const text = getItemText(item);
      if (issue) {
        const status = getItemStatus(item) || "unresolved";
        const mark = status === "resolved" ? "✅" : "🔴";
        md += `- ${mark} **${status.toUpperCase()}** — ${text}\n`;
      } else if (checkbox) md += `- [ ] ${text}\n`;
      else md += `${i + 1}. ${text}\n`;
    });
    md += `\n`;
  }
  const shotLines = screenshotLines(screenshots);
  if (shotLines.length) {
    md += `## Screenshots\n\n`;
    for (const l of shotLines) {
      md += `${l.n}. **${l.when ? `[${l.when}] ` : ""}Screenshot ${l.n}**${l.caption ? ` — ${l.caption}` : ""}\n   ![Screenshot ${l.n}](../screenshots/${l.file})\n`;
    }
    md += `\n`;
  }
  md += `---\n\n## Full Transcript\n\n${formatTranscriptPlain(transcript, segments)}\n`;
  return md;
}

// ──────────────────────────────────────────────────────────────────
// Transcript export formats (0.9.3+).
// Each helper takes the same `(transcript, segments, title)` inputs and
// returns a plain-text string ready to download. When `segments` is a
// non-empty array of {start, end, text, speaker?}, the timed formats
// (SRT, VTT, CSV, TXT-with-stamps) use the segment timestamps directly.
// When segments are missing (older history entries, or short clips that
// didn't get a segment breakdown), the helpers degrade gracefully:
//   - SRT / VTT: emit a single cue covering 00:00:00 → 99:59:59 with the
//     whole transcript inside, so the file is still loadable in players.
//   - CSV: emit a single row with empty start/end.
//   - TXT: just the plain transcript without timestamps.
// ──────────────────────────────────────────────────────────────────

// Plain text. With segments → "[mm:ss] text" per line, grouped by speaker
// when diarization labels are present. Without segments → just the
// transcript as-is.
export function generateTranscriptTxt(transcript, segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return (transcript || "").trim() + "\n";
  }
  const lines = [];
  let lastSpeaker = null;
  for (const seg of segments) {
    const start = typeof seg.start === "number" ? seg.start : 0;
    const m = Math.floor(start / 60);
    const s = Math.floor(start % 60);
    const stamp = `[${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}]`;
    const spk = seg.speaker || null;
    if (spk && spk !== lastSpeaker) {
      lines.push("");
      lines.push(`${spk}:`);
      lastSpeaker = spk;
    }
    lines.push(`${stamp} ${(seg.text || "").trim()}`);
  }
  return lines.join("\n") + "\n";
}

// SubRip subtitle format. Cue indexes are 1-based; timestamps use comma as
// milliseconds separator per spec.
export function generateTranscriptSrt(transcript, segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return `1\n00:00:00,000 --> 99:59:59,000\n${(transcript || "").trim()}\n`;
  }
  const parts = [];
  segments.forEach((seg, i) => {
    const start = typeof seg.start === "number" ? seg.start : 0;
    const end   = typeof seg.end   === "number" ? seg.end   : start + 1;
    const prefix = seg.speaker ? `${seg.speaker}: ` : "";
    parts.push(
      String(i + 1),
      `${fmtTimestampHmsMs(start, ",")} --> ${fmtTimestampHmsMs(end, ",")}`,
      `${prefix}${(seg.text || "").trim()}`,
      "",
    );
  });
  return parts.join("\n");
}

// WebVTT — like SRT but with a header, dot as ms separator, and optional
// cue identifiers (we use sequential ones for consistency with SRT).
export function generateTranscriptVtt(transcript, segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return `WEBVTT\n\n00:00:00.000 --> 99:59:59.000\n${(transcript || "").trim()}\n`;
  }
  const parts = ["WEBVTT", ""];
  segments.forEach((seg, i) => {
    const start = typeof seg.start === "number" ? seg.start : 0;
    const end   = typeof seg.end   === "number" ? seg.end   : start + 1;
    const prefix = seg.speaker ? `<v ${seg.speaker}>` : "";
    parts.push(
      String(i + 1),
      `${fmtTimestampHmsMs(start, ".")} --> ${fmtTimestampHmsMs(end, ".")}`,
      `${prefix}${(seg.text || "").trim()}`,
      "",
    );
  });
  return parts.join("\n");
}

// CSV with a header row. Quotes any field containing comma, double-quote,
// or newline by RFC 4180 rules (double-up internal quotes, wrap in quotes).
// Excel reads this directly with the comma delimiter, no BOM needed for
// recent Excel versions, but we prepend a UTF-8 BOM so older Windows
// Excel installs don't garble Greek / non-ASCII text.
export function generateTranscriptCsv(transcript, segments) {
  const escape = (v) => {
    const s = String(v ?? "");
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = "start,end,speaker,text";
  let body;
  if (!Array.isArray(segments) || segments.length === 0) {
    body = `,,,${escape((transcript || "").trim())}`;
  } else {
    body = segments.map((seg) => {
      const start = typeof seg.start === "number" ? fmtTimestampHmsMs(seg.start, ".") : "";
      const end   = typeof seg.end   === "number" ? fmtTimestampHmsMs(seg.end,   ".") : "";
      return [escape(start), escape(end), escape(seg.speaker || ""), escape((seg.text || "").trim())].join(",");
    }).join("\n");
  }
  // ﻿ = UTF-8 BOM. Defensive for legacy Excel.
  return "﻿" + header + "\n" + body + "\n";
}

export function generateDocxHtml(summary, transcript, elapsed, segments, screenshots) {
  const s = migrateSummary(summary);
  const date = fmtDateTime(new Date().toISOString());
  const esc = (x) => (x || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><style>
  @page { size: A4; margin: 2.5cm; }
  body { font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #1a1a1a; line-height: 1.6; }
  h1 { font-size: 22pt; color: #c0501d; margin-bottom: 4pt; border-bottom: 2px solid #c0501d; padding-bottom: 6pt; }
  h2 { font-size: 14pt; color: #2e75b6; margin-top: 18pt; margin-bottom: 8pt; }
  .meta { color: #666; font-size: 10pt; margin-bottom: 16pt; }
  .summary-box { background: #f5f5f5; border-left: 4px solid #c0501d; padding: 10pt 14pt; margin-bottom: 14pt; }
  ul, ol { margin-left: 10pt; } li { margin-bottom: 4pt; }
  .issue-resolved   { color: #2e7d32; } .issue-resolved::before   { content: "\\2705  RESOLVED — "; font-weight: bold; }
  .issue-unresolved { color: #c62828; } .issue-unresolved::before { content: "\\1F534  UNRESOLVED — "; font-weight: bold; }
  .next-step { color: #c0501d; }
  .transcript { background: #fafafa; border: 1px solid #e0e0e0; padding: 12pt; font-size: 10pt; color: #444; white-space: pre-wrap; word-wrap: break-word; margin-top: 12pt; }
  .speaker { font-weight: 700; color: #2e75b6; }
  hr { border: none; border-top: 1px solid #ddd; margin: 18pt 0; }
</style></head><body>`;
  html += `<h1>${esc(s.title || "Recording Notes")}</h1>`;
  html += `<p class="meta">Duration: ${fmtTime(elapsed)} &middot; ${esc(date)}</p>`;
  if (s.summary) html += `<div class="summary-box">${esc(s.summary).replace(/\n/g, "<br>")}</div>`;
  if (s.key_points?.length) {
    html += `<h2>Key Points</h2><ol>`;
    s.key_points.forEach((p) => { html += `<li>${esc(getItemText(p))}</li>`; });
    html += `</ol>`;
  }
  if (s.issues?.length) {
    html += `<h2>Issues</h2><ul>`;
    s.issues.forEach((p) => {
      const status = getItemStatus(p) || "unresolved";
      html += `<li class="issue-${status}">${esc(getItemText(p))}</li>`;
    });
    html += `</ul>`;
  }
  if (s.decisions?.length) {
    html += `<h2>Decisions</h2><ol>`;
    s.decisions.forEach((p) => { html += `<li>${esc(getItemText(p))}</li>`; });
    html += `</ol>`;
  }
  if (s.next_steps?.length) {
    html += `<h2>Next Steps</h2><ul>`;
    s.next_steps.forEach((p) => { html += `<li class="next-step">&#9744; ${esc(getItemText(p))}</li>`; });
    html += `</ul>`;
  }
  const shotLines = screenshotLines(screenshots);
  if (shotLines.length) {
    html += `<h2>Screenshots</h2><ol>`;
    shotLines.forEach((l) => { html += `<li><b>${l.when ? `[${esc(l.when)}] ` : ""}Screenshot ${l.n}</b>${l.caption ? ` &mdash; ${esc(l.caption)}` : ""}</li>`; });
    html += `</ol>`;
  }
  html += `<hr/><h2>Full Transcript</h2><div class="transcript">`;
  if (segments && segments.length) {
    let last = null;
    segments.forEach((seg) => {
      if (seg.speaker && seg.speaker !== last) {
        if (last !== null) html += `<br/><br/>`;
        html += `<span class="speaker">${esc(seg.speaker)}:</span> `;
        last = seg.speaker;
      }
      html += `${esc((seg.text || "").trim())} `;
    });
  } else {
    html += esc(transcript);
  }
  html += `</div></body></html>`;
  return html;
}

// ── Summaries (auto-saved markdown) ──
// Filename format: "<yyyy-mm-dd>-<title-slug>.md", regex-validated server-side
// to /^[A-Za-z0-9_\-]{1,80}\.md$/. We slugify the title aggressively (lowercase
// ASCII letters + digits, dashes for everything else) and truncate so even very
// long titles fit. The date prefix gives a chronological sort in any file
// browser without needing to read mtime.
export function buildSummaryFilename(title, dateIso) {
  const d = dateIso ? new Date(dateIso) : new Date();
  // ISO date in YYYY-MM-DD using UTC components (calendar date matches the
  // value the server-side test would compute regardless of host timezone).
  const yyyy = d.getFullYear();
  const mm   = String(d.getMonth() + 1).padStart(2, "0");
  const dd   = String(d.getDate()).padStart(2, "0");
  const datePart = `${yyyy}-${mm}-${dd}`;
  const slug = (title || "notes")
    .toLowerCase()
    // Strip diacritics so Greek "Σύσκεψη" → "syskepsh"-style transliteration
    // is not attempted; we just reduce to alnum + dashes via the next step.
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "")            // drop non-ASCII (incl. Greek)
    .replace(/[^a-z0-9]+/g, "-")             // collapse runs to single dash
    .replace(/^-+|-+$/g, "")                 // trim dashes
    .slice(0, 50) || "notes";
  return `${datePart}-${slug}.md`;
}
