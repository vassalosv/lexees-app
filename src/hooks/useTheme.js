import { useCallback, useEffect, useRef, useState } from "react";

export const THEME_KEY = "lexees-theme";
const THEMES = ["dark", "light", "system"];

function readLocal() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (THEMES.includes(t)) return t;
  } catch { /* storage unavailable */ }
  return null;
}

const systemTheme = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";

// Theme preference: "dark" | "light" | "system". localStorage is the fast
// path (read before first paint by index.html); settings.theme is the durable
// copy, because packaged Electron can serve the UI from a different origin
// (port) between launches, which resets localStorage. When localStorage is
// empty the stored setting wins.
export function useTheme(settings, updateSettings) {
  const [theme, setThemeState] = useState(() => readLocal() || "dark");
  const [resolved, setResolved] = useState(() => (theme === "system" ? systemTheme() : theme));
  const adopted = useRef(Boolean(readLocal()));

  useEffect(() => {
    if (adopted.current || !settings) return;
    adopted.current = true;
    if (THEMES.includes(settings.theme)) setThemeState(settings.theme);
  }, [settings]);

  useEffect(() => {
    const apply = () => {
      const r = theme === "system" ? systemTheme() : theme;
      setResolved(r);
      document.documentElement.dataset.theme = r;
    };
    apply();
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* quota */ }
    if (theme !== "system" || !window.matchMedia) return undefined;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, [theme]);

  const setTheme = useCallback((t) => {
    if (!THEMES.includes(t)) return;
    adopted.current = true;
    setThemeState(t);
    updateSettings?.({ theme: t }).catch(() => { /* localStorage still holds it */ });
  }, [updateSettings]);

  const cycleTheme = useCallback(() => {
    setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]);
  }, [theme, setTheme]);

  return { theme, resolved, setTheme, cycleTheme };
}
