import type { AsrChoice } from "./asr-tiers";

export interface Settings {
  model: string;
  /** 文字起こしの精度(モデルの大きさ) */
  asr: AsrChoice;
  /** 自分が気をつけたい言い回し。自分の発言(文字起こし)の中だけで数える */
  watchPhrases: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  model: "mlx-community/Qwen3.5-9B-4bit",
  asr: "auto",
  watchPhrases: [],
};

/** メモ1件。面談を記録したもの(文字起こし付き)も、手書きだけのもの(durationMs=0)も同じ形 */
export interface MeetingRecord {
  id: string;
  createdAt: string;
  title: string;
  who: string; // 任意。集計には使わない
  durationMs: number;
  labels: { A: string; B: string };
  segments: { who: "A" | "B" | "O"; startMs: number; endMs: number }[];
  separable: boolean;
  stats: { totalMs: number; aMs: number; bMs: number; overlapMs: number; turns: number };
  note: string;
  transcript?: { side: "A" | "B"; startMs: number; endMs?: number; text: string; overlap: boolean }[];
  /** センサー(GSR・心拍)と連携した記録。harass-buster のセッションの印 */
  sensor?: { sessionId: string; startUnixMs: number };
}
