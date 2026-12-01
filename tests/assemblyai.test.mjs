import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTranscriptRequest, normalizeTranscript, aaiSpeakerLabel, groupWords, isSpeakerLabelsError, AAI_SPEECH_MODELS } from "../assemblyai.js";
import { validateSettingsPatch } from "../settings.js";
import { calcMeetingCost } from "../src/lib/cost.js";

test("request: pinned languages", () => {
  const el = buildTranscriptRequest({ audioUrl: "u", language: "el-GR" });
  assert.equal(el.language_code, "el");
  assert.equal(el.language_detection, undefined);
  assert.deepEqual(el.speech_models, AAI_SPEECH_MODELS);
  assert.equal(buildTranscriptRequest({ audioUrl: "u", language: "en-US" }).language_code, "en");
});

test("request: mixed Greek/English detects between el+en and degrades", () => {
  const full = buildTranscriptRequest({ audioUrl: "u", language: "el-en" });
  assert.equal(full.language_detection, true);
  assert.deepEqual(full.language_detection_options.expected_languages, ["el", "en"]);
  assert.equal(full.language_detection_options.code_switching, true);
  const l1 = buildTranscriptRequest({ audioUrl: "u", language: "el-en", level: 1 });
  assert.equal(l1.language_detection_options.code_switching, undefined);
  const l2 = buildTranscriptRequest({ audioUrl: "u", language: "el-en", level: 2 });
  assert.equal(l2.language_code, "el");
  assert.equal(l2.language_detection, undefined);
});

test("request: diarization flags", () => {
  const b = buildTranscriptRequest({ audioUrl: "u", language: "en-US", diarize: true, speakersExpected: 3 });
  assert.equal(b.speaker_labels, true);
  assert.equal(b.speakers_expected, 3);
  assert.equal(buildTranscriptRequest({ audioUrl: "u", language: "en-US", diarize: true, speakersExpected: 99 }).speakers_expected, undefined);
  assert.equal(buildTranscriptRequest({ audioUrl: "u", language: "en-US" }).speaker_labels, undefined);
});

test("speaker labels map to SPEAKER_NN", () => {
  assert.equal(aaiSpeakerLabel("A"), "SPEAKER_00");
  assert.equal(aaiSpeakerLabel("c"), "SPEAKER_02");
  assert.equal(aaiSpeakerLabel("1"), "SPEAKER_00");
  assert.equal(aaiSpeakerLabel(""), "SPEAKER_00");
});

test("normalizeTranscript uses utterances (ms -> s) when diarized", () => {
  const r = normalizeTranscript({
    text: "Hi there. Yes.", language_code: "en", audio_duration: 12, speech_model_used: "universal-2",
    utterances: [
      { speaker: "A", start: 0, end: 1500, text: " Hi there. " },
      { speaker: "B", start: 1600, end: 2500, text: "Yes." },
      { speaker: "B", start: 2600, end: 2700, text: "  " },
    ],
  });
  assert.equal(r.diarized, true);
  assert.deepEqual(r.segments, [
    { start: 0, end: 1.5, text: "Hi there.", speaker: "SPEAKER_00" },
    { start: 1.6, end: 2.5, text: "Yes.", speaker: "SPEAKER_01" },
  ]);
  assert.equal(r.language, "en");
  assert.equal(r.duration, 12);
});

test("normalizeTranscript groups words on pauses when there are no utterances", () => {
  const w = (text, start, end) => ({ text, start, end });
  const r = normalizeTranscript({ text: "a b c d", words: [w("a", 0, 100), w("b", 150, 300), w("c", 5000, 5200), w("d", 5250, 5400)] });
  assert.equal(r.diarized, false);
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[0].text, "a b");
  assert.equal(r.segments[1].start, 5);
  assert.equal(normalizeTranscript({ text: "" }).segments, null);
  assert.deepEqual(groupWords([]), []);
});

test("isSpeakerLabelsError recognises the refusal message", () => {
  assert.equal(isSpeakerLabelsError("The following models are not available in this language: speaker_labels"), true);
  assert.equal(isSpeakerLabelsError("audio_url is invalid"), false);
});

test("settings accept the assemblyai engine and reject unknown ones", () => {
  assert.equal(validateSettingsPatch({ transcription_engine: "assemblyai" }).error, null);
  assert.match(validateSettingsPatch({ transcription_engine: "nope" }).error, /Invalid transcription_engine/);
  assert.equal(validateSettingsPatch({ detail: "extensive" }).error, null);
  assert.match(validateSettingsPatch({ detail: "huge" }).error, /Invalid detail/);
});

test("assemblyai cost is per minute, with a diarization surcharge", () => {
  const plain = calcMeetingCost({ engine: "none", audioSec: 3600, whisperEngine: "assemblyai" });
  assert.ok(Math.abs(plain.whisperCost - 0.15) < 1e-9);
  const diar = calcMeetingCost({ engine: "none", audioSec: 3600, whisperEngine: "assemblyai", diarize: true });
  assert.ok(Math.abs(diar.whisperCost - 0.17) < 1e-9);
});
