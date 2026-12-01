import { test } from "node:test";
import assert from "node:assert/strict";
import { UtteranceSegmenter, downsampleTo16k, encodeWav16, LIVE_RATE } from "../src/lib/liveAudio.js";
import { SpeakerTracker, cosine } from "../src/lib/liveSpeakers.js";
import { applyLiveSpeakers, augmentWithScreenshots, screenshotLabel } from "../src/lib/liveMerge.js";
import { summarizeTranscript } from "../src/lib/summarize.js";
import { buildSummaryPrompt } from "../src/lib/prompts.js";

const tone = (sec, amp = 0.2, f = 220) => Float32Array.from({ length: Math.round(sec * LIVE_RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / LIVE_RATE));
const silence = (sec) => new Float32Array(Math.round(sec * LIVE_RATE));

test("downsampleTo16k halves a 32 kHz signal and keeps 16 kHz as is", () => {
  const x = Float32Array.from({ length: 3200 }, (_, i) => i % 2);
  assert.equal(downsampleTo16k(x, 32000).length, 1600);
  assert.equal(downsampleTo16k(x, 16000).length, 3200);
  assert.equal(downsampleTo16k(new Float32Array(0), 48000).length, 0);
  assert.equal(downsampleTo16k(new Float32Array(4800), 48000).length, 1600);
});

test("encodeWav16 writes a valid 16 kHz mono PCM header", () => {
  const w = encodeWav16(Float32Array.from([0, 1, -1, 0.5]));
  const v = new DataView(w.buffer);
  assert.equal(String.fromCharCode(...w.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...w.slice(8, 12)), "WAVE");
  assert.equal(v.getUint16(22, true), 1);          // mono
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getUint32(40, true), 8);          // 4 samples * 2 bytes
  assert.equal(w.length, 44 + 8);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32768);
});

test("segmenter: two utterances separated by a pause yield two finals with correct times", () => {
  const seg = new UtteranceSegmenter();
  const events = [];
  const feed = (a) => { for (let i = 0; i < a.length; i += 1600) events.push(...seg.push(a.subarray(i, i + 1600))); };
  feed(silence(1)); feed(tone(2)); feed(silence(1.2)); feed(tone(1.5)); feed(silence(1.2));
  const finals = events.filter((e) => e.type === "final");
  assert.equal(finals.length, 2);
  assert.ok(Math.abs(finals[0].startSec - 1) < 0.35, `start ${finals[0].startSec}`);
  assert.ok(finals[0].endSec - finals[0].startSec > 1.9 && finals[0].endSec - finals[0].startSec < 2.8);
  assert.ok(finals[1].startSec > 3.7 && finals[1].startSec < 4.2);
  assert.deepEqual(finals.map((f) => f.id), [1, 2]);
});

test("segmenter: emits partials while speaking, drops blips, cuts very long speech", () => {
  const seg = new UtteranceSegmenter({ partialEveryMs: 1000, maxUtteranceSec: 5 });
  const ev = [];
  for (let i = 0; i < 8; i++) ev.push(...seg.push(tone(1)));
  ev.push(...seg.push(silence(1)));
  assert.ok(ev.some((e) => e.type === "partial"));
  assert.ok(ev.filter((e) => e.type === "final").length >= 2); // cut at 5 s
  const blip = new UtteranceSegmenter();
  const out = [...blip.push(silence(1)), ...blip.push(tone(0.1)), ...blip.push(silence(1))];
  assert.equal(out.filter((e) => e.type === "final").length, 0);
  const tail = new UtteranceSegmenter();
  tail.push(tone(1));
  assert.equal(tail.flush().filter((e) => e.type === "final").length, 1);
});

const vec = (...xs) => xs;
const A = vec(1, 0, 0, 0), A2 = vec(0.95, 0.1, 0, 0), B = vec(0, 1, 0, 0), C = vec(0, 0, 1, 0);

test("SpeakerTracker clusters by voice and opens new speakers", () => {
  const t = new SpeakerTracker();
  const a1 = t.identify(A);
  const b1 = t.identify(B);
  const a2 = t.identify(A2);
  assert.equal(a1.source, "new");
  assert.notEqual(a1.speakerId, b1.speakerId);
  assert.equal(a2.speakerId, a1.speakerId);
  assert.equal(t.label(a1.speakerId), "Speaker 1");
  assert.equal(t.label(b1.speakerId), "Speaker 2");
  assert.equal(t.identify(null).source, "none");
  assert.ok(cosine(A, A2) > 0.9);
});

test("naming a speaker learns the voice: profile saved, recognised in a new meeting", () => {
  const t = new SpeakerTracker();
  const a = t.identify(A).speakerId;
  const { speakerId } = t.assign(a, "Maria");
  assert.equal(t.label(speakerId), "Maria");
  const profiles = t.profiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].name, "Maria");

  const next = new SpeakerTracker({ profiles });          // a later meeting
  const hit = next.identify(A2);
  assert.equal(hit.source, "profile");
  assert.equal(next.label(hit.speakerId), "Maria");
  assert.equal(next.identify(C).source, "new");           // unknown voice stays anonymous
});

test("assigning an existing name merges the two speakers", () => {
  const t = new SpeakerTracker();
  const a = t.identify(A).speakerId;
  const b = t.identify(B).speakerId;
  t.assign(a, "Nikos");
  const r = t.assign(b, "nikos");
  assert.equal(r.mergedFrom, b);
  assert.equal(r.speakerId, a);
  assert.equal(t.speakers.length, 1);
  assert.equal(t.profiles().length, 1);
  t.forgetProfile(t.profiles()[0].id);
  assert.equal(t.profiles().length, 0);
});

