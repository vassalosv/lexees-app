import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSummary, dedupeSentences, dedupeItems, dedupeSpeakers, isNearDuplicate } from "../src/lib/summaryClean.js";
import { migrateSummary } from "../src/lib/summary.js";

test("isNearDuplicate: exact, accent/case-insensitive, word overlap, short texts", () => {
  assert.equal(isNearDuplicate("Εξέταση των προβλημάτων με την LCD", "εξεταση των προβληματων με την lcd"), true);
  assert.equal(isNearDuplicate("alpha beta gamma delta epsilon", "alpha beta gamma delta zeta"), false);
  assert.equal(isNearDuplicate("review the LCD jitter issue with the team now", "review the LCD jitter issue with the team"), true);
  assert.equal(isNearDuplicate("ok go", "ok go now"), false); // <4 words: exact only
  assert.equal(isNearDuplicate("", "x"), false);
});

test("dedupeSentences removes repeated sentences across paragraphs and keeps order", () => {
  const t = "We discussed jitter. The LCD flickers. We discussed jitter.\n\nNext topic is WebUSB. The LCD flickers.";
  assert.equal(dedupeSentences(t), "We discussed jitter. The LCD flickers.\n\nNext topic is WebUSB.");
  assert.equal(dedupeSentences("Single sentence."), "Single sentence.");
  assert.equal(dedupeSentences(""), "");
});

test("dedupeItems collapses the same action item listed per speaker (the 0.9.6 bug)", () => {
  const items = ["00", "02", "03", "04"].map((n) => ({ text: "εξέταση των προβλημάτων με την LCD", speaker: `SPEAKER_${n}`, quote: n === "03" ? "προβλημάτων με την" : "" }));
  const out = dedupeItems(items);
  assert.equal(out.length, 1);
  assert.equal(out[0].speaker, "SPEAKER_00");
  assert.equal(out[0].quote, "προβλημάτων με την"); // gap filled from a later duplicate
});

test("dedupeItems keeps distinct items and plain strings", () => {
  const out = dedupeItems(["Fix the jitter in the display driver", "Fix the jitter in the display driver", "Write the WebUSB test plan"]);
  assert.deepEqual(out, ["Fix the jitter in the display driver", "Write the WebUSB test plan"]);
});

test("dedupeSpeakers drops identical contributions and empties", () => {
  const out = dedupeSpeakers([
    { speaker: "SPEAKER_00", contribution: "Συζητήσεις για το jitter και τα προβλήματα με την LCD." },
    { speaker: "SPEAKER_01", contribution: "Συνομιλήσεις για το πρόγραμμα για το Δεκέμβριο." },
    { speaker: "SPEAKER_02", contribution: "Συζητήσεις για το jitter και τα προβλήματα με την LCD." },
    { speaker: "SPEAKER_03", contribution: "" },
  ]);
  assert.deepEqual(out.map((s) => s.speaker), ["SPEAKER_00", "SPEAKER_01"]);
});

test("cleanSummary is idempotent and leaves a clean summary untouched", () => {
  const s = {
    title: "T", summary: "One. Two.",
    key_points: [{ text: "A point about caching strategy", quote: "q" }],
    issues: [], decisions: [], next_steps: [],
    speakers: [{ speaker: "SPEAKER_00", contribution: "Raised caching." }],
  };
  assert.deepEqual(cleanSummary(s), s);
  const dirty = { ...s, summary: "One. Two. One.", next_steps: [{ text: "Do x now please ok" }, { text: "Do x now please ok" }] };
  const once = cleanSummary(dirty);
  assert.equal(once.summary, "One. Two.");
  assert.equal(once.next_steps.length, 1);
  assert.deepEqual(cleanSummary(once), once);
  assert.equal(cleanSummary(null), null);
});

test("migrateSummary cleans old and new format entries", () => {
  const old = { summary: "A. A.", action_items: ["Call the vendor about delivery", "Call the vendor about delivery"] };
  const m = migrateSummary(old);
  assert.equal(m.summary, "A.");
  assert.deepEqual(m.next_steps, ["Call the vendor about delivery"]);
  const fresh = migrateSummary({ summary: "X. X.", issues: [], next_steps: [] });
  assert.equal(fresh.summary, "X.");
});
