import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummaryPrompt, buildChatSystemPrompt, buildMapPrompt, buildReducePrompt, langInstructionFor } from "../src/lib/prompts.js";

test("summary prompt embeds speakers when diarized", () => {
  const p = buildSummaryPrompt("t", "English", "Respond.", "trimmed", [{ speaker: "SPEAKER_00", text: "hi" }]);
  assert.match(p, /SPEAKER-DIARIZED/);
  assert.match(p, /SPEAKER_00: hi/);
});

test("Greek language yields Greek-output instructions", () => {
  assert.match(langInstructionFor("el-en", "Greek + English"), /in Greek/);
  assert.match(langInstructionFor("en-US", "English"), /same language/);
  assert.match(buildMapPrompt({ chunk: "x", lang: "el-GR", langLabel: "Ελληνικά", detail: "trimmed" }), /respond in Greek/i);
  const r = buildReducePrompt({ partials: { a: 1 }, lang: "el-en", langLabel: "x", detail: "extensive" });
  assert.match(r, /Respond in Greek/);
  assert.match(r, /Do NOT translate or alter any "quote"/);
  assert.doesNotMatch(buildMapPrompt({ chunk: "x", lang: "en-US", langLabel: "English" }), /in Greek/i);
});

test("map prompt carries part numbering and chunk text", () => {
  const p = buildMapPrompt({ chunk: "CHUNKTEXT", index: 1, total: 4, lang: "en-US", langLabel: "English", detail: "trimmed", diarized: true });
  assert.match(p, /PART 2 OF 4/);
  assert.match(p, /CHUNKTEXT/);
  assert.match(p, /"speakers"/);
});

test("chat prompt: answer length and language", () => {
  const ctx = { summary: { title: "T" }, transcript: "TR", segments: [{ speaker: "A" }] };
  const short = buildChatSystemPrompt({ lang: "el-GR", answerLength: "short", context: ctx });
  assert.match(short, /at most 2-3 sentences/);
  assert.match(short, /Respond in Greek\./);
  assert.match(short, /Speaker labels/);
  assert.match(buildChatSystemPrompt({ lang: "en-US", answerLength: "detailed", context: ctx }), /thorough/);
  const legacy = buildChatSystemPrompt({ lang: "en-US", context: {} });
  assert.match(legacy, /Keep answers concise unless asked for detail\. Respond in the same language/);
  assert.match(legacy, /\(no summary available\)/);
});

test("extensive detail asks for far more than trimmed, and reduce keeps everything", () => {
  const ext = buildSummaryPrompt("t", "English", "Respond.", "extensive", null);
  const trim = buildSummaryPrompt("t", "English", "Respond.", "trimmed", null);
  assert.match(ext, /EXTENSIVE, DETAILED/);
  assert.match(ext, /12-30 entries/);
  assert.ok(ext.includes(String.fromCharCode(92) + "n" + String.fromCharCode(92) + "n inside the JSON string"));
  assert.doesNotMatch(trim, /EXTENSIVE/);
  const red = buildReducePrompt({ partials: {}, lang: "en-US", langLabel: "English", detail: "extensive" });
  assert.match(red, /KEEP every distinct item/);
  assert.match(red, /Do NOT shorten/);
  assert.match(buildReducePrompt({ partials: {}, lang: "en-US", langLabel: "English", detail: "trimmed" }), /up to 5 one-line bullets/);
});