test("applyLiveSpeakers: names undiarized segments by overlap", () => {
  const segs = [{ start: 0, end: 4, text: "a" }, { start: 5, end: 9, text: "b" }, { start: 30, end: 31, text: "c" }];
  const live = [{ startSec: 0, endSec: 4.2, speaker: "Maria" }, { startSec: 5, endSec: 9, speaker: "Speaker 2" }];
  const { segments } = applyLiveSpeakers(segs, live);
  assert.deepEqual(segments.map((s) => s.speaker), ["Maria", "Speaker 2", "Unassigned"]);
  const none = applyLiveSpeakers(segs, [{ startSec: 100, endSec: 105, speaker: "X" }]);
  assert.equal(none.segments, segs);   // no overlap at all: untouched
});

test("applyLiveSpeakers: renames diarization labels only to named live speakers", () => {
  const segs = [
    { start: 0, end: 5, text: "a", speaker: "SPEAKER_00" },
    { start: 5, end: 10, text: "b", speaker: "SPEAKER_01" },
    { start: 10, end: 15, text: "c", speaker: "SPEAKER_00" },
  ];
  const live = [
    { startSec: 0, endSec: 5, speaker: "Maria" },
    { startSec: 5, endSec: 10, speaker: "Speaker 2" },
    { startSec: 10, endSec: 15, speaker: "Maria" },
  ];
  const { segments, renamed } = applyLiveSpeakers(segs, live);
  assert.deepEqual(renamed, { SPEAKER_00: "Maria" });
  assert.deepEqual(segments.map((s) => s.speaker), ["Maria", "SPEAKER_01", "Maria"]);
  assert.deepEqual(applyLiveSpeakers(null, live).renamed, {});
});

test("augmentWithScreenshots: inline pseudo-segments with timed text, appended block otherwise", () => {
  const shots = [{ t: 65, caption: "Roadmap slide" }];
  const segs = [{ start: 0, end: 5, text: "intro", speaker: "A" }, { start: 70, end: 75, text: "later", speaker: "B" }];
  const r = augmentWithScreenshots({ transcript: "intro later", segments: segs, screenshots: shots });
  assert.equal(r.segments.length, 3);
  assert.equal(r.segments[1].screenshot, true);
  assert.equal(r.segments[1].text, "[Screenshot 1 at 01:05] Roadmap slide");
  const plain = augmentWithScreenshots({ transcript: "hello", segments: null, screenshots: shots });
  assert.match(plain.transcript, /SCREENSHOTS TAKEN DURING THE MEETING:\n\[Screenshot 1 at 01:05\] Roadmap slide/);
  assert.deepEqual(augmentWithScreenshots({ transcript: "x", segments: segs, screenshots: [] }), { transcript: "x", segments: segs });
  assert.equal(screenshotLabel(1, { t: 3, caption: "a", ai_caption: "b" }), "[Screenshot 2 at 00:03] a b");
});

test("prompt keeps screenshot lines unlabelled and adds the screenshot note", () => {
  const segs = [
    { start: 0, end: 5, text: "hello", speaker: "Maria" },
    { start: 6, end: 6, text: "[Screenshot 1 at 00:06] Budget table", screenshot: true },
    { start: 7, end: 9, text: "as you see", speaker: "Maria" },
  ];
  const p = buildSummaryPrompt("", "English", "Respond in English.", "extensive", segs);
  assert.match(p, /\nMaria: hello\n\[Screenshot 1 at 00:06\] Budget table\nMaria: as you see/);
  assert.match(p, /SCREENSHOTS: lines such as/);
  assert.doesNotMatch(buildSummaryPrompt("plain text", "English", "x", "extensive", null), /SCREENSHOTS: lines/);
});

test("summarizeTranscript feeds screenshots to the model", async () => {
  let seen = "";
  await summarizeTranscript({
    transcript: "we looked at the numbers", segments: null, lang: "en-US", engine: "claude", nCtx: 100000,
    screenshots: [{ t: 10, caption: "Q3 revenue chart" }],
    callAi: async ({ prompt }) => { seen = prompt; return { text: JSON.stringify({ title: "T", summary: "S", key_points: [], issues: [], decisions: [], next_steps: [] }) }; },
  });
  assert.match(seen, /\[Screenshot 1 at 00:10\] Q3 revenue chart/);
});

import { generateMarkdown, generateDocxHtml } from "../src/lib/exporters.js";

test("markdown and Word exports list the screenshots with times and captions", () => {
  const shots = [{ id: "s1_a", ext: "jpg", t: 65, caption: "Roadmap", ai_caption: "Slide titled Q3 Roadmap" }];
  const summary = { title: "T", summary: "S", key_points: [], issues: [], decisions: [], next_steps: [] };
  const md = generateMarkdown(summary, "text", 120, null, shots);
  assert.match(md, /## Screenshots/);
  assert.match(md, /\*\*\[01:05\] Screenshot 1\*\* — Roadmap Slide titled Q3 Roadmap/);
  assert.match(md, /!\[Screenshot 1\]\(\.\.\/screenshots\/s1_a\.jpg\)/);
  assert.doesNotMatch(generateMarkdown(summary, "text", 120, null), /## Screenshots/);
  const doc = generateDocxHtml(summary, "text", 120, null, shots);
  assert.match(doc, /<h2>Screenshots<\/h2>/);
  assert.match(doc, /\[01:05\] Screenshot 1/);
});
