import type { MeetingRecord } from "@/lib/types";

export function Timeline({ m, compact }: { m: Pick<MeetingRecord, "segments" | "durationMs" | "labels">; compact?: boolean }) {
  const total = Math.max(1, m.durationMs);
  const bar = (who: "A" | "B" | "O", cls: string) => (
    <div className={`tl ${cls}`} style={compact ? { height: 8, margin: "3px 0" } : undefined}>
      {m.segments.filter((s) => s.who === who).map((s, i) => (
        <i key={i} style={{ left: `${(s.startMs / total) * 100}%`, width: `${Math.max(0.3, ((s.endMs - s.startMs) / total) * 100)}%` }} />
      ))}
    </div>
  );
  if (compact) return <div>{bar("A", "a")}{bar("B", "b")}</div>;
  return (
    <div>
      <div className="tl-label">{m.labels.A}</div>{bar("A", "a")}
      <div className="tl-label">{m.labels.B}</div>{bar("B", "b")}
      <div className="tl-label">重なり</div>{bar("O", "o")}
    </div>
  );
}

export const mmss = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}分${String(s % 60).padStart(2, "0")}秒`;
};
