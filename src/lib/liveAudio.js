// Pure audio helpers for live captions: resampling, WAV encoding and an
// energy-based utterance segmenter. No DOM / Web Audio access in here so the
// logic is unit-testable; useLiveTranscript wires it to the microphone stream.

export const LIVE_RATE = 16000;

// Mono Float32 at `inRate` -> mono Float32 at 16 kHz (box-filter averaging when
// decimating, so the speech band is not aliased).
export function downsampleTo16k(input, inRate) {
  if (!input?.length) return new Float32Array(0);
  if (inRate === LIVE_RATE) return Float32Array.from(input);
  const ratio = inRate / LIVE_RATE;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / (end - start);
  }
  return out;
}

// 16 kHz mono Float32 [-1, 1] -> 16-bit PCM WAV bytes.
export function encodeWav16(samples, sampleRate = LIVE_RATE) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export const rms = (a, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return to > from ? Math.sqrt(s / (to - from)) : 0;
};

const concat = (chunks) => {
  let len = 0;
  for (const c of chunks) len += c.length;
  const out = new Float32Array(len);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
};

// Cuts a 16 kHz sample stream into utterances at pauses.
//
//   push(samples) -> events
//     {type:"final",   id, startSec, endSec, samples}   an utterance ended
//     {type:"partial", id, startSec, endSec, samples}   still speaking; whole utterance so far
//
// Speech = frame RMS above max(minLevel, noiseFloor * ratio); the noise floor
// adapts slowly while nobody speaks. Utterances shorter than minSpeechMs are
// dropped (clicks, coughs) and those longer than maxUtteranceSec are cut.
export class UtteranceSegmenter {
  constructor({
    frameMs = 30, endSilenceMs = 700, minSpeechMs = 400, maxUtteranceSec = 20,
    preRollMs = 240, partialEveryMs = 2500, minLevel = 0.01, noiseRatio = 3,
  } = {}) {
    this.frame = Math.round((LIVE_RATE * frameMs) / 1000);
    this.endSilenceFrames = Math.max(1, Math.round(endSilenceMs / frameMs));
    this.minSpeechFrames = Math.max(1, Math.round(minSpeechMs / frameMs));
    this.maxSamples = Math.round(maxUtteranceSec * LIVE_RATE);
    this.preRollFrames = Math.max(0, Math.round(preRollMs / frameMs));
    this.partialEvery = Math.round((partialEveryMs / 1000) * LIVE_RATE);
    this.minLevel = minLevel;
    this.noiseRatio = noiseRatio;
    this.noiseFloor = 0.003;
    this.carry = new Float32Array(0);   // samples not yet forming a whole frame
    this.consumed = 0;                  // samples fully processed (timeline)
    this.preRoll = [];                  // recent non-speech frames
    this.cur = null;                    // {frames, speechFrames, silent, startSample, sincePartial}
    this.nextId = 1;
  }

  get speaking() { return Boolean(this.cur); }

  push(samples) {
    const events = [];
    const all = this.carry.length ? concat([this.carry, samples]) : samples;
    let pos = 0;
    while (pos + this.frame <= all.length) {
      this._frame(all.subarray(pos, pos + this.frame), events);
      pos += this.frame;
    }
    this.carry = all.slice(pos);
    return events;
  }

  // End of stream: flush an utterance in progress.
  flush() {
    const events = [];
    if (this.cur) this._close(events);
    return events;
  }

  _frame(f, events) {
    const level = rms(f);
    const speech = level > Math.max(this.minLevel, this.noiseFloor * this.noiseRatio);
    const frameStart = this.consumed;
    this.consumed += f.length;
    if (!this.cur) {
      if (!speech) {
        this.noiseFloor = this.noiseFloor * 0.98 + level * 0.02;
        this.preRoll.push(f.slice());
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
        return;
      }
      const pre = this.preRoll;
      this.preRoll = [];
      this.cur = {
        frames: [...pre, f.slice()],
        speechFrames: 1,
        silent: 0,
        startSample: frameStart - pre.length * this.frame,
        sincePartial: 0,
      };
      return;
    }
    const c = this.cur;
    c.frames.push(f.slice());
    c.sincePartial += f.length;
    if (speech) { c.speechFrames++; c.silent = 0; } else c.silent++;
    const total = c.frames.length * this.frame;
    if (c.silent >= this.endSilenceFrames || total >= this.maxSamples) {
      this._close(events);
    } else if (c.sincePartial >= this.partialEvery && c.speechFrames >= this.minSpeechFrames) {
      c.sincePartial = 0;
      events.push({ type: "partial", ...this._snapshot(c, c.id ??= this.nextId) });
    }
  }

  _snapshot(c, id) {
    const samples = concat(c.frames);
    return { id, startSec: c.startSample / LIVE_RATE, endSec: (c.startSample + samples.length) / LIVE_RATE, samples };
  }

  _close(events) {
    const c = this.cur;
    this.cur = null;
    this.noiseFloor = Math.max(0.001, this.noiseFloor * 0.99);
    if (c.speechFrames >= this.minSpeechFrames) {
      // Trim the trailing silence, keeping ~150 ms of tail for natural endings.
      const keepTail = Math.max(0, c.frames.length - Math.max(0, c.silent - 5));
      const trimmed = { ...c, frames: c.frames.slice(0, keepTail) };
      const id = c.id ?? this.nextId;
      this.nextId = id + 1;
      events.push({ type: "final", ...this._snapshot(trimmed, id) });
    }
  }
}
