import type { MeetingRecord } from "@/lib/types";

const t = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

export function Transcript({ lines, labels }: { lines: NonNullable<MeetingRecord["transcript"]>; labels: { A: string; B: string } }) {
  return (
    <div className="lines">
      {lines.map((l, i) => (
        <p key={i} className={`line ${l.side === "A" ? "a" : "b"}`}>
          <span className="who">{t(l.startMs)}　{labels[l.side]}{l.overlap ? "（重なり）" : ""}</span>
          {l.text}
        </p>
      ))}
    </div>
  );
}
