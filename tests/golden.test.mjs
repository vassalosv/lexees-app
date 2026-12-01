// Golden test: output of src/lib must equal the output of the ORIGINAL App.jsx
// functions (captured in fixtures/golden.json by fixtures/generate-golden.mjs).
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runCases, FIXED_ISO } from "./fixtures/cases.mjs";
import * as cost from "../src/lib/cost.js";
import * as format from "../src/lib/format.js";
import * as summary from "../src/lib/summary.js";
import * as exporters from "../src/lib/exporters.js";
import * as prompts from "../src/lib/prompts.js";

const golden = JSON.parse(readFileSync(new URL("./fixtures/golden.json", import.meta.url), "utf8"));

const RealDate = Date;
class FrozenDate extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FIXED_ISO])); }
}

test("lib output matches pre-refactor App.jsx golden output", () => {
  globalThis.Date = FrozenDate;
  let actual;
  try {
    actual = JSON.parse(JSON.stringify(runCases({ ...cost, ...format, ...summary, ...exporters, ...prompts })));
  } finally {
    globalThis.Date = RealDate;
  }
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(golden).sort());
  for (const k of Object.keys(golden)) assert.deepEqual(actual[k], golden[k], `case ${k}`);
});

test("golden covers all export formats", () => {
  for (const p of ["markdown:", "docx:", "txt:", "srt:", "vtt:", "csv:"]) {
    assert.ok(Object.keys(golden).some((k) => k.startsWith(p)), p);
  }
});
