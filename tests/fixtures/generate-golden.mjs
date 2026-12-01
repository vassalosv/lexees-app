// Regenerates golden.json from the PRE-refactor functions in the original
// App.jsx (backed up at .omc/backup/src/App.jsx). Usage:
//   TZ=UTC node tests/fixtures/generate-golden.mjs [path/to/original/App.jsx]
// The date-dependent exporters see a frozen clock (FIXED_ISO).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runCases, FIXED_ISO } from "./cases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] || join(here, "../../.omc/backup/src/App.jsx");
const lines = readFileSync(src, "utf8").split("\n");
// 1-based inclusive line ranges of the original pure helpers.
const ranges = [[30, 61], [66, 81], [83, 372], [678, 684], [1267, 1356], [1606, 1630], [1651, 1660]];
const code = ranges.map(([a, b]) => lines.slice(a - 1, b).join("\n")).join("\n");
const names = ["calcMeetingCost", "fmtCost", "migrateSummary", "fmtTime", "fmtDate", "fmtDateIso", "fmtDateTime",
  "getItemText", "getItemQuote", "getItemStatus", "buildHighlightedSegments", "formatTranscriptPlain",
  "generateMarkdown", "fmtTimestampHmsMs", "generateTranscriptTxt", "generateTranscriptSrt",
  "generateTranscriptVtt", "generateTranscriptCsv", "generateDocxHtml", "colorForSpeaker",
  "buildSummaryPrompt", "buildSummaryFilename", "normalizeSpeakerLabel"];

const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FIXED_ISO])); }
}
const fns = new Function("Date", `${code}\nreturn { ${names.join(", ")} };`)(FrozenDate);
writeFileSync(join(here, "golden.json"), JSON.stringify(runCases(fns), null, 2) + "\n");
console.log("golden.json written");
