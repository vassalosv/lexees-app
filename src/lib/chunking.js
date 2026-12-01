// Token estimation, transcript chunking and partial-summary merging.
// Greek tokenizes ~2-3x worse than English, so estimates are script-aware
// (and deliberately pessimistic: local GGUF tokenizers can approach ~1.8
// chars/token on Greek).
import { getItemText, getItemQuote, getItemStatus } from "./summary.js";

const GREEK_RE = /[\u0370-\u03FF\u1F00-\u1FFF]/g;
const GREEK_CHARS_PER_TOKEN = 1.8;

export function estimateTokens(text) {
  if (!text) return 0;
  const s = String(text);
  const greek = (s.match(GREEK_RE) || []).length;
  const other = s.length - greek;
  return Math.ceil(greek / GREEK_CHARS_PER_TOKEN + other / 4);
}

// Split into sentence-ish pieces (incl. the Greek question mark U+037E);
// hard-splits any piece larger than maxTokens.
function splitSentences(text, maxTokens) {
  const parts = String(text || "").split(/(?<=[.!?;\u037E\u2026\n])\s+/).filter((p) => p.trim());
  const out = [];
  const maxChars = Math.max(20, Math.floor(maxTokens * GREEK_CHARS_PER_TOKEN));
  for (const p of parts) {
    if (estimateTokens(p) <= maxTokens) { out.push(p.trim()); continue; }
    for (let i = 0; i < p.length; i += maxChars) out.push(p.slice(i, i + maxChars).trim());
  }
  return out.filter(Boolean);
}

// Units are {text, start?, end?}. With diarized segments, consecutive segments
// of one speaker merge into a "SPEAKER: ..." unit (capped at maxTokens/2).
function buildUnits(text, segments, maxTokens) {
  const segs = Array.isArray(segments) ? segments.filter((s) => (s.text || "").trim()) : [];
  if (!segs.length) return splitSentences(text, maxTokens).map((t) => ({ text: t }));
  const cap = Math.max(1, Math.floor(maxTokens / 2));
  const merged = [];
  let cur = null;
  for (const s of segs) {
    const body = (s.text || "").trim();
    if (cur && cur.speaker === (s.speaker || null) && estimateTokens(cur.body + " " + body) <= cap) {
      cur.body += " " + body;
      if (typeof s.end === "number") cur.end = s.end;
    } else {
      cur = { speaker: s.speaker || null, body, start: s.start, end: s.end };
      merged.push(cur);
    }
  }
  const out = [];
  for (const u of merged) {
    const label = u.speaker ? `${u.speaker}: ` : "";
    // A single huge segment still has to fit: split it on sentences.
    const pieces = estimateTokens(label + u.body) > maxTokens ? splitSentences(u.body, maxTokens - 10) : [u.body];
    pieces.forEach((p, i) => out.push({ text: `${i === 0 ? label : ""}${p}`, start: u.start, end: u.end }));
  }
  return out;
}

// -> [{index, text, tokens, start?, end?}]; chunks <= maxTokens (estimated),
// consecutive chunks share ~`overlap` tokens of trailing context.
export function chunkTranscript(text, segments, { maxTokens = 3000, overlap = 0 } = {}) {
  const units = buildUnits(text, segments, maxTokens).map((u) => ({ ...u, tokens: estimateTokens(u.text) + 1 }));
  const chunks = [];
  let cur = [];
  let curTokens = 0;
  const close = () => {
    if (!cur.length) return;
    const starts = cur.map((u) => u.start).filter((v) => typeof v === "number");
    const ends = cur.map((u) => u.end).filter((v) => typeof v === "number");
    const body = cur.map((u) => u.text).join("\n");
    chunks.push({
      index: chunks.length,
      text: body,
      tokens: estimateTokens(body),
      ...(starts.length ? { start: starts[0] } : {}),
      ...(ends.length ? { end: ends[ends.length - 1] } : {}),
    });
  };
  for (const u of units) {
    if (cur.length && curTokens + u.tokens > maxTokens) {
      close();
      // carry trailing units as overlap, always leaving room for the new unit
      const carry = [];
      let ct = 0;
      for (let i = cur.length - 1; i >= 1 && overlap > 0; i--) {
        if (ct + cur[i].tokens > overlap || ct + cur[i].tokens + u.tokens > maxTokens) break;
        carry.unshift(cur[i]);
        ct += cur[i].tokens;
      }
      cur = carry;
      curTokens = ct;
    }
    cur.push(u);
    curTokens += u.tokens;
  }
  close();
  return chunks;
}

const foldKey = (s) => String(s || "")
  .toLowerCase().normalize("NFD").replace(/[\u0300-\u036F]/g, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const LIST_KEYS = ["key_points", "issues", "decisions", "next_steps"];

// Merge partial map-step summaries: lists are concatenated and de-duplicated
// (first occurrence wins, quote/speaker gaps are filled from later duplicates;
// a later issue status wins), quotes are kept verbatim.
export function mergeSummaries(partials) {
  const list = (partials || []).filter(Boolean);
  const merged = { title: "", summary: "" };
  const summaries = [];
  for (const p of list) {
    if (!merged.title && p.title) merged.title = p.title;
    if (p.summary) summaries.push(p.summary);
  }
  merged.summary = summaries.join("\n\n");
  for (const key of LIST_KEYS) {
    const seen = new Map();
    const out = [];
    for (const p of list) {
      for (const item of p[key] || []) {
        const k = foldKey(getItemText(item));
        if (!k) continue;
        if (!seen.has(k)) {
          const copy = typeof item === "string" ? item : { ...item };
          seen.set(k, copy);
          out.push(copy);
        } else {
          const prev = seen.get(k);
          if (typeof prev === "object" && typeof item === "object") {
            if (!getItemQuote(prev) && getItemQuote(item)) prev.quote = item.quote;
            if (!prev.speaker && item.speaker) prev.speaker = item.speaker;
            if (getItemStatus(item)) prev.status = getItemStatus(item);
          }
        }
      }
    }
    merged[key] = out;
  }
  const spk = new Map();
  for (const p of list) {
    for (const s of p.speakers || []) {
      if (!s?.speaker) continue;
      if (!spk.has(s.speaker)) spk.set(s.speaker, { ...s });
      else if (s.contribution) {
        const prev = spk.get(s.speaker);
        prev.contribution = [prev.contribution, s.contribution].filter(Boolean).join(" ");
      }
    }
  }
  if (spk.size) merged.speakers = [...spk.values()];
  return merged;
}
