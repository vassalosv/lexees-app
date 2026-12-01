process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtTime, fmtDateIso, fmtTimestampHmsMs, fmtSize } from "../src/lib/format.js";

test("fmtTime", () => {
  assert.equal(fmtTime(0), "00:00");
  assert.equal(fmtTime(3725), "62:05");
});

test("fmtTimestampHmsMs", () => {
  assert.equal(fmtTimestampHmsMs(3725.5), "01:02:05.500");
  assert.equal(fmtTimestampHmsMs(1.2, ","), "00:00:01,200");
  assert.equal(fmtTimestampHmsMs(-5), "00:00:00.000");
});

test("fmtDateIso", () => {
  assert.equal(fmtDateIso("2025-03-14T10:30:00Z"), "2025-03-14");
  assert.equal(fmtDateIso("nope"), "");
});

test("fmtSize covers both legacy precisions", () => {
  assert.equal(fmtSize(512), "512 B");
  assert.equal(fmtSize(1536), "1.5 KB");
  assert.equal(fmtSize(1536, 0), "2 KB");
  assert.equal(fmtSize(5 * 1048576), "5.0 MB");
});
