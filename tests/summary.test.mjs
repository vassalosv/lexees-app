import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateSummary, getItemText, getItemQuote, getItemStatus, buildHighlightedSegments, normalizeSpeakerLabel, colorForSpeaker } from "../src/lib/summary.js";
import { SPEAKER_COLORS } from "../src/lib/constants.js";

test("migrateSummary maps legacy sections and leaves new format alone", () => {
  const m = migrateSummary({ title: "t", action_items: ["a"], follow_ups: ["b"] });
  assert.deepEqual(m.next_steps, ["a", "b"]);
  assert.deepEqual(m.issues, []);
  const n = { issues: [], next_steps: ["x"] };
  assert.equal(migrateSummary(n), n);
  assert.equal(migrateSummary(null), null);
});

test("item accessors handle strings and objects", () => {
  assert.equal(getItemText("s"), "s");
  assert.equal(getItemText({ text: "t" }), "t");
  assert.equal(getItemQuote({ quote: "q" }), "q");
  assert.equal(getItemQuote("s"), null);
  assert.equal(getItemStatus({ status: "resolved" }), "resolved");
});

test("buildHighlightedSegments splits on quotes case-insensitively", () => {
  const segs = buildHighlightedSegments("We Ship in May ok", [{ id: "a", quote: "ship in may", color: "#1" }]);
  assert.deepEqual(segs.map((s) => s.text), ["We ", "Ship in May", " ok"]);
  assert.equal(segs[1].id, "a");
});

test("normalizeSpeakerLabel", () => {
  assert.equal(normalizeSpeakerLabel("speaker_3"), "SPEAKER_03");
  assert.equal(normalizeSpeakerLabel("Ray"), "Ray");
  assert.equal(normalizeSpeakerLabel(""), "SPEAKER_00");
});

test("colorForSpeaker wraps palette", () => {
  assert.equal(colorForSpeaker("SPEAKER_08", 0), SPEAKER_COLORS[8 % SPEAKER_COLORS.length]);
  assert.equal(colorForSpeaker("Ray", 2), SPEAKER_COLORS[2]);
});
