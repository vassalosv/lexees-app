// Shared golden-test inputs. `runCases(fns)` calls each export-format / prompt /
// helper function with fixed inputs and returns plain JSON-able results, so the
// same inputs can be run against the ORIGINAL App.jsx functions (to produce
// golden.json) and against src/lib (the test).
export const FIXED_ISO = "2025-03-14T10:30:00.000Z";

export const SUMMARY = {
  title: "Σύσκεψη <Q3> & planning",
  summary: "We discussed the roadmap & \"budget\".\nΕπίσης συζητήθηκε το Q3.",
  speakers: [{ speaker: "SPEAKER_00", contribution: "Led the discussion." }],
  key_points: [{ text: "Roadmap approved", quote: "roadmap is approved" }, "Plain string point", { text: "Μεταφορά στο cloud", quote: "μεταφορά στο cloud" }],
  issues: [{ text: "Budget unclear", status: "unresolved", quote: "budget unclear" }, { text: "Hiring done", status: "resolved" }, { text: "No status issue" }],
  decisions: [{ text: "Ship in May", speaker: "SPEAKER_01" }, "Use Postgres"],
  next_steps: [{ text: "Write spec", speaker: "SPEAKER_00" }, "Book room"],
};
export const OLD_SUMMARY = {
  title: "Old format",
  summary: "legacy",
  key_points: ["a"],
  action_items: ["do X", { text: "do Y" }],
  follow_ups: ["follow Z"],
  decisions: [],
};
export const SEGMENTS = [
  { start: 0, end: 4.2, text: " Hello everyone, welcome. ", speaker: "SPEAKER_00" },
  { start: 4.2, end: 9.75, text: "Thanks, let's start with the \"budget\".", speaker: "SPEAKER_01" },
  { start: 9.75, end: 12, text: "Καλημέρα σε όλους, ξεκινάμε;", speaker: "SPEAKER_01" },
  { start: 3725.5, end: 3730.001, text: "Line,with\nnewline", speaker: "SPEAKER_00" },
  { start: 3731, text: "no end no speaker" },
];
export const PLAIN_SEGMENTS = [
  { start: 1, end: 2, text: "one" },
  { start: 2, end: 3.5, text: "two" },
];
export const TRANSCRIPT = "Hello everyone, welcome. Thanks, let's start with the budget. Καλημέρα σε όλους.";

export function runCases(f) {
  const out = {};
  const sums = { new: SUMMARY, old: OLD_SUMMARY };
  const segs = { diar: SEGMENTS, plain: PLAIN_SEGMENTS, none: null, empty: [] };
  for (const [sn, s] of Object.entries(sums)) {
    out[`migrateSummary:${sn}`] = f.migrateSummary(s);
    for (const [gn, g] of Object.entries(segs)) {
      out[`markdown:${sn}:${gn}`] = f.generateMarkdown(s, TRANSCRIPT, 3725, g);
      out[`docx:${sn}:${gn}`] = f.generateDocxHtml(s, TRANSCRIPT, 3725, g);
    }
  }
  for (const [gn, g] of Object.entries(segs)) {
    out[`plain:${gn}`] = f.formatTranscriptPlain(TRANSCRIPT, g);
    out[`txt:${gn}`] = f.generateTranscriptTxt(TRANSCRIPT, g);
    out[`srt:${gn}`] = f.generateTranscriptSrt(TRANSCRIPT, g);
    out[`vtt:${gn}`] = f.generateTranscriptVtt(TRANSCRIPT, g);
    out[`csv:${gn}`] = f.generateTranscriptCsv(TRANSCRIPT, g);
    for (const d of ["trimmed", "extensive"]) {
      out[`prompt:${d}:${gn}`] = f.buildSummaryPrompt(TRANSCRIPT, "Greek + English", "Respond in Greek.", d, g);
    }
  }
  out["md-empty-summary"] = f.generateMarkdown({ title: "", summary: "" }, "", 0, null);
  for (const [t, d] of [["Σύσκεψη Q3 planning", FIXED_ISO], ["", FIXED_ISO], [null, "2024-12-31T12:00:00Z"], ["A very long title ".repeat(10), "2024-01-05T12:00:00Z"]]) {
    out[`filename:${t}:${d}`] = f.buildSummaryFilename(t, d);
  }
  out.hmsms = [0, 0.5, 61.001, 3725.5, -3, null].map((x) => [f.fmtTimestampHmsMs(x), f.fmtTimestampHmsMs(x, ",")]);
  out.fmtTime = [0, 5, 59.9, 61, 3725, 7200].map((x) => f.fmtTime(x));
  out.fmtDate = f.fmtDate(FIXED_ISO);
  out.fmtDateIso = [f.fmtDateIso(FIXED_ISO), f.fmtDateIso("garbage")];
  out.fmtDateTime = f.fmtDateTime(FIXED_ISO);
  out.items = [null, "str", { text: "t", quote: "q", status: "resolved" }, {}].map((i) => [f.getItemText(i), f.getItemQuote(i), f.getItemStatus(i)]);
  out.highlight = [
    f.buildHighlightedSegments("", []),
    f.buildHighlightedSegments("abc", null),
    f.buildHighlightedSegments("We decided: Ship in May. Then Use Postgres now.", [
      { id: "a", quote: "ship in may", color: "#1" },
      { id: "b", quote: "use postgres", color: "#2" },
      { id: "c", quote: "xx", color: "#3" },
      { id: "d", quote: "not there", color: "#4" },
    ]),
  ];
  out.speakerLabel = [null, "speaker_0", "Speaker-12", "Ray", "SPEAKER_03"].map((x) => f.normalizeSpeakerLabel(x));
  out.speakerColor = [["SPEAKER_00", 5], ["SPEAKER_09", 0], ["Ray", 3], [null, 8]].map(([s, i]) => f.colorForSpeaker(s, i));
  out.cost = [
    { engine: "claude", model: "claude-sonnet-4-20250514", inputTokens: 1000, outputTokens: 500, audioSec: 600, whisperEngine: "openai" },
    { engine: "openai", model: "unknown", inputTokens: 2000, outputTokens: 100, audioSec: 30, whisperEngine: "local" },
    { engine: "local", inputTokens: 9999, outputTokens: 9999, audioSec: 60, whisperEngine: "openai" },
    { engine: "none" },
    { engine: "claude", model: "claude-3-haiku-20240307", inputTokens: 10, outputTokens: 10 },
  ].map((a) => f.calcMeetingCost(a));
  out.fmtCost = [0, 0.0000004, 0.0005, 0.005, 0.5, 12.3456].map((x) => f.fmtCost(x));
  return out;
}
