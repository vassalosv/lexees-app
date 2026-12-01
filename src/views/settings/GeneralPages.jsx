import { Field, Pills, ToggleRow } from "../../components/Field.jsx";
import KnownSpeakersSection from "../../components/KnownSpeakersSection.jsx";
import { LANGS } from "../../lib/constants.js";
import { useT } from "../../hooks/useI18n.js";

export function EnginesPage({ settings, save }) {
  const tr = useT();
  const engine = settings.transcription_engine || "local";
  const ai = settings.ai_engine || "local";
  const diarize = Boolean(settings.diarize);
  const aiHint = { local: "ai_local_hint", claude: "ai_claude_hint", openai: "ai_openai_hint", none: "ai_none_hint" }[ai] || "ai_local_hint";
  return (
    <>
      <Field label={tr("transcription_engine")} hint={tr({ local: "tx_local_hint", openai: "tx_openai_hint", assemblyai: "tx_assemblyai_hint" }[engine] || "tx_local_hint")}>
        <Pills label={tr("transcription_engine")} value={engine} onChange={(v) => save({ transcription_engine: v })}
          options={[
            { value: "local", label: tr("local_on_device") },
            { value: "openai", label: `OpenAI Whisper (${tr("cloud")})` },
            { value: "assemblyai", label: `AssemblyAI (${tr("cloud")})` },
          ]} />
      </Field>

      {engine === "openai" && (
        <Field label={tr("openai_model")} htmlFor="openai-model" hint={diarize ? tr("openai_model_diarize_hint") : tr("openai_model_hint")}>
          <select id="openai-model" className="select" value={settings.openai_transcribe_model || "whisper-1"} disabled={diarize}
            onChange={(e) => save({ openai_transcribe_model: e.target.value })}>
            <option value="whisper-1">whisper-1</option>
            <option value="gpt-4o-transcribe">gpt-4o-transcribe</option>
            <option value="gpt-4o-mini-transcribe">gpt-4o-mini-transcribe</option>
          </select>
        </Field>
      )}

      <Field label={tr("ai_summarizer")} hint={tr(aiHint)}>
        <Pills label={tr("ai_summarizer")} value={ai} onChange={(v) => save({ ai_engine: v })}
          options={[
            { value: "local", label: tr("engine_local") },
            { value: "claude", label: `Anthropic Claude (${tr("cloud")})` },
            { value: "openai", label: `OpenAI GPT (${tr("cloud")})` },
            { value: "none", label: tr("engine_none_long") },
          ]} />
      </Field>

      <Field label={tr("summary_detail")} hint={tr("summary_detail_hint")}>
        <Pills label={tr("summary_detail")} value={settings.detail || "trimmed"} onChange={(v) => save({ detail: v })}
          options={[{ value: "trimmed", label: tr("trimmed") }, { value: "extensive", label: tr("extensive") }]} />
      </Field>
    </>
  );
}

export function LanguagePage({ settings, save, uiLang, setUiLang, theme, setTheme }) {
  const tr = useT();
  return (
    <>
      <Field label={tr("default_meeting_language")} hint={tr("default_meeting_language_hint")}>
        <Pills label={tr("default_meeting_language")} value={settings.language || "el-en"} onChange={(v) => save({ language: v })}
          options={LANGS.map((l) => ({ value: l.code, label: `${l.flag} ${l.label}` }))} />
      </Field>
      <Field label={tr("interface_language")}>
        <Pills label={tr("interface_language")} value={uiLang} onChange={setUiLang}
          options={[{ value: "en", label: "English" }, { value: "el", label: "Ελληνικά" }]} />
      </Field>
      <Field label={tr("theme")}>
        <Pills label={tr("theme")} value={theme} onChange={setTheme}
          options={[{ value: "dark", label: tr("theme_dark") }, { value: "light", label: tr("theme_light") }, { value: "system", label: tr("theme_system") }]} />
      </Field>
      <Field label={tr("chat_answers")} hint={tr("chat_answers_hint")}>
        <Pills label={tr("chat_answers")} value={settings.chat_answer_length || "short"} onChange={(v) => save({ chat_answer_length: v })}
          options={[{ value: "short", label: tr("short") }, { value: "detailed", label: tr("detailed") }]} />
      </Field>
    </>
  );
}

export function DiarizationPage({ settings, save, health }) {
  const tr = useT();
  const engine = settings.transcription_engine || "local";
  const diarize = Boolean(settings.diarize);
  const local = engine === "local";
  const unavailable = local && health?.reachable && health.diarization_available === false;
  return (
    <>
      <div className="subcard">
        <ToggleRow title={tr("speaker_diarization")} checked={diarize} onChange={(v) => save({ diarize: v })}
          hint={tr({ local: "diarize_local_hint", openai: "diarize_openai_hint", assemblyai: "diarize_assemblyai_hint" }[engine] || "diarize_local_hint")} />
        {diarize && local && (
          <div className="mt-4">
            <ToggleRow title={tr("diarize_gpu")} checked={settings.diarize_gpu} onChange={(v) => save({ diarize_gpu: v })}
              hint={tr("diarize_gpu_hint")} />
          </div>
        )}
      </div>
      {local && !settings.has_hf_token && (
        <div className="alert alert-warning mb-4">{tr("hf_token_note")}</div>
      )}
      {unavailable && <div className="alert alert-warning mb-4">{tr("diarization_not_installed")}</div>}
      {diarize && engine === "openai" && (
        <>
          <div className="alert alert-info mb-4">{tr("openai_diarize_info")}</div>
          <KnownSpeakersSection />
        </>
      )}
      {diarize && engine === "assemblyai" && (
        <div className="alert alert-info mb-4">{tr("assemblyai_diarize_info")}</div>
      )}
    </>
  );
}
