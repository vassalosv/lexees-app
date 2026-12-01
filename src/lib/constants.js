export const API_ENDPOINT = "/api/claude";
export const HISTORY_KEY = "lexees-history";
export const FOLDERS_KEY = "lexees-folders";
export const MAX_HISTORY = 100;
// Local LLM context window when settings.llm_n_ctx is unset (matches the
// server default in settings.js).
export const DEFAULT_LLM_N_CTX = 16384;

// Embedded at build time by Vite's `define` config (see vite.config.js).
// Falls back to "dev" when the define is absent (tests, tools without Vite).
export const APP_VERSION = (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev");

export const LANGS = [
  { code: "en-US", label: "English", flag: "🇬🇧" },
  { code: "el-GR", label: "Ελληνικά", flag: "🇬🇷" },
  { code: "el-en", label: "Greek + English", flag: "🇬🇷🇬🇧" },
];

// Consistent ordering used for building quote IDs. These are the AI-feature
// sections, excluding the top-level plain-text "summary" which is rendered on its own.
export const SECTION_KEYS = ["key_points", "issues", "decisions", "next_steps"];
export const SECTION_COLORS = {
  key_points: "#60a5fa",  // blue
  issues:     "#e85d26",  // orange (red-ish)
  decisions:  "#4ade80",  // green
  next_steps: "#fbbf24",  // yellow
};

// Max attachment size: 8 MB (base64 -> ~10.7 MB stored)
export const MAX_ATTACH_BYTES = 8 * 1024 * 1024;

// Stable palette for speaker labels; colors are recycled if >7 speakers appear.
export const SPEAKER_COLORS = ["#60a5fa", "#e85d26", "#4ade80", "#fbbf24", "#c084fc", "#f472b6", "#22d3ee"];
