// Language hint + decoding prompt for local Whisper, shared by the batch
// transcription pipeline and the live captions.

// Mixed Greek/English: let Whisper auto-detect, primed with both languages.
export const EL_EN_PROMPT = "Greek and English meeting. Συνάντηση στα Ελληνικά και Αγγλικά.";
// Greek-only: a short, correctly punctuated Greek sentence steers Whisper toward
// proper polytonic-free Greek spelling, accents and punctuation.
export const EL_PROMPT = "Καλημέρα σας. Ξεκινάμε τη σύσκεψη με τα θέματα της ημέρας.";

// English / Greek pin the language; mixed el-en auto-detects with a bilingual prompt.
export function whisperLanguageFor(runLang) {
  return {
    languageHint: runLang === "en-US" ? "en" : runLang === "el-en" ? undefined : "el",
    initialPrompt: runLang === "el-en" ? EL_EN_PROMPT : runLang === "el-GR" ? EL_PROMPT : undefined,
  };
}
