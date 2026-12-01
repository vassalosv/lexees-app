import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, chunkTranscript, mergeSummaries } from "../src/lib/chunking.js";

test("estimateTokens is Greek-aware", () => {
  assert.equal(estimateTokens("a".repeat(400)), 100);
  assert.equal(estimateTokens("α".repeat(400)), 223);
  assert.equal(estimateTokens(""), 0);
});

test("chunkTranscript respects maxTokens and keeps all sentences", () => {
  const sentences = Array.from({ length: 60 }, (_, i) => `This is sentence number ${i} of the meeting.`);
  const chunks = chunkTranscript(sentences.join(" "), null, { maxTokens: 100 });
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.tokens <= 100, `chunk ${c.index} has ${c.tokens}`);
  const joined = chunks.map((c) => c.text).join(" ");
  for (const s of sentences) assert.ok(joined.includes(s));
});

test("chunkTranscript merges same-speaker runs and tracks times", () => {
  const segments = [
    { start: 0, end: 1, text: "Hello", speaker: "SPEAKER_00" },
    { start: 1, end: 2, text: "there", speaker: "SPEAKER_00" },
    { start: 2, end: 3, text: "Καλημέρα", speaker: "SPEAKER_01" },
  ];
  const [c] = chunkTranscript("", segments, { maxTokens: 500 });
  assert.equal(c.text, "SPEAKER_00: Hello there\nSPEAKER_01: Καλημέρα");
  assert.equal(c.start, 0);
  assert.equal(c.end, 3);
});

test("chunkTranscript overlap repeats trailing context", () => {
  const segs = Array.from({ length: 30 }, (_, i) => ({ start: i, end: i + 1, text: `utterance ${i} with some padding words`, speaker: i % 2 ? "B" : "A" }));
  const chunks = chunkTranscript("", segs, { maxTokens: 60, overlap: 20 });
  assert.ok(chunks.length > 2);
  const lastLine = chunks[0].text.split("\n").pop();
  assert.ok(chunks[1].text.includes(lastLine));
});

test("chunkTranscript hard-splits an oversized sentence", () => {
  const chunks = chunkTranscript("x".repeat(5000), null, { maxTokens: 200 });
  assert.ok(chunks.length >= 2);
  for (const c of chunks) assert.ok(c.tokens <= 200);
});

test("mergeSummaries dedupes (accent/case-insensitive), keeps quotes, joins summaries", () => {
  const merged = mergeSummaries([
    { title: "A", summary: "one", key_points: [{ text: "Έγκριση προϋπολογισμού", quote: "q1" }], issues: [{ text: "Bug", status: "unresolved" }], decisions: ["Ship"], next_steps: [] },
    { title: "B", summary: "two", key_points: [{ text: "εγκριση προυπολογισμου." }, { text: "New" }], issues: [{ text: "bug", status: "resolved", quote: "bq" }], decisions: ["ship"], next_steps: ["Do"] },
  ]);
  assert.equal(merged.title, "A");
  assert.equal(merged.summary, "one\n\ntwo");
  assert.equal(merged.key_points.length, 2);
  assert.equal(merged.key_points[0].quote, "q1");
  assert.equal(merged.issues.length, 1);
  assert.equal(merged.issues[0].status, "resolved");
  assert.equal(merged.issues[0].quote, "bq");
  assert.equal(merged.decisions.length, 1);
  assert.deepEqual(merged.next_steps, ["Do"]);
});

test("mergeSummaries merges speakers", () => {
  const m = mergeSummaries([
    { speakers: [{ speaker: "S0", contribution: "a" }] },
    { speakers: [{ speaker: "S0", contribution: "b" }, { speaker: "S1", contribution: "c" }] },
  ]);
  assert.equal(m.speakers.length, 2);
  assert.equal(m.speakers[0].contribution, "a b");
});
