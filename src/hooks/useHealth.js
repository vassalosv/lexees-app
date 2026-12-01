import { useCallback, useEffect, useState } from "react";

// Polls /api/whisper/health. 503 (sidecar not listening) still returns JSON
// ({reachable:false}), so this never throws; `health` is null until the first
// answer. Used by the nav status chip and Settings > Models.
export function useHealth(intervalMs = 30000) {
  const [health, setHealth] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/whisper/health");
      const j = await r.json().catch(() => ({}));
      setHealth({ reachable: Boolean(j.reachable ?? r.ok), ...j });
    } catch {
      setHealth({ reachable: false });
    }
  }, []);

  useEffect(() => {
    refresh();
    if (!intervalMs) return undefined;
    const id = setInterval(refresh, intervalMs);
    return () => clearInterval(id);
  }, [refresh, intervalMs]);

  return { health, refresh };
}
