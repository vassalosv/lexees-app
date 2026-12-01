import { test } from "node:test";
import assert from "node:assert/strict";
import { generateTranscriptSrt, generateTranscriptVtt, generateTranscriptCsv, generateTranscriptTxt, buildSummaryFilename } from "../src/lib/exporters.js";

const segs = [{ start: 0, end: 1.5, text: "Hi, there", speaker: "SPEAKER_00" }];

test("SRT/VTT use comma/dot timestamps", () => {
  assert.equal(generateTranscriptSrt("", segs), "1\n00:00:00,000 --> 00:00:01,500\nSPEAKER_00: Hi, there\n");
  assert.equal(generateTranscriptVtt("", segs), "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\n<v SPEAKER_00>Hi, there\n");
});

test("CSV escapes fields and starts with a UTF-8 BOM", () => {
  const csv = generateTranscriptCsv("", segs);
  assert.ok(csv.startsWith("﻿start,end,speaker,text\n"));
  assert.ok(csv.includes('"Hi, there"'));
});

test("TXT without segments degrades to transcript", () => {
  assert.equal(generateTranscriptTxt(" hello ", null), "hello\n");
});

test("buildSummaryFilename slugifies and passes the server regex", () => {
  const name = buildSummaryFilename("Σύσκεψη: Q3 / plan!!", "2025-03-14T12:00:00Z");
  assert.match(name, /^[A-Za-z0-9_\-]{1,80}\.md$/);
  assert.ok(buildSummaryFilename("", "2025-03-14T12:00:00Z").endsWith("-notes.md"));
});
