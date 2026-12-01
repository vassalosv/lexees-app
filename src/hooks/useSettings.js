import { useCallback, useEffect, useState } from "react";

// --- Settings hook ---
// Reads /api/settings on mount, provides update() that persists via POST and
// merges the server's returned publicView back into local state.
export function useSettings() {
  const [settings, setSettings] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((s) => { setSettings(s); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, []);

  const update = useCallback(async (patch) => {
    const r = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!r.ok) {
      // Surface the server's validation message ({ error: { message } }).
      const body = await r.json().catch(() => null);
      throw new Error(body?.error?.message || `settings ${r.status}`);
    }
    const next = await r.json();
    setSettings(next);
    return next;
  }, []);

  return { settings, loaded, update };
}
