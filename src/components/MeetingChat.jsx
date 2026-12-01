import { useEffect, useRef, useState } from "react";
import { buildChatSystemPrompt } from "../lib/prompts.js";
import { buildChatContext } from "../lib/retrieval.js";
import { estimateTokens } from "../lib/chunking.js";
import { aiEngineLabel } from "../lib/i18n.js";
import { Pills } from "./Field.jsx";
import { useT } from "../hooks/useI18n.js";
import { DEFAULT_LLM_N_CTX } from "../lib/constants.js";
import { transcriptBudget, shrinkBudget, shouldRetryChat } from "../lib/chatBudget.js";

const MAX_TOKENS = { short: 350, detailed: 1500 };

// ─────────────────────────────────────────────────────────────────────
// MeetingChat: follow-up questions about a meeting, answered by the
// configured AI engine. Context = summary + the transcript (or, for long
// meetings, the excerpts that best match the question). Conversation history
// is persisted on the history entry.
// ─────────────────────────────────────────────────────────────────────
export default function MeetingChat({ summary, transcript, segments, lang, chatHistory, onChatHistoryChange, settings, updateSettings }) {
  const tr = useT();
  const [draft, setDraft]     = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr]         = useState("");
  const [length, setLength]   = useState(settings?.chat_answer_length === "detailed" ? "detailed" : "short");
  const scrollRef             = useRef(null);

  useEffect(() => {
    if (settings?.chat_answer_length) setLength(settings.chat_answer_length === "detailed" ? "detailed" : "short");
  }, [settings?.chat_answer_length]);

  const messages = Array.isArray(chatHistory) ? chatHistory : [];
  const engine = settings?.ai_engine || "local";
  const engineName = aiEngineLabel(engine, tr);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages.length, sending]);

  const changeLength = (v) => {
    setLength(v);
    updateSettings?.({ chat_answer_length: v }).catch(() => { /* keep local choice */ });
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setErr("");
    const next = [...messages, { role: "user", content: text }];
    onChatHistoryChange(next);
    setDraft("");
    setSending(true);
    try {
      const maxTokens = MAX_TOKENS[length];
      const nCtx = Number(settings?.llm_n_ctx) || DEFAULT_LLM_N_CTX;
      // Pretty-printed, exactly as buildChatSystemPrompt embeds it.
      const reserved = maxTokens
        + estimateTokens(summary ? JSON.stringify(summary, null, 2) : "")
        + estimateTokens(next.map((m) => m.content).join(" "));
      let budget = transcriptBudget(engine, nCtx, reserved);
      let outgoing = next;
      // The token estimate can undershoot (Greek on a local tokenizer): on a
      // context-overflow error retry with a smaller transcript budget, and
      // from the second retry on send only the latest question.
      for (let attempt = 0; ; attempt++) {
        const context = buildChatContext(transcript || "", segments, text, budget);
        const system = buildChatSystemPrompt({ lang, answerLength: length, context: { summary, transcript: context, segments } });
        const r = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ engine, system, messages: outgoing, max_tokens: maxTokens }),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok && !data.error) {
          const reply = (data.text || "").trim() || tr("empty_response");
          onChatHistoryChange([...next, { role: "assistant", content: reply }]);
          return;
        }
        const msg = data?.error?.message || `HTTP ${r.status}`;
        if (!shouldRetryChat(engine, msg, attempt)) {
          setErr(tr("chat_failed", { msg }));
          return;
        }
        budget = shrinkBudget(budget, msg, nCtx);
        if (attempt >= 1) outgoing = next.slice(-1);
      }
    } catch (e) {
      setErr(tr("chat_failed", { msg: e.message }));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e) => {
    // Cmd/Ctrl+Enter sends; plain Enter inserts a newline.
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      send();
    }
  };

  const clear = () => {
    if (messages.length === 0) return;
    if (!window.confirm(tr("clear_chat_confirm"))) return;
    onChatHistoryChange([]);
    setErr("");
  };

  return (
    <div className="card chat">
      <div className="chat-head row-between">
        <div className="row">
          <span className="text-sm" style={{ fontWeight: 600 }}>{tr("ask_about_meeting")}</span>
          <span className="text-xs dim mono">· {engineName}</span>
        </div>
        <div className="row">
          <Pills
            label={tr("answer_length")}
            value={length}
            onChange={changeLength}
            options={[{ value: "short", label: tr("short") }, { value: "detailed", label: tr("detailed") }]}
          />
          {messages.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>{tr("clear")}</button>}
        </div>
      </div>

      <div ref={scrollRef} className="chat-log" aria-live="polite">
        {messages.length === 0 && <div className="text-sm dim" style={{ fontStyle: "italic" }}>{tr("chat_empty_hint")}</div>}
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg ${m.role === "user" ? "user" : "assistant"}`}>
            <div className="chat-role">{m.role === "user" ? tr("you") : engineName}</div>
            <div className="chat-body">{m.content}</div>
          </div>
        ))}
        {sending && <div className="text-sm dim" style={{ fontStyle: "italic" }}>{tr("thinking", { name: engineName })}</div>}
      </div>

      {err && <div className="alert alert-danger" style={{ borderRadius: 0, borderLeft: 0, borderRight: 0 }} role="alert">{err}</div>}

      <div className="chat-compose">
        <textarea
          className="textarea"
          aria-label={tr("ask_question")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={tr("ask_placeholder")}
          rows={2}
        />
        <button type="button" className="btn btn-primary" onClick={send} disabled={!draft.trim() || sending}>
          {sending ? "…" : tr("send")}
        </button>
      </div>
    </div>
  );
}
