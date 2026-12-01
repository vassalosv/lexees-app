// Shared bits of the summarisation step, used by the foreground pipeline and
// the background jobs.

// Context window used to decide single-call vs map-reduce summarisation.
// Cloud models have far larger windows than any meeting transcript, so they
// stay on the single-call path; the local LLM uses the configured n_ctx.
export const CLOUD_N_CTX = 100000;

// /api/ai caller for lib/summarize. Throws on `{error}` so the orchestrator
// stops; `aiError` distinguishes API errors from network failures.
export async function callAi(body) {
  const res = await fetch("/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (data?.error) {
    throw Object.assign(new Error(data.error.message || JSON.stringify(data.error)), { aiError: true });
  }
  // The local sidecar can answer 4xx/5xx with FastAPI's {detail} shape; keep
  // its text so lib/summarize can recognise context-overflow errors.
  if (!res.ok || !data) {
    const detail = data?.detail ? (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)) : text;
    throw Object.assign(new Error(`HTTP ${res.status}: ${String(detail || res.statusText).slice(0, 500)}`), { aiError: true });
  }
  return data;
}

// Summary shape for a transcript-only entry: title from the first words.
export function transcriptOnlySummary(transcript) {
  const title = (transcript.split(/\s+/).slice(0, 8).join(" ") || "Recording").replace(/[.,;:!?]+$/, "") + "…";
  // MeetingView shows an empty state for blank sections.
  return { title, summary: "", key_points: [], issues: [], decisions: [], next_steps: [] };
}
