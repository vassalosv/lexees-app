// Rule blocks for the two summary detail levels. "Extensive" is deliberately
// demanding: models (especially small local ones) otherwise collapse a long
// meeting into a handful of one-liners.
const EXTENSIVE_RULES = `
Produce an EXTENSIVE, DETAILED set of meeting notes. The reader did not attend and must be able to act on these notes without reading the transcript. Be thorough: never compress or generalise when the transcript gives specifics. Capture names, numbers, dates, amounts, systems, versions, reasons, trade-offs, objections and caveats.
- "summary":    a multi-paragraph narrative of 3-6 paragraphs (separate paragraphs with a blank line, written as \\n\\n inside the JSON string; roughly 200-500 words in total): the purpose and context of the meeting, every main topic in the order it was discussed, the positions people took, the outcomes, and what remains open.
- "key_points": cover EVERY substantive topic, in the order discussed: typically 12-30 entries for a meeting of 30+ minutes (fewer only if the transcript is genuinely short). Each entry is 2-4 full sentences: what was said, by whom when known, the reasoning, and the concrete details.
- "issues":     every problem, risk, blocker, open question or disagreement raised. 2-3 sentences each: what it is, why it matters, and its current state. Mark each resolved or unresolved.
- "decisions":  every decision or agreement, however small. 1-3 sentences each: what was decided, the rationale, who decided or owns it, and any conditions.
- "next_steps": every action item, commitment or follow-up. Each states the task, the owner, the deadline, any dependency and the context. When the owner or the deadline was not stated, say so explicitly (in the output language) instead of guessing.
Do not invent anything that is not in the transcript, and do not pad: every sentence must carry information from the transcript.
`.trim();

const TRIMMED_RULES = `
Produce a TRIMMED summary — terse and skimmable:
- "summary":    2-3 sentence executive summary, no fluff.
- "key_points": 3-5 entries; each a one-line bullet (max ~15 words).
- "issues":     only the most important 2-5 issues, one short clause each, each tagged resolved or unresolved.
- "decisions":  3-5 entries; each one concise sentence.
- "next_steps": 3-5 entries; imperative-mood one-liners.
`.trim();

// Appended to every summary prompt. Small models otherwise loop: the same
// sentence over and over, one action item per speaker, one identical
// contribution for everybody.
const NO_REPEAT = `
NO REPETITION: every sentence and every list entry must say something new. Never repeat a sentence, never list the same point, decision or action item twice (not even for different speakers), and never give two speakers the same contribution: each "speakers" entry must describe only what THAT speaker said, in different words from the others. A speaker who said very little gets one short, specific phrase. Do not copy the schema's placeholder text.
`.trim();

