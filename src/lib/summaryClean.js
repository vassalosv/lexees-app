// Post-processing for LLM summaries. Small local models (and sometimes cloud
// ones) fall into loops: the same sentence repeated inside a paragraph, the
// same action item listed once per speaker, or one identical "contribution"
// copied to every speaker. Nothing here invents content; it only removes
// repetition. Pure functions, safe to run on already-clean summaries (idempotent).

const fold = (s) => String(s || "")
  .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const tokens = (s) => fold(s).split(" ").filter(Boolean);

const textOf = (item) => (typeof item === "string" ? item : item?.text || "");

// Same wording, or (for 4+ word texts) a word-set Jaccard overlap >= threshold.
export function isNearDuplicate(a, b, threshold = 0.8) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(" ") === tb.join(" ")) return true;
  if (Math.min(ta.length, tb.length) < 4) return false;
  const A = new Set(ta);
  const B = new Set(tb);
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter) >= threshold;
}

// Drop repeated sentences from a block of text (paragraph breaks are kept).
// Sentences are compared across paragraphs too, so a looped model that restates
// its opening paragraph at the end loses the restatement.
export function dedupeSentences(text, threshold = 0.9) {
  const src = String(text || "");
  if (!src.trim()) return src;
  const seen = [];
  const out = [];
  for (const para of src.split(/\n{2,}/)) {
    const sentences = para.match(/[^.!?;·\n]+[.!?;·]*\s*/g) || [para];
    const kept = [];
    for (const s of sentences) {
      if (!fold(s)) { kept.push(s); continue; }
      if (seen.some((x) => isNearDuplicate(x, s, threshold))) continue;
      seen.push(s);
      kept.push(s);
    }
    const joined = kept.join("").trim();
    if (joined) out.push(joined);
  }
  return out.join("\n\n");
}

// De-duplicate a list of summary items ({text, quote?, speaker?, status?} or
// plain strings). The first occurrence wins; quote/speaker gaps are filled
// from later duplicates.
export function dedupeItems(list) {
  if (!Array.isArray(list)) return list;
  const out = [];
  for (const item of list) {
    const text = dedupeSentences(textOf(item), 0.9);
    if (!fold(text)) continue;
    const prev = out.find((o) => isNearDuplicate(textOf(o), text));
    if (prev) {
      if (typeof prev === "object" && typeof item === "object") {
        if (!prev.quote && item.quote) prev.quote = item.quote;
        if (!prev.speaker && item.speaker) prev.speaker = item.speaker;
      }
      continue;
    }
    out.push(typeof item === "string" ? text : { ...item, text });
  }
  return out;
}

// One contribution per speaker; a contribution identical to an earlier
// speaker's is a copy-paste artefact, not information, so it is dropped.
export function dedupeSpeakers(list) {
  if (!Array.isArray(list)) return list;
  const out = [];
  for (const sp of list) {
    if (!sp || typeof sp !== "object") continue;
    const contribution = dedupeSentences(sp.contribution, 0.9);
    if (!fold(contribution)) continue;
    if (out.some((o) => isNearDuplicate(o.contribution, contribution))) continue;
    out.push({ ...sp, contribution });
  }
  return out;
}

// Returns the SAME object when there was nothing to remove (stable identity
// keeps React memoisation and reference-equality checks quiet).
export function cleanSummary(summary) {
  if (!summary || typeof summary !== "object") return summary;
  const out = { ...summary };
  if (typeof out.summary === "string") out.summary = dedupeSentences(out.summary);
  for (const key of ["key_points", "issues", "decisions", "next_steps"]) {
    if (Array.isArray(out[key])) out[key] = dedupeItems(out[key]);
  }
  if (Array.isArray(out.speakers)) out.speakers = dedupeSpeakers(out.speakers);
  return JSON.stringify(out) === JSON.stringify(summary) ? summary : out;
}
