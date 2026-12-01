import { SPEAKER_COLORS } from "./constants.js";
import { cleanSummary } from "./summaryClean.js";

// Backward-compatibility layer for history entries saved under the old schema
// (action_items / follow_ups). Old entries keep rendering; we just remap their
// sections so the new render code doesn't need to know they exist.
// The result is also de-looped (cleanSummary): repeated sentences and the same
// item copied once per speaker are dropped, which repairs entries saved before
// 0.9.7 without touching the stored data.
export function migrateSummary(summary) {
  if (!summary) return summary;
  if (summary.issues || summary.next_steps) return cleanSummary(summary);  // already new-format
  const next_steps = [
    ...(summary.action_items || []),
    ...(summary.follow_ups || []),
  ];
  return cleanSummary({
    ...summary,
    issues: summary.issues || [],
    next_steps,
  });
}

// Handle both old string[] format and new {text, quote, status?}[] format.
// `status` only appears on `issues` items and is "resolved" | "unresolved".
export const getItemText   = (item) => (typeof item === "string" ? item : item?.text || "");
export const getItemQuote  = (item) => (typeof item === "object" && item?.quote) ? item.quote : null;
export const getItemStatus = (item) => (typeof item === "object" && item?.status) ? item.status : null;

export function buildHighlightedSegments(transcript, allQuotes) {
  if (!transcript) return [];
  if (!allQuotes || !allQuotes.length) return [{ text: transcript, id: null, color: null }];

  let segments = [{ text: transcript, id: null, color: null }];

  for (const { id, quote, color } of allQuotes) {
    if (!quote || quote.trim().length < 4) continue;
    const lowerQuote = quote.toLowerCase().trim();

    segments = segments.flatMap((seg) => {
      if (seg.id !== null) return [seg];
      const lowerText = seg.text.toLowerCase();
      const idx = lowerText.indexOf(lowerQuote);
      if (idx === -1) return [seg];
      const result = [];
      if (idx > 0) result.push({ text: seg.text.slice(0, idx), id: null, color: null });
      result.push({ text: seg.text.slice(idx, idx + quote.length), id, color });
      if (idx + quote.length < seg.text.length)
        result.push({ text: seg.text.slice(idx + quote.length), id: null, color: null });
      return result;
    });
  }
  return segments;
}

// Normalize an OpenAI "diarized_json" speaker label (e.g. "speaker_0") to the
// SPEAKER_00 format the rest of the app uses (pyannote's convention), so UI
// components that regex-match /SPEAKER_(\d+)/ continue to work unchanged.
// Custom names (e.g. "Ray" when known_speaker_names was passed) are preserved.
export function normalizeSpeakerLabel(raw) {
  if (!raw) return "SPEAKER_00";
  const m = /^speaker[_-]?(\d+)$/i.exec(raw.trim());
  if (!m) return raw;  // custom name — keep as-is
  return `SPEAKER_${String(parseInt(m[1], 10)).padStart(2, "0")}`;
}

export function colorForSpeaker(speaker, index) {
  // Prefer index order if we can parse the "SPEAKER_NN" label, else fall back to `index`.
  const m = /SPEAKER_(\d+)/.exec(speaker || "");
  const n = m ? parseInt(m[1], 10) : index;
  return SPEAKER_COLORS[n % SPEAKER_COLORS.length];
}