const SHOT_RE = /\[Screenshot \d+/;
// Added when the transcript carries screenshot markers.
const SHOT_NOTE = `
SCREENSHOTS: lines such as "[Screenshot 2 at 12:34] caption" mark images (slides, whiteboards, shared screens) the user captured at that moment; the caption, when present, describes what the image shows. Treat the caption as part of what was discussed, mention the relevant screenshots in the summary and key points by number (e.g. "see Screenshot 2"), and use their content for decisions and next steps when the discussion refers to it. Never invent what an image shows beyond its caption.
`.trim();

// --- AI summary prompt ---
// Returns the prompt string that goes to /api/ai. Caller picks the engine; the
// server forwards either to Claude or to OpenAI Chat Completions with
// response_format: json_object. We still request JSON explicitly in the prompt
// so Claude (which has no JSON mode) returns a parseable payload.
export function buildSummaryPrompt(transcript, langLabel, langInstruction, detail, segments) {
  // Detect whether we actually have speaker labels to work with. pyannote returns
  // segments with `.speaker = "SPEAKER_00"` etc.; OpenAI Whisper returns no segments.
  const hasSpeakers = Array.isArray(segments) && segments.some((s) => s.speaker && !s.screenshot);
  const speakerList = hasSpeakers
    ? Array.from(new Set(segments.map((s) => s.speaker).filter(Boolean)))
    : [];
  // Screenshots the user captured during the meeting appear in the text as
  // "[Screenshot N at mm:ss] caption" lines (see liveMerge.augmentWithScreenshots).
  const hasShots = (Array.isArray(segments) && segments.some((s) => s.screenshot)) || SHOT_RE.test(transcript || "");
  // Collapse consecutive same-speaker segments into one block for a cleaner prompt.
  const speakerTranscript = hasSpeakers
    ? (() => {
        const lines = [];
        let cur = null;
        for (const s of segments) {
          const t = (s.text || "").trim();
          if (!t) continue;
          if (s.screenshot) { cur = null; lines.push({ spk: null, text: t }); continue; }
          const spk = s.speaker || "SPEAKER_??";
          if (!cur || cur.spk !== spk) {
            cur = { spk, text: t };
            lines.push(cur);
          } else {
            cur.text += " " + t;
          }
        }
        return lines.map((l) => (l.spk ? `${l.spk}: ${l.text}` : l.text)).join("\n");
      })()
    : transcript;

  const rules = detail === "extensive" ? EXTENSIVE_RULES : TRIMMED_RULES;

  // When speakers are present, (a) tell the AI who spoke, (b) require a per-speaker
  // contribution roll-up, (c) allow a "speaker" attribution on decisions / next_steps.
  const diarBlock = hasSpeakers ? `

THIS TRANSCRIPT IS SPEAKER-DIARIZED. ${speakerList.length} distinct speakers were detected: ${speakerList.join(", ")}.
Each line is prefixed with the speaker label (e.g. "SPEAKER_00: ..."). Treat the labels as anonymous-but-consistent identifiers for each participant.

Additional requirements when speakers are present:
- "speakers":   one entry per distinct speaker summarising what THEY contributed (positions taken, points raised, decisions they drove). Keep the speaker label exactly as given.
- On each "decisions" entry and each "next_steps" entry, include a "speaker" field naming the speaker label who made the decision / owns the action, or "" if it cannot be attributed to a single speaker.
- Do NOT invent real names — use the SPEAKER_NN labels as given.
` : "";

  const schema = hasSpeakers ? `{
  "title":      "Short descriptive title",
  "summary":    "executive summary as described above",
  "speakers":   [{"speaker": "SPEAKER_00", "contribution": "1-2 sentence summary of what this speaker contributed"}],
  "key_points": [{"text": "point 1", "quote": "verbatim 4-8 word phrase from transcript"}],
  "issues":     [{"text": "issue description", "status": "resolved" | "unresolved", "quote": "verbatim 4-8 word phrase from transcript"}],
  "decisions":  [{"text": "decision 1", "speaker": "SPEAKER_00 or empty", "quote": "verbatim 4-8 word phrase from transcript"}],
  "next_steps": [{"text": "next step 1", "speaker": "SPEAKER_00 or empty", "quote": "verbatim 4-8 word phrase from transcript"}]
}` : `{
  "title":      "Short descriptive title",
  "summary":    "executive summary as described above",
  "key_points": [{"text": "point 1", "quote": "verbatim 4-8 word phrase from transcript"}],
  "issues":     [{"text": "issue description", "status": "resolved" | "unresolved", "quote": "verbatim 4-8 word phrase from transcript"}],
  "decisions":  [{"text": "decision 1", "quote": "verbatim 4-8 word phrase from transcript"}],
  "next_steps": [{"text": "next step 1", "quote": "verbatim 4-8 word phrase from transcript"}]
}`;

  return `You are a meeting notes assistant. Analyse the following transcript and produce a structured summary. ${langInstruction}

${rules}${diarBlock}${hasShots ? `\n\n${SHOT_NOTE}` : ""}

${NO_REPEAT}

Return ONLY valid JSON (no markdown fences, no preamble, no commentary) matching this exact schema:
${schema}

RULES for "quote" fields: copy a verbatim short phrase (4-8 words) that appears word-for-word in the transcript. If you cannot find a supporting phrase, set "quote" to "". Use [] for empty sections. Always return valid JSON only.

TRANSCRIPT (language: ${langLabel}${hasSpeakers ? ", speaker-diarized" : ""}):
${speakerTranscript}`;
}

const isGreek = (lang) => typeof lang === "string" && lang.toLowerCase().startsWith("el");

// Language directive shared by every summary-style prompt. `lang` is a LANGS
// code ("el-GR", "el-en", "en-US"); Greek variants force Greek output.
export function langInstructionFor(lang, langLabel) {
  return isGreek(lang)
    ? `The transcript may contain Greek and/or English words. Respond entirely in Greek (titles, summaries, points — everything in Greek). The meeting language setting was: ${langLabel}.`
    : "Respond in the same language as the transcript.";
}

// System prompt for the meeting chat. `context` = {summary, transcript, segments};
// `transcript` may be a retrieved excerpt (see retrieval.buildChatContext).
// `answerLength`: "short" | "detailed" | undefined (legacy wording).
export function buildChatSystemPrompt({ lang, answerLength, context = {} } = {}) {
  const { summary, transcript, segments } = context;
  const summaryStr = summary ? JSON.stringify(summary, null, 2) : "(no summary available)";
  const transcriptStr = transcript || "(no transcript available)";
  const speakerNote = Array.isArray(segments) && segments.some((s) => s.speaker)
    ? "Speaker labels in the transcript map to the people present in the recording."
    : "";
  const langNote = isGreek(lang) ? "Respond in Greek." : "Respond in the same language as the user's question.";
  const length = answerLength === "short"
    ? "Answer in at most 2-3 sentences; give only the direct answer."
    : answerLength === "detailed"
      ? "Give a thorough, well-structured answer with the relevant details from the meeting."
      : "Keep answers concise unless asked for detail.";
  return [
    `You are an assistant helping the user understand a recorded meeting.`,
    `Answer questions based on the SUMMARY and TRANSCRIPT below.`,
    `If a question can't be answered from the meeting content, say so plainly — do not invent details.`,
    `${length} ${langNote}`,
    speakerNote,
    ``,
    `# SUMMARY (JSON)`,
    summaryStr,
    ``,
    `# TRANSCRIPT`,
    transcriptStr,
  ].filter(Boolean).join("\n");
}

// MAP step: rules for one chunk (a part of the meeting).
function sectionRules(detail) {
  return detail === "extensive"
    ? `- "summary": 2-4 sentences covering this part in detail. "key_points": cover EVERY substantive topic in this part (typically 6-15), each 2-4 sentences with the specifics (names, numbers, reasons). "issues", "decisions", "next_steps": include EVERY one, each with its context, rationale, owner and deadline where mentioned (say so when not stated). Do not compress; do not invent.`
    : `- "summary": 2-3 sentences. "key_points": up to 5 one-line bullets. "issues": up to 4. "decisions": up to 4. "next_steps": up to 4 imperative one-liners.`;
}

// REDUCE step: rules for merging the partials into the final summary. In
// extensive mode nothing is trimmed: the final summary must stay as detailed as
// the partials it is built from.
function reduceRules(detail) {
  return detail === "extensive"
    ? `- "summary": a 3-6 paragraph narrative of the WHOLE meeting (separate paragraphs with \\n\\n inside the JSON string), covering context, every main topic in order, positions, outcomes and open matters.
- "key_points", "issues", "decisions", "next_steps": KEEP every distinct item (up to 40 key points), at the full level of detail they have in the partials. Do NOT shorten, summarise or drop items; only merge true duplicates.`
    : sectionRules(detail);
}

function schemaFor(diarized) {
  return diarized ? `{
  "title":      "Short descriptive title",
  "summary":    "overview of this part",
  "speakers":   [{"speaker": "SPEAKER_00", "contribution": "what this speaker contributed"}],
  "key_points": [{"text": "point", "quote": "verbatim 4-8 word phrase from the text"}],
  "issues":     [{"text": "issue", "status": "resolved" | "unresolved", "quote": "verbatim phrase"}],
  "decisions":  [{"text": "decision", "speaker": "SPEAKER_00 or empty", "quote": "verbatim phrase"}],
  "next_steps": [{"text": "next step", "speaker": "SPEAKER_00 or empty", "quote": "verbatim phrase"}]
}` : `{
  "title":      "Short descriptive title",
  "summary":    "overview of this part",
  "key_points": [{"text": "point", "quote": "verbatim 4-8 word phrase from the text"}],
  "issues":     [{"text": "issue", "status": "resolved" | "unresolved", "quote": "verbatim phrase"}],
  "decisions":  [{"text": "decision", "quote": "verbatim phrase"}],
  "next_steps": [{"text": "next step", "quote": "verbatim phrase"}]
}`;
}

// MAP step: summarise one chunk of a long transcript into a partial summary.
export function buildMapPrompt({ chunk, index = 0, total = 1, lang, langLabel, detail, diarized = false } = {}) {
  const greek = isGreek(lang);
  return `You are a meeting notes assistant. The text below is PART ${index + 1} OF ${total} of a long meeting transcript. Summarise ONLY this part. ${langInstructionFor(lang, langLabel)}
${greek ? "Write every field value in Greek (respond in Greek), but keep each \"quote\" exactly as it appears in the transcript, untranslated." : ""}

${sectionRules(detail)}${SHOT_RE.test(chunk || "") ? `\n\n${SHOT_NOTE}` : ""}

${NO_REPEAT}

Return ONLY valid JSON (no markdown fences, no commentary) matching this schema:
${schemaFor(diarized)}

RULES: copy each "quote" verbatim (4-8 words) from this part, or "" if none. Use [] for empty sections. Do not refer to other parts.

TRANSCRIPT PART ${index + 1}/${total}${diarized ? " (speaker-diarized)" : ""}:
${chunk}`;
}

// REDUCE step: merge the de-duplicated partial summaries into one final summary.
export function buildReducePrompt({ partials, lang, langLabel, detail, diarized = false } = {}) {
  const greek = isGreek(lang);
  const body = typeof partials === "string" ? partials : JSON.stringify(partials, null, 2);
  return `You are a meeting notes assistant. Below are partial summaries (JSON) of consecutive parts of ONE meeting. Combine them into a single coherent summary of the whole meeting. ${langInstructionFor(lang, langLabel)}
${greek ? "Respond in Greek. Do NOT translate or alter any \"quote\" value: copy quotes exactly as given." : "Do NOT alter any \"quote\" value: copy quotes exactly as given."}

${reduceRules(detail)}
${detail === "extensive" ? "Merge true duplicates only" : "Merge duplicates, drop trivial items, keep the most important ones"}, and keep each item's "quote", "status" and "speaker" fields from its source item.
${NO_REPEAT}

Return ONLY valid JSON (no markdown fences, no commentary) matching this schema:
${schemaFor(diarized)}

PARTIAL SUMMARIES:
${body}`;
}
