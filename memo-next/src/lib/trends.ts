import type { MeetingRecord } from "./types";

export interface MonthRow {
  month: string; // YYYY-MM
  notes: number;
  recorded: number;
  /** 記録したもののうち、自分(A)が話していた割合 0..1。記録が無い月は null */
  selfShare: number | null;
}

export interface Trends {
  total: number;
  recorded: number;
  recordedMs: number;
  months: MonthRow[];
  /** 気をつけたい言い回しごとの、自分の発言に出てきた回数(月別) */
  phrases: { phrase: string; total: number; byMonth: Record<string, number> }[];
}

function countOccurrences(text: string, phrase: string): number {
  if (!phrase) return 0;
  let n = 0;
  let i = text.indexOf(phrase);
  while (i !== -1) {
    n += 1;
    i = text.indexOf(phrase, i + phrase.length);
  }
  return n;
}

export const monthOf = (m: MeetingRecord) => m.createdAt.slice(0, 7);

/**
 * 自分のメモだけを数える。点数・順位・他人との比較は作らない。
 * 相手(who)では集計しない。言い回しは、自分の発言(文字起こしのA側)だけで数える。
 */
export function computeTrends(notes: MeetingRecord[], watchPhrases: string[]): Trends {
  const phrases = watchPhrases
    .map((p) => p.trim())
    .filter(Boolean)
    .map((phrase) => ({ phrase, total: 0, byMonth: {} as Record<string, number> }));
  const rows = new Map<string, { notes: number; recorded: number; a: number; all: number }>();
  let recorded = 0, recordedMs = 0;

  for (const n of notes) {
    const month = monthOf(n);
    const r = rows.get(month) ?? { notes: 0, recorded: 0, a: 0, all: 0 };
    r.notes += 1;
    if (n.durationMs > 0) {
      r.recorded += 1;
      recorded += 1;
      recordedMs += n.durationMs;
      const talk = n.stats.aMs + n.stats.bMs + n.stats.overlapMs;
      r.a += n.stats.aMs;
      r.all += talk;
    }
    rows.set(month, r);
    for (const l of n.transcript ?? []) {
      if (l.side !== "A") continue;
      for (const p of phrases) {
        const c = countOccurrences(l.text, p.phrase);
        if (c > 0) {
          p.total += c;
          p.byMonth[month] = (p.byMonth[month] ?? 0) + c;
        }
      }
    }
  }
  const months = [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, r]) => ({ month, notes: r.notes, recorded: r.recorded, selfShare: r.all > 0 ? r.a / r.all : null }));
  return { total: notes.length, recorded, recordedMs, months, phrases };
}
