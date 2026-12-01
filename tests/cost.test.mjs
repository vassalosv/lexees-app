import { test } from "node:test";
import assert from "node:assert/strict";
import { calcMeetingCost, fmtCost, AI_PRICING } from "../src/lib/cost.js";

test("local and none engines are free", () => {
  assert.equal(calcMeetingCost({ engine: "local", inputTokens: 1e6, outputTokens: 1e6, audioSec: 60 }).aiCost, 0);
  assert.equal(calcMeetingCost({ engine: "none" }).total, 0);
});

test("claude cost uses per-million pricing and whisper API per minute", () => {
  const p = AI_PRICING["claude-sonnet-4-20250514"];
  const c = calcMeetingCost({ engine: "claude", model: "claude-sonnet-4-20250514", inputTokens: 1_000_000, outputTokens: 1_000_000, audioSec: 600, whisperEngine: "openai" });
  assert.equal(c.aiCost, p.input + p.output);
  assert.ok(Math.abs(c.whisperCost - 0.06) < 1e-9);
  assert.equal(c.total, c.aiCost + c.whisperCost);
});

test("unknown model falls back by engine", () => {
  assert.equal(calcMeetingCost({ engine: "claude", model: "x", inputTokens: 1e6 }).aiCost, 3);
  assert.equal(calcMeetingCost({ engine: "openai", model: "x", inputTokens: 1e6 }).aiCost, 0.15);
});

test("fmtCost formats tiers", () => {
  assert.equal(fmtCost(0), "$0.00");
  assert.equal(fmtCost(0.0005), "$0.500m");
  assert.equal(fmtCost(0.005), "$0.0050");
  assert.equal(fmtCost(1.5), "$1.500");
});
