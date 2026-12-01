// AI cost pricing (USD per million tokens).
// Whisper API: $0.006 / minute of audio.
export const AI_PRICING = {
  // Claude Sonnet 5.5: price assumed equal to the previous Sonnet tier; check the pricing page.
  "claude-sonnet-5-5":              { input: 3.0,  output: 15.0 },
  "claude-sonnet-4-20250514":       { input: 3.0,  output: 15.0 },
  "claude-3-5-sonnet-20241022":     { input: 3.0,  output: 15.0 },
  "claude-3-haiku-20240307":        { input: 0.25, output: 1.25 },
  "gpt-4o-mini":                    { input: 0.15, output: 0.60 },
  "gpt-4o":                         { input: 5.0,  output: 15.0 },
};
export const WHISPER_API_COST_PER_MIN = 0.006;
// AssemblyAI Universal-2 list price ($0.15 / hour) + $0.02 / hour for speaker labels.
export const ASSEMBLYAI_COST_PER_MIN = 0.15 / 60;
export const ASSEMBLYAI_DIARIZE_COST_PER_MIN = 0.02 / 60;

export function calcMeetingCost({ engine, model, inputTokens, outputTokens, audioSec, whisperEngine, diarize = false }) {
  // engine === "local"  → bundled Qwen handled summary on-device, no cost
  // engine === "none"   → AI step skipped entirely, no cost
  // Both zero out the AI line so the breakdown shows $0.00.
  const isFreeAi = engine === "local" || engine === "none";
  const pricing = isFreeAi
    ? { input: 0, output: 0 }
    : (AI_PRICING[model]
       || (engine === "claude" ? AI_PRICING["claude-sonnet-4-20250514"] : AI_PRICING["gpt-4o-mini"]));
  const aiCost      = ((inputTokens || 0) * pricing.input + (outputTokens || 0) * pricing.output) / 1_000_000;
  const audioMin    = (audioSec || 0) / 60;
  const whisperCost = whisperEngine === "openai" ? audioMin * WHISPER_API_COST_PER_MIN
    : whisperEngine === "assemblyai" ? audioMin * (ASSEMBLYAI_COST_PER_MIN + (diarize ? ASSEMBLYAI_DIARIZE_COST_PER_MIN : 0))
    : 0;
  return { aiCost, whisperCost, total: aiCost + whisperCost, inputTokens, outputTokens, audioMin };
}

export function fmtCost(usd) {
  if (usd === 0) return "$0.00";
  if (usd < 0.001) return `$${(usd * 1000).toFixed(3)}m`;   // show millidollars
  if (usd < 0.01)  return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}
