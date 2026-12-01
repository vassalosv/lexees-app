import { createContext, useCallback, useContext } from "react";
import { t } from "../lib/i18n.js";

// UI language ("en" | "el") for interface strings. Meeting language
// (LANGS codes) is separate and only drives transcription/summary output.
export const UiLangContext = createContext("en");

export const UI_LANG_KEY = "lexees-ui-lang";

export function readUiLang() {
  try {
    const v = localStorage.getItem(UI_LANG_KEY);
    if (v === "en" || v === "el") return v;
  } catch { /* storage unavailable */ }
  return "en";
}

// Returns tr(key, vars?) bound to the current UI language.
export function useT() {
  const ui = useContext(UiLangContext);
  return useCallback((key, vars) => t(key, ui, vars), [ui]);
}
