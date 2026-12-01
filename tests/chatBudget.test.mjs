import { test } from "node:test";
import assert from "node:assert/strict";
import { transcriptBudget, requestedTokens, shrinkBudget, shouldRetryChat, CLOUD_CONTEXT_TOKENS } from "../src/lib/chatBudget.js";

const MSG = "Local LLM inference failed: Requested tokens (20628) exceed context window of 16384";

test("requestedTokens parses the llama.cpp overflow message", () => {
  assert.equal(requestedTokens(MSG), 20628);
  assert.equal(requestedTokens(new Error(MSG)), 20628);
  assert.equal(requestedTokens("something else"), null);
});

test("local budget plans below the free context; cloud is fixed", () => {
  const b = transcriptBudget("local", 16384, 2000);
  assert.ok(b < 16384 - 2000 - 600);
  assert.ok(b >= 1200);
  assert.equal(transcriptBudget("claude", 16384, 2000), CLOUD_CONTEXT_TOKENS);
});

test("shrinkBudget uses the real token count and always shrinks", () => {
  const next = shrinkBudget(10000, MSG, 16384);
  assert.ok(next < 10000 * 0.8 + 1);
  assert.equal(next, Math.floor(10000 * 16384 * 0.9 / 20628) < 8000 ? Math.floor(10000 * 16384 * 0.9 / 20628) : 8000);
  assert.equal(shrinkBudget(10000, "context window exceeded", 16384), 8000);
  assert.ok(shrinkBudget(150, MSG, 16384) >= 200);
});

test("shouldRetryChat: local overflow only, bounded", () => {
  assert.equal(shouldRetryChat("local", MSG, 0), true);
  assert.equal(shouldRetryChat("local", MSG, 3), false);
  assert.equal(shouldRetryChat("claude", MSG, 0), false);
  assert.equal(shouldRetryChat("local", "Local LLM is not running", 0), false);
});
