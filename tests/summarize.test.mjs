import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeTranscript, isContextOverflow } from "../src/lib/summarize.js";

const okJson = (o, usage = { prompt_tokens: 10, completion_tokens: 5 }) => ({ text: JSON.stringify(o), raw: { usage, model: "fake.gguf" } });
const EMPTY = { key_points: [], issues: [], decisions: [], next_steps: [] };

test("short transcript: single call, usage and model reported", async () => {
  const calls = [];
  const callAi = async (a) => { calls.push(a); return okJson({ title: "T", summary: "S", ...EMPTY }); };
  const r = await summarizeTranscript({ transcript: "hello world", lang: "en-US", detail: "trimmed", engine: "local", nCtx: 8192, callAi });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].engine, "local");
  assert.equal(calls[0].max_tokens, 2000);
  assert.equal(r.mode, "single");
  assert.equal(r.summary.title, "T");
  assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 5 });
  assert.equal(r.model, "fake.gguf");
});

test("single mode falls back to raw text when JSON is invalid", async () => {
  const r = await summarizeTranscript({ transcript: "x", lang: "en-US", engine: "local", callAi: async () => ({ text: "not json" }) });
  assert.equal(r.summary.title, "Recording Notes");
  assert.equal(r.summary.summary, "not json");
});

test("fenced JSON is parsed", async () => {
  const r = await summarizeTranscript({ transcript: "x", lang: "en-US", engine: "local", callAi: async () => ({ text: "```json\n{\"title\":\"F\"}\n```" }) });
  assert.equal(r.summary.title, "F");
});

test("long Greek transcript goes map->reduce, covers every chunk, reduce is last", async () => {
  const transcript = Array.from({ length: 400 }, (_, i) => `Συζητήσαμε το θέμα νούμερο ${i} αναλυτικά σήμερα.`).join(" ");
  const prompts = [];
  const callAi = async ({ prompt }) => {
    prompts.push(prompt);
    if (/PART \d+ OF \d+/.test(prompt)) {
      const n = prompts.length;
      return okJson({ title: `P${n}`, summary: `sum${n}`, key_points: [{ text: `kp${n}`, quote: `q${n}` }], issues: [], decisions: [], next_steps: [] });
    }
    return okJson({ title: "Final", summary: "reduced", ...EMPTY });
  };
  const r = await summarizeTranscript({ transcript, lang: "el-en", detail: "trimmed", engine: "local", nCtx: 4096, callAi });
  assert.equal(r.mode, "map-reduce");
  assert.ok(r.chunks > 1);
  assert.equal(prompts.length, r.chunks + 1);
  assert.match(prompts.at(-1), /PARTIAL SUMMARIES/);
  assert.match(prompts[0], /respond in Greek/i);
  const joined = prompts.slice(0, -1).join("\n");
  for (const i of [0, 199, 399]) assert.ok(joined.includes(`νούμερο ${i} `));
  assert.equal(r.summary.title, "Final");
  assert.equal(r.usage.inputTokens, 10 * prompts.length);
});

test("reduce failure falls back to merged partials", async () => {
  const transcript = Array.from({ length: 300 }, (_, i) => `Sentence ${i} is here and long enough to matter a little.`).join(" ");
  const callAi = async ({ prompt }) => /PART \d+ OF/.test(prompt)
    ? okJson({ title: "P", summary: "s", key_points: [{ text: "same point" }], issues: [], decisions: [], next_steps: [] })
    : { text: "garbage" };
  const r = await summarizeTranscript({ transcript, lang: "en-US", engine: "local", nCtx: 2048, callAi });
  assert.equal(r.mode, "map-reduce");
  assert.equal(r.summary.key_points.length, 1);
});

test("callAi errors propagate", async () => {
  await assert.rejects(
    summarizeTranscript({ transcript: "x", lang: "en-US", engine: "local", callAi: async () => { throw new Error("boom"); } }),
    /boom/,
  );
});

const overflow = () => Object.assign(new Error("Requested tokens (9000) exceed context window of 4096"), { aiError: true });
const partOf = (prompt) => prompt.match(/PART (\d+) OF (\d+)/);
const longEnglish = (n) => Array.from({ length: n }, (_, i) => `Sentence ${i} is here and long enough to matter a little.`).join(" ");

