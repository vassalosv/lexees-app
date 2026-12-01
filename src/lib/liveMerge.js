// Merging what happened live (speaker names, screenshots) into the final
// transcript and the summary prompt. Pure functions; times are seconds on the
// recording timeline (pauses excluded), the same clock as the saved audio.
import { fmtTime } from "./format.js";

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// utterances: [{startSec, endSec, speaker}] where `speaker` is the live display
// name ("Maria", "Speaker 2") or falsy when unknown. `namedOnly` limits the
// transfer to speakers the user actually named (names, not "Speaker N").
//
// - Final segments WITHOUT speakers get the live speaker of the utterance they
//   overlap most.
// - Final segments WITH diarization labels (SPEAKER_00 ...) keep their split;
//   each label is renamed to the live speaker that covers most of its time,
//   when that speaker is a named one.
// Returns {segments, renamed} (renamed: {SPEAKER_00: "Maria"}).
export function applyLiveSpeakers(segments, utterances, { isNamed = (n) => !/^Speaker \d+$/.test(n) } = {}) {
  const live = (utterances || []).filter((u) => u?.speaker && isNum(u.startSec) && isNum(u.endSec));
  if (!Array.isArray(segments) || !segments.length || !live.length) return { segments, renamed: {} };

  const liveOf = (s) => {
    let best = null, bestOv = 0;
    for (const u of live) {
      const ov = overlap(s.start, s.end, u.startSec, u.endSec);
      if (ov > bestOv) { bestOv = ov; best = u; }
    }
    return best && bestOv >= Math.min(0.5, (s.end - s.start) * 0.4) ? best.speaker : null;
  };

  const diarized = segments.some((s) => s.speaker);
  if (!diarized) {
    const labelled = segments.map((s) => (isNum(s.start) && isNum(s.end) ? liveOf(s) : null));
    if (!labelled.some(Boolean)) return { segments, renamed: {} };
    // Some lines have a live speaker: label the rest "Unassigned" (the same word
    // the live screen shows) so a transcript is never half labelled.
    return { segments: segments.map((s, i) => ({ ...s, speaker: labelled[i] || "Unassigned" })), renamed: {} };
  }

  // label -> live speaker -> seconds
  const votes = {};
  const totals = {};
  for (const s of segments) {
    if (!s.speaker || !isNum(s.start) || !isNum(s.end)) continue;
    totals[s.speaker] = (totals[s.speaker] || 0) + (s.end - s.start);
    for (const u of live) {
      const ov = overlap(s.start, s.end, u.startSec, u.endSec);
      if (ov > 0) {
        votes[s.speaker] ||= {};
        votes[s.speaker][u.speaker] = (votes[s.speaker][u.speaker] || 0) + ov;
      }
    }
  }
  const renamed = {};
  for (const [label, byName] of Object.entries(votes)) {
    const [name, secs] = Object.entries(byName).sort((a, b) => b[1] - a[1])[0];
    if (isNamed(name) && secs >= 0.5 * (totals[label] || 0)) renamed[label] = name;
  }
  const out = segments.map((s) => (s.speaker && renamed[s.speaker] ? { ...s, speaker: renamed[s.speaker] } : s));
  return { segments: out, renamed };
}

// Display text for one screenshot in prompts and exports.
export function screenshotLabel(index, shot) {
  const when = isNum(shot?.t) ? ` at ${fmtTime(Math.max(0, Math.floor(shot.t)))}` : "";
  const cap = [shot?.caption, shot?.ai_caption].map((x) => String(x || "").trim()).filter(Boolean).join(" ");
  return `[Screenshot ${index + 1}${when}]${cap ? ` ${cap}` : ""}`;
}

// Put the screenshots where they happened. With timed segments each becomes a
// pseudo-segment ({screenshot: true}) at its time; otherwise a block is
// appended to the transcript text. Returns {transcript, segments}.
export function augmentWithScreenshots({ transcript, segments, screenshots }) {
  const shots = (screenshots || []).filter(Boolean);
  if (!shots.length) return { transcript, segments };
  const labelled = shots.map((s, i) => ({ s, i, text: screenshotLabel(i, s) }));
  const timed = Array.isArray(segments) && segments.some((x) => isNum(x.start));
  if (timed) {
    const pseudo = labelled.map(({ s, text }) => ({ start: isNum(s.t) ? s.t : 0, end: isNum(s.t) ? s.t : 0, text, screenshot: true }));
    const merged = [...segments];
    for (const p of pseudo) {
      let at = merged.findIndex((x) => !x.screenshot && isNum(x.start) && x.start > p.start);
      if (at < 0) at = merged.length;
      merged.splice(at, 0, p);
    }
    return { transcript, segments: merged };
  }
  const block = labelled.map((l) => l.text).join("\n");
  return { transcript: `${transcript || ""}\n\nSCREENSHOTS TAKEN DURING THE MEETING:\n${block}`.trim(), segments };
}
