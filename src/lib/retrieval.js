// Keyword (BM25-lite) retrieval over transcript chunks, with Greek accent
// folding, used to ground chat answers for transcripts that exceed the budget.
import { estimateTokens, chunkTranscript } from "./chunking.js";

// Lowercase, strip accents/diacritics, final sigma -> sigma.
export function fold(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/ς/g, "σ")
    .normalize("NFD")
    .replace(/[\u0300-\u036F]/g, "");
}

const STOP = new Set(("the a an and or of to in on at for is are was were be it this that with as by from what who when " +
  "how why did do does about και να το τα του της των ο η οι " +
  "ενα μια με για στο στη στον στην απο ειναι " +
  "που τι ποιος ποια ποιο πως γιατι").split(/\s+/).map(fold));

// Cheap stemmer for inflected Greek/English: keep a 6-char prefix.
const stem = (w) => (w.length > 6 ? w.slice(0, 6) : w);

export function tokenize(text) {
  return (fold(text).match(/[\p{L}\p{N}]+/gu) || [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

// chunks: string[] or {text}[]. Returns [{chunk, index, score}] (score > 0),
// best first, at most k.
export function rankChunks(question, chunks, k = 4) {
  const docs = (chunks || []).map((c) => tokenize(typeof c === "string" ? c : c?.text));
  const q = [...new Set(tokenize(question))];
  if (!q.length || !docs.length) return [];
  const N = docs.length;
  const avgLen = docs.reduce((s, d) => s + d.length, 0) / N || 1;
  const df = new Map();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) || 0) + 1);
  const k1 = 1.5, b = 0.75;
  const scored = docs.map((d, index) => {
    const tf = new Map();
    for (const w of d) tf.set(w, (tf.get(w) || 0) + 1);
    let score = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const n = df.get(w) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.length / avgLen)));
    }
    return { chunk: chunks[index], index, score };
  }).filter((r) => r.score > 0);
  scored.sort((a, c) => c.score - a.score || a.index - c.index);
  return scored.slice(0, k);
}

// Returns transcript text for the chat prompt: the whole thing when it fits
// `budgetTokens`, else the best-matching chunks (kept in original order).
export function buildChatContext(transcript, segments, question, budgetTokens = 6000) {
  const chunks = chunkTranscript(transcript, segments, {
    maxTokens: Math.max(100, Math.min(500, Math.floor(budgetTokens / 4))),
  });
  const full = chunks.map((c) => c.text).join("\n");
  if (estimateTokens(full) <= budgetTokens) return full;
  const ranked = rankChunks(question, chunks, chunks.length).map((r) => r.chunk);
  // No keyword hit: fall back to the opening of the meeting.
  const order = ranked.length ? ranked : chunks;
  const picked = [];
  let used = 0;
  for (const c of order) {
    if (used + c.tokens > budgetTokens) continue;
    picked.push(c);
    used += c.tokens;
  }
  picked.sort((a, c) => a.index - c.index);
  let out = "";
  let prev = -1;
  for (const c of picked) {
    out += (prev >= 0 && c.index !== prev + 1 ? "\n[...]\n" : prev >= 0 ? "\n" : "") + c.text;
    prev = c.index;
  }
  return out;
}
