// Transcribe one recording with the engine from settings (local Whisper,
// OpenAI, AssemblyAI), including OpenAI's long-audio chunking. Shared by the
// foreground pipeline (import, retry) and the background jobs that run after a
// recording stops. Pure of React: progress goes out through `onProgress`.
import { loadKnownSpeakers, transcribeWithWhisper, transcribeWithAssemblyAI } from "./api.js";
import { probeAudioDuration, chunkAudioToWav } from "./audio.js";
import { whisperLanguageFor } from "./whisperPrompts.js";

// Every OpenAI transcription model caps each request at 1400 s of audio
// (`chunking_strategy=auto` only addresses the 25 MB size limit), so longer
// recordings are split client-side. ~21:40, well under the cap.
export const OPENAI_LONG_AUDIO_CUTOFF = 1300;

// Failure with a message that is ready to show to the user.
export class TranscribeError extends Error {
  constructor(message, kind = "failed") { super(message); this.name = "TranscribeError"; this.kind = kind; }
}

// Transcribe pre-sliced WAV chunks sequentially and concatenate, offsetting
// segment timestamps by each chunk's start so [mm:ss] markers stay correct.
async function transcribeChunks(chunks, args, onProgress) {
  const allSegments = [];
  const allTextParts = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    onProgress({ phase: "transcribing", index: i + 1, total: chunks.length });
    const partial = await transcribeWithWhisper(c.blob, args);
    if (partial?.text) allTextParts.push(partial.text.trim());
    if (Array.isArray(partial?.segments)) {
      for (const s of partial.segments) {
        allSegments.push({
          ...s,
          start: (typeof s.start === "number" ? s.start : 0) + c.startSec,
          end:   (typeof s.end   === "number" ? s.end   : 0) + c.startSec,
        });
      }
    }
  }
  return {
    text:     allTextParts.join(" ").replace(/\s+/g, " ").trim(),
    segments: allSegments.length > 0 ? allSegments : null,
  };
}

// Load known-speaker enrollment for OpenAI diarize calls.
async function loadKnown() {
  try {
    const enrolled = await loadKnownSpeakers();
    if (enrolled?.length) {
      return {
        knownSpeakerNames:      enrolled.map((k) => k.name),
        knownSpeakerReferences: enrolled.map((k) => k.dataUrl),
      };
    }
  } catch (e) { console.warn("Failed to load known speakers:", e); }
  return {};
}