test("single-call context overflow retries via map-reduce", async () => {
  let singles = 0;
  const callAi = async ({ prompt }) => {
    if (partOf(prompt)) return okJson({ title: "P", summary: "s", ...EMPTY });
    if (/PARTIAL SUMMARIES/.test(prompt)) return okJson({ title: "Reduced", summary: "r", ...EMPTY });
    singles++;
    throw overflow();
  };
  const r = await summarizeTranscript({ transcript: longEnglish(40), lang: "en-US", engine: "local", nCtx: 8192, callAi });
  assert.equal(singles, 1);
  assert.equal(r.mode, "map-reduce");
  assert.equal(r.summary.title, "Reduced");
});

test("map-step overflow halves the chunk budget and retries", async () => {
  const totals = [];
  const callAi = async ({ prompt }) => {
    const m = partOf(prompt);
    if (m) {
      if (m[1] === "1") totals.push(Number(m[2]));
      if (totals.length === 1) throw overflow();
      return okJson({ title: "P", summary: "s", ...EMPTY });
    }
    return okJson({ title: "Final", summary: "r", ...EMPTY });
  };
  const r = await summarizeTranscript({ transcript: longEnglish(400), lang: "en-US", engine: "local", nCtx: 4096, callAi });
  assert.equal(totals.length, 2);
  assert.ok(totals[1] > totals[0], `retry should use more, smaller chunks (${totals})`);
  assert.equal(r.chunks, totals[1]);
  assert.equal(r.summary.title, "Final");
});

test("persistent overflow fails after two retries", async () => {
  let attempts = 0;
  const callAi = async ({ prompt }) => {
    if (partOf(prompt)?.[1] === "1") attempts++;
    throw overflow();
  };
  await assert.rejects(
    summarizeTranscript({ transcript: longEnglish(400), lang: "en-US", engine: "local", nCtx: 4096, callAi }),
    /exceed context/,
  );
  assert.equal(attempts, 3);
});

test("non-overflow map errors are not retried", async () => {
  let calls = 0;
  const callAi = async () => { calls++; throw new Error("HTTP 500: model crashed"); };
  await assert.rejects(
    summarizeTranscript({ transcript: longEnglish(400), lang: "en-US", engine: "local", nCtx: 4096, callAi }),
    /model crashed/,
  );
  assert.equal(calls, 1);
});

test("reduce overflow keeps the merged partials", async () => {
  const callAi = async ({ prompt }) => {
    if (partOf(prompt)) return okJson({ title: "P", summary: "s", key_points: [{ text: "kept" }], issues: [], decisions: [], next_steps: [] });
    throw new Error("Input is too long for the model");
  };
  const r = await summarizeTranscript({ transcript: longEnglish(400), lang: "en-US", engine: "local", nCtx: 4096, callAi });
  assert.equal(r.mode, "map-reduce");
  assert.equal(r.summary.key_points[0].text, "kept");
});

test("isContextOverflow matches real overflow messages only", () => {
  for (const m of [
    "Requested tokens (9000) exceed context window of 4096",
    "Input is too long for the model",
    "prompt is too long: 210000 tokens > 200000 maximum",
    "This model's maximum context length is 8192 tokens",
    "the request exceeds the available context size",
  ]) assert.ok(isContextOverflow(new Error(m)), m);
  for (const m of [
    "Rate limit exceeded",
    "You exceeded your current quota, please check your plan",
    "n_ctx / n_gpu_layers must be integers",
    "HTTP 500: model crashed",
  ]) assert.ok(!isContextOverflow(new Error(m)), m);
});

test("extensive detail gets a much larger output budget than trimmed (cloud and local)", async () => {
  const seen = [];
  const callAi = async ({ max_tokens }) => { seen.push(max_tokens); return okJson({ title: "T", summary: "s", ...EMPTY }); };
  await summarizeTranscript({ transcript: "hello", lang: "en-US", detail: "trimmed", engine: "claude", callAi });
  await summarizeTranscript({ transcript: "hello", lang: "en-US", detail: "extensive", engine: "claude", nCtx: 100000, callAi });
  await summarizeTranscript({ transcript: "hello", lang: "en-US", detail: "extensive", engine: "local", nCtx: 16384, callAi });
  assert.deepEqual(seen, [2000, 8000, 4000]);
});
