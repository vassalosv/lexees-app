import { useEffect, useState } from "react";

// --- Waveform --- decorative animated bars while recording.
export default function LiveWaveform({ isRecording, isPaused }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (isRecording && !isPaused) {
      const id = setInterval(() => setTick((t) => t + 1), 130);
      return () => clearInterval(id);
    }
  }, [isRecording, isPaused]);
  return (
    <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: 2, height: 48, justifyContent: "center" }}>
      {Array.from({ length: 36 }).map((_, i) => {
        const active = isRecording && !isPaused;
        return (
          <div key={i} style={{
            width: 3, borderRadius: 2,
            height: active ? 8 + Math.random() * 36 : 6,
            background: active ? `hsl(${200 + i * 1.5}, 70%, ${58 + Math.sin(i) * 12}%)` : "var(--track)",
            transition: active ? "height 0.12s ease" : "height 0.4s ease",
          }} />
        );
      })}
    </div>
  );
}