// -> { wh, text, effectiveDuration, chunked, isAssembly, diarInfo, warning }
// Throws TranscribeError (kind "failed" | "no_speech").
export async function transcribeAudio({ audio, durationSec, runLang, settings, onProgress = () => {} }) {
  const { languageHint, initialPrompt } = whisperLanguageFor(runLang);

  // The timer drifts with pause/resume; the blob's duration is the truth.
  const blobDuration = await probeAudioDuration(audio);
  const effectiveDuration = Math.max(
    typeof durationSec === "number" ? durationSec : 0,
    typeof blobDuration === "number" ? blobDuration : 0,
  );

  const engine = settings?.transcription_engine || "local";
  const isLongOnOpenAI = engine === "openai" && effectiveDuration > OPENAI_LONG_AUDIO_CUTOFF;
  const baseArgs = {
    engine,
    diarize:    Boolean(settings?.diarize),
    diarizeGpu: Boolean(settings?.diarize_gpu),
    languageHint,
    initialPrompt,
    openaiModel: settings?.openai_transcribe_model || "whisper-1",
  };
  const isAssembly = engine === "assemblyai";

  let wh;
  let chunked = false;
  try {
    if (isAssembly) {
      // Cloud path: server-side upload + polling; no client chunking needed.
      wh = await transcribeWithAssemblyAI(audio, { language: runLang, diarize: baseArgs.diarize });
    } else if (isLongOnOpenAI) {
      chunked = true;
      onProgress({ phase: "preparing", index: 0, total: 0 });
      let chunks;
      try {
        chunks = await chunkAudioToWav(audio, 600, onProgress);
      } catch (e) {
        throw new Error(`Failed to prepare audio for chunked transcription: ${e.message}`);
      }
      if (!chunks || chunks.length === 0) {
        throw new Error("Chunking produced no audio segments. The recording may be empty or in an unsupported format.");
      }
      const knownArgs = baseArgs.diarize ? await loadKnown() : {};
      wh = await transcribeChunks(chunks, { ...baseArgs, ...knownArgs }, onProgress);
    } else {
      const knownArgs = baseArgs.diarize && engine === "openai" ? await loadKnown() : {};
      wh = await transcribeWithWhisper(audio, { ...baseArgs, ...knownArgs });
    }
  } catch (err) {
    // If the single-shot path hit OpenAI's duration cap (our probe
    // under-estimated), fall back to the chunked path automatically.
    const msg = String(err?.message || "");
    const isDurationError = engine === "openai"
      && /1400 seconds|audio duration .*(longer|exceed)|maximum (audio )?duration/i.test(msg);
    if (isDurationError && !chunked) {
      console.warn("OpenAI duration cap hit — retrying with client-side chunking. Original error:", msg);
      try {
        onProgress({ phase: "preparing", index: 0, total: 0 });
        const chunks = await chunkAudioToWav(audio, 600, onProgress);
        const knownArgs = baseArgs.diarize ? await loadKnown() : {};
        wh = await transcribeChunks(chunks, { ...baseArgs, ...knownArgs }, onProgress);
        chunked = true;
      } catch (err2) {
        throw new TranscribeError(`Transcription failed even after attempting to chunk the audio: ${err2.message}`);
      }
    } else {
      // "Failed to fetch" usually means the server reset the connection
      // (e.g. the local Python server is unreachable); give a better hint.
      const raw = err?.message || String(err);
      const looksLikeNetwork = /failed to fetch|network ?error|load failed/i.test(raw);
      const hint = looksLikeNetwork
        ? " The browser couldn't reach the Lexees server. If you selected \"Local (CPU)\" in Settings, the Python whisper_server.py probably isn't running — start it manually, or switch the transcription engine to \"OpenAI\" in Settings."
        : "";
      throw new TranscribeError(`Transcription failed: ${raw}.${hint}`);
    }
  }
  onProgress(null);

  const text = (wh?.text || "").trim();
  if (!text) throw new TranscribeError("No speech detected in the recording. Try speaking louder or check your microphone.", "no_speech");

  // Persist the hardware actually used for diarization: the server may
  // have fallen back to CPU even if GPU was requested.
  const diarInfo = settings?.diarize && !isAssembly
    ? {
        device:         wh?.diarization_device || null,
        requested:      wh?.diarization_device_requested || (settings?.diarize_gpu ? "gpu" : "cpu"),
        fallbackReason: wh?.diarization_fallback_reason || null,
      }
    : null;

  // Surface diarization / long-audio quirks.
  let warning = "";
  if (chunked) {
    const durMin = Math.round(effectiveDuration / 60);
    warning = `Recording was ${durMin} min, past OpenAI's ${Math.round(OPENAI_LONG_AUDIO_CUTOFF / 60)}-min per-request limit. Lexees split the audio into 10-min chunks and transcribed them sequentially. The transcript is concatenated; segment timestamps are correct end-to-end.`;
  } else if (isAssembly) {
    const notes = [...(wh?.warnings || [])];
    if (settings?.diarize && !(Array.isArray(wh?.segments) && wh.segments.some((s) => s.speaker)) && notes.length === 0) {
      notes.push("AssemblyAI returned a transcript but no speaker labels. This can happen on very short or single-speaker clips.");
    }
    warning = notes.join(" ");
  } else if (settings?.diarize) {
    const hasSpeakers = Array.isArray(wh?.segments) && wh.segments.some((s) => s.speaker);
    if (wh?.diarization_error) {
      warning = `Diarization failed: ${wh.diarization_error}. The transcript is intact but has no speaker labels. Check your HF token and that you've accepted the model terms at huggingface.co/pyannote/speaker-diarization-3.1.`;
    } else if (!hasSpeakers && engine === "openai") {
      warning = "OpenAI's diarize model returned a transcript but no speaker labels. This can happen on very short clips — try a longer recording.";
    } else if (!hasSpeakers) {
      warning = "Diarization was requested but no speaker labels came back. Make sure the Python Whisper server was started with diarization support (pyannote.audio installed) and that your HF token is set.";
    } else if (diarInfo?.fallbackReason) {
      warning = `GPU diarization requested, but ran on CPU instead. ${diarInfo.fallbackReason}`;
    }
  }
  // The local engine reports when it had to fall back to a smaller model.
  if (wh?.model_note) warning = [warning, wh.model_note].filter(Boolean).join(" ");

  return { wh, text, effectiveDuration, chunked, isAssembly, diarInfo, warning };
}
