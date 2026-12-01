// Summarisation orchestrator: one call when the prompt fits the context
// budget, otherwise map (per chunk) -> merge -> reduce. The network call is
// injected as `callAi` so this stays pure and testable.
import { LANGS } from "./constants.js";
import { estimateTokens, chunkTranscript, mergeSummaries } from "./chunking.js";
import { buildSummaryPrompt, buildMapPrompt, buildReducePrompt, langInstructionFor } from "./prompts.js";
import { cleanSummary } from "./summaryClean.js";
import { augmentWithScreenshots } from "./liveMerge.js";

const parseJson = (raw) => JSON.parse(String(raw || "").replace(/```json|```/g, "").trim());

const FALLBACK = (raw) => ({ title: "Recording Notes", summary: raw, key_points: [], issues: [], decisions: [], next_steps: [] });

// The token estimate can still undershoot (e.g. a local tokenizer that is
// worse on Greek than assumed). A context-overflow error then re-runs
// map-reduce with half the chunk size, at most MAX_OVERFLOW_RETRIES times.
const OVERFLOW_RE = /context (window|length|size)|exceed(s|ed)? (the )?(context|n_ctx|maximum)|requested tokens|maximum context|prompt (is )?too long|input is too long|too many tokens/i;
const MAX_OVERFLOW_RETRIES = 2;
export const isContextOverflow = (err) => OVERFLOW_RE.test(String(err?.message || err || ""));

// callAi({engine, prompt, max_tokens}) -> Promise<{text, raw?}> (the /api/ai
// response shape; must throw on error). Returns
// {summary, usage:{inputTokens,outputTokens}, model, mode:"single"|"map-reduce", chunks, rawText}.
export async function summarizeTranscript({ transcript, segments, screenshots, lang, detail = "extensive", engine, nCtx = 8192, callAi }) {
  // Screenshots taken during the meeting enter the text where they happened.
  ({ transcript, segments } = augmentWithScreenshots({ transcript, segments, screenshots }));
  const langLabel = LANGS.find((l) => l.code === lang)?.label || lang || "";
  const langInstruction = langInstructionFor(lang, langLabel);
  // Output budget. Extensive notes need room: cloud models have plenty, the
  // local LLM is bounded by its context window (prompt + output must fit).
  const maxOut = detail === "extensive" ? (engine === "local" ? Math.max(1500, Math.min(4000, Math.floor(nCtx * 0.3))) : 8000) : 2000;
  const usage = { inputTokens: 0, outputTokens: 0 };
  let model;
  const call = async (prompt, max_tokens) => {
    const res = await callAi({ engine, prompt, max_tokens });
    const u = res?.raw?.usage || {};
    usage.inputTokens += u.input_tokens ?? u.prompt_tokens ?? 0;
    usage.outputTokens += u.output_tokens ?? u.completion_tokens ?? 0;
    model = res?.raw?.model || model;
    return res?.text || "";
  };

  const budget = Math.floor(nCtx * 0.6);
  const prompt = buildSummaryPrompt(transcript, langLabel, langInstruction, detail, segments);
  let retry = 0;
  if (estimateTokens(prompt) + maxOut <= nCtx && estimateTokens(prompt) <= budget) {
    try {
      const rawText = await call(prompt, maxOut);
      let summary;
      try { summary = parseJson(rawText); } catch { summary = FALLBACK(rawText); }
      summary = cleanSummary(summary);
      return { summary, usage, model, mode: "single", chunks: 1, rawText };
    } catch (err) {
      if (!isContextOverflow(err)) throw err;
      retry = 1;
    }
  }

  const diarized = Array.isArray(segments) && segments.some((s) => s.speaker);
  const mapOut = detail === "extensive" ? Math.min(maxOut, engine === "local" ? 2500 : 4000) : Math.min(maxOut, 1500);
  // Leave room for the prompt scaffolding and the output inside the budget.
  const baseChunkTokens = Math.max(500, budget - mapOut - 600);

  const mapReduce = async (maxTokens) => {
    const chunks = chunkTranscript(transcript, segments, { maxTokens, overlap: Math.floor(maxTokens * 0.05) });
    const partials = [];
    for (const c of chunks) {
      const raw = await call(buildMapPrompt({ chunk: c.text, index: c.index, total: chunks.length, lang, langLabel, detail, diarized }), mapOut);
      try { partials.push(parseJson(raw)); } catch { partials.push({ summary: raw }); }
    }
    const merged = mergeSummaries(partials);
    let summary = merged;
    let rawText = JSON.stringify(merged);
    const reducePrompt = buildReducePrompt({ partials: merged, lang, langLabel, detail, diarized });
    // Skip the reduce call when the merged JSON itself would not fit; an
    // overflow on the reduce call also keeps the merged partials.
    if (estimateTokens(reducePrompt) + maxOut <= nCtx) {
      try {
        const raw = await call(reducePrompt, maxOut);
        try { summary = parseJson(raw); rawText = raw; } catch { /* keep merged */ }
      } catch (err) {
        if (!isContextOverflow(err)) throw err;
      }
    }
    summary = cleanSummary(summary);
    return { summary, usage, model, mode: "map-reduce", chunks: chunks.length, rawText };
  };

  for (;;) {
    try {
      return await mapReduce(Math.max(100, Math.floor(baseChunkTokens / 2 ** retry)));
    } catch (err) {
      if (!isContextOverflow(err) || retry >= MAX_OVERFLOW_RETRIES) throw err;
      retry++;
    }
  }
}
