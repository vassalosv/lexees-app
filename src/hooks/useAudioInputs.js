import { useCallback, useEffect, useState } from "react";

// --- Audio input device enumeration ---
// Returns the list of selectable mics. Browsers only reveal human-readable
// device `label` fields after at least one mic permission grant, so the first
// enumerate call may return empty labels. We expose `needsPermission` so the
// UI can surface a "Click to name devices" affordance that triggers a
// throwaway getUserMedia() grant to populate labels.
export function useAudioInputs() {
  const [devices, setDevices] = useState([]);
  const [needsPermission, setNeedsPermission] = useState(false);

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const ins = all.filter((d) => d.kind === "audioinput");
      setDevices(ins);
      setNeedsPermission(ins.length > 0 && ins.every((d) => !d.label));
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onChange = () => refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
  }, [refresh]);

  // One-shot permission grant so the browser reveals real device labels.
  const grantAndRefresh = useCallback(async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
    } catch {
      /* user denied — leave labels blank */
    }
    await refresh();
  }, [refresh]);

  return { devices, needsPermission, refresh, grantAndRefresh };
}
