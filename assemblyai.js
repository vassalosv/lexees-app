// assemblyai.js — pure helpers for the AssemblyAI cloud transcription engine.
//
// server.js owns the HTTP calls (the API key never reaches the browser); this
// module only builds request bodies and normalises responses into the shape the
// rest of the app already consumes: { text, segments: [{start, end, text, speaker?}], language }.
// Kept free of I/O so it can be unit-tested.

// Greek is only served by Universal-2; the newer model handles the languages
// it supports and anything else falls through to Universal-2 (see
// https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model).
export const AAI_SPEECH_MODELS = ['assemblyai-stt-3-7', 'universal-2'];

// Number of progressively simpler request variants buildTranscriptRequest can
// produce (0 = everything requested). server.js walks them when AssemblyAI
// rejects an option for the chosen language.
export const AAI_MAX_DEGRADE_LEVEL = 2;

// App language code -> AssemblyAI language settings.
//   el-GR / en-US : pinned language.
//   el-en         : detect between Greek and English, with code-switching.
// `level` 1 drops code-switching; `level` 2 pins Greek instead of detecting.
export function buildTranscriptRequest({ audioUrl, language, diarize = false, speakersExpected = null, level = 0 } = {}) {
  const body = {
    audio_url: audioUrl,
    speech_models: AAI_SPEECH_MODELS,
    punctuate: true,
    format_text: true,
  };
  if (language === 'en-US') {
    body.language_code = 'en';
  } else if (language === 'el-GR' || (language === 'el-en' && level >= 2)) {
    body.language_code = 'el';
  } else {
    body.language_detection = true;
    body.language_detection_options = {
      expected_languages: ['el', 'en'],
      fallback_language: 'el',
      ...(level === 0 ? { code_switching: true } : {}),
    };
  }
  if (diarize) {
    body.speaker_labels = true;
    const n = Number(speakersExpected);
    if (Number.isInteger(n) && n >= 1 && n <= 20) body.speakers_expected = n;
  }
  return body;
}

// AssemblyAI labels speakers "A", "B", ... ; the app uses pyannote's
// SPEAKER_00 convention (UI colours and prompts key off it).
export function aaiSpeakerLabel(raw) {
  const s = String(raw ?? '').trim();
  if (/^[A-Za-z]$/.test(s)) return `SPEAKER_${String(s.toUpperCase().charCodeAt(0) - 65).padStart(2, '0')}`;
  if (/^\d+$/.test(s)) return `SPEAKER_${String(Math.max(0, parseInt(s, 10) - 1)).padStart(2, '0')}`;
  return s || 'SPEAKER_00';
}

// Group word timings into readable segments when AssemblyAI returns no
// utterances (diarization off): break on a pause or after a sentence end.
export function groupWords(words, { gapMs = 1000, maxWords = 45 } = {}) {
  const out = [];
  let cur = null;
  const flush = () => { if (cur && cur.text.trim()) out.push({ start: cur.start / 1000, end: cur.end / 1000, text: cur.text.trim() }); cur = null; };
  for (const w of words || []) {
    const text = String(w?.text ?? '');
    if (!text) continue;
    if (cur && (w.start - cur.end > gapMs || cur.n >= maxWords)) flush();
    if (!cur) cur = { start: w.start, end: w.end, text: '', n: 0 };
    cur.text += (cur.text ? ' ' : '') + text;
    cur.end = w.end;
    cur.n++;
    if (/[.!?;·]$/.test(text) && cur.n >= 12) flush();
  }
  flush();
  return out;
}

// Completed AssemblyAI transcript object -> app transcription result.
export function normalizeTranscript(t) {
  const text = String(t?.text ?? '').trim();
  let segments = null;
  let diarized = false;
  if (Array.isArray(t?.utterances) && t.utterances.length > 0) {
    segments = t.utterances
      .map((u) => ({
        start: (Number(u.start) || 0) / 1000,
        end: (Number(u.end) || 0) / 1000,
        text: String(u.text ?? '').trim(),
        speaker: aaiSpeakerLabel(u.speaker),
      }))
      .filter((s) => s.text);
    diarized = segments.length > 0;
  } else if (Array.isArray(t?.words) && t.words.length > 0) {
    segments = groupWords(t.words);
  }
  if (segments && segments.length === 0) segments = null;
  return {
    text,
    segments,
    language: t?.language_code || null,
    duration: typeof t?.audio_duration === 'number' ? t.audio_duration : null,
    model: t?.speech_model_used || null,
    diarized,
  };
}

// Does an AssemblyAI error message say the speaker-labels feature was refused
// (e.g. not available for the chosen language)?
export const isSpeakerLabelsError = (msg) => /speaker[_ ]labels|diariz/i.test(String(msg || ''));
