import { test } from "node:test";
import assert from "node:assert/strict";
import { transliterateGreek, uniqueMediaBase, audioOnlyId } from "../src/lib/filenames.js";
import { buildSummaryFilename } from "../src/lib/exporters.js";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SUMMARY_RE = /^[A-Za-z0-9_\-]{1,80}\.md$/;

test("transliterateGreek maps Greek (with tonos) to Latin and leaves ASCII alone", () => {
  assert.equal(transliterateGreek("Σύσκεψη ομάδας"), "syskepsi omadas");
  assert.equal(transliterateGreek("Ψυχή, Θέμα, Χώρος"), "psychi, thema, choros");
  assert.equal(transliterateGreek("Q3 plan"), "q3 plan");
  assert.equal(transliterateGreek(null), "");
});

test("Greek titles give meaningful summary filenames via the caller-side step", () => {
  const name = buildSummaryFilename(transliterateGreek("Σύσκεψη: Q3 / πλάνο"), "2025-03-14T12:00:00Z");
  assert.equal(name, "2025-03-14-syskepsi-q3-plano.md");
});

test("uniqueMediaBase appends a sanitised 6-char suffix", () => {
  assert.equal(uniqueMediaBase("2025-03-14-notes.md", "r1741953600000_ab12cd"), "2025-03-14-notes-ab12cd");
  assert.equal(uniqueMediaBase("2025-03-14-notes.md", "1741953600123"), "2025-03-14-notes-600123");
  assert.equal(uniqueMediaBase("2025-03-14-notes.md", ""), "2025-03-14-notes");
});

test("two same-day meetings with untransliterable titles get distinct ids", () => {
  const f = buildSummaryFilename("会议", "2025-03-14T12:00:00Z");
  const a = uniqueMediaBase(f, "r1_aaaaaa");
  const b = uniqueMediaBase(f, "r2_bbbbbb");
  assert.notEqual(a, b);
});

test("uniqueMediaBase stays within the server id regex for long titles", () => {
  const f = buildSummaryFilename("x".repeat(200), "2025-03-14T12:00:00Z");
  const id = uniqueMediaBase(f, "r1_abcdef");
  assert.match(id, ID_RE);
  assert.ok(id.endsWith("-abcdef"));
  assert.ok(!id.includes("--"));
  assert.match(`${id}.md`, SUMMARY_RE);
});

test("audioOnlyId keeps the legacy audio-<date>-<rand> shape", () => {
  assert.equal(audioOnlyId("2025-03-14", "r1741953600000_ab12cd"), "audio-2025-03-14-ab12cd");
});
