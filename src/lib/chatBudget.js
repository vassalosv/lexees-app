// Transcript-budget helpers for the meeting chat against a local LLM.
//
// The token estimate (chunking.js) can undershoot badly on Greek: the Qwen
// tokenizer needs ~1.4 chars/token there, so a prompt estimated at ~15.8k
// tokens was really 20.6k and llama.cpp rejected it ("Requested tokens (20628)
// exceed context window of 16384"). The chat therefore (a) plans with a
// safety factor and (b) on a context-overflow error shrinks the transcript
// budget using the real token count from the error and retries.
import { isContextOverflow } from "./summarize.js";
import { DEFAULT_LLM_N_CTX } from "./constants.js";

export const CLOUD_CONTEXT_TOKENS = 24000;
export const MAX_CHAT_OVERFLOW_RETRIES = 3;
// Fraction of the free context the local chat plans to fill on the first try.
const LOCAL_SAFETY = 0.7;
const MIN_BUDGET = 200;

// Transcript budget for the chat prompt. Local models are bounded by n_ctx, so
// leave room for the summary, the conversation so far and the answer.
export function transcriptBudget(engine, nCtx, reserved) {
  if (engine !== "local") return CLOUD_CONTEXT_TOKENS;
  const free = (nCtx || DEFAULT_LLM_N_CTX) - reserved - 600;
  return Math.max(1200, Math.floor(free * LOCAL_SAFETY));
}

// "Requested tokens (20628) exceed context window of 16384" -> 20628, else null.
export function requestedTokens(err) {
  const m = /requested tokens \((\d+)\)/i.exec(String(err?.message || err || ""));
  return m ? Number(m[1]) : null;
}

// The new (smaller) transcript budget after an overflow error. With the real
// token count we scale to ~90% of n_ctx; without it we halve. Always shrinks.
export function shrinkBudget(budget, err, nCtx) {
  const requested = requestedTokens(err);
  const ctx = nCtx || DEFAULT_LLM_N_CTX;
  const byRatio = requested ? Math.floor(budget * (ctx * 0.9) / requested) : Infinity;
  const next = Math.min(byRatio, Math.floor(budget * 0.8));
  return Math.max(MIN_BUDGET, Math.min(next, budget - 1));
}

export const shouldRetryChat = (engine, err, attempt) =>
  engine === "local" && attempt < MAX_CHAT_OVERFLOW_RETRIES && isContextOverflow(err);
