/**
 * 2台の端末の音量(dB, 50msごと)だけから「いつ誰が話したか」を推定する。
 *
 *  1. 端末ごとに、ゆっくり動く雑音の床を引いて「床からの高さ(snr)」にする
 *  2. 声が出ているフレームで d = snrA - snrB を取り、1次元の2-meansで
 *     「Aが話すときのd」「Bが話すときのd」の中心を自分で学習する
 *     (マイク感度の差や机の配置は、この中心のずれとして吸収される)
 *  3. 4状態(無音/A/B/重なり)のViterbiで、フレームごとの判定を時間方向になめす
 *  4. 短すぎる区間を落とし、近い同一話者の区間をつなぐ
 *
 * 声の特徴は見ない。端末が各人の手元にあることが前提。
 */

export const FRAME_MS = 50;

export type State = "S" | "A" | "B" | "O"; // 無音 / A / B / 重なり
const STATES: State[] = ["S", "A", "B", "O"];

export interface Segment {
  who: "A" | "B" | "O";
  startMs: number;
  endMs: number;
}

export interface Diarization {
  segments: Segment[];
  /** 2人の差が小さく、分離が当てにならないとき false */
  separable: boolean;
  /** 学習した d の中心(dB)。A が話すとき / B が話すとき */
  centers: { a: number; b: number };
  frames: number;
}

export interface Params {
  floorBlockFrames: number; // 床を測るブロック長
  floorQuantile: number;
  minActiveDb: number;
  minSegmentMs: number;
  mergeGapMs: number;
  switchCost: number;
}

export const DEFAULT_PARAMS: Params = {
  floorBlockFrames: 600, // 30秒
  floorQuantile: 0.1,
  minActiveDb: 6,
  minSegmentMs: 300,
  mergeGapMs: 400,
  switchCost: 4,
};

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[i];
}

/** 区間ごとの低い分位点を床とし、区間の中心で線形補間する。NaN は無視。 */
export function noiseFloor(db: number[], p: Params = DEFAULT_PARAMS): number[] {
  const n = db.length;
  const out = new Array<number>(n).fill(0);
  if (n === 0) return out;
  const centers: number[] = [];
  const values: number[] = [];
  for (let s = 0; s < n; s += p.floorBlockFrames) {
    const block = db.slice(s, s + p.floorBlockFrames).filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
    if (block.length === 0) continue;
    centers.push(s + Math.min(p.floorBlockFrames, n - s) / 2);
    values.push(quantile(block, p.floorQuantile));
  }
  if (centers.length === 0) return out;
  let k = 0;
  for (let i = 0; i < n; i++) {
    while (k < centers.length - 1 && centers[k + 1] <= i) k++;
    if (i <= centers[0]) out[i] = values[0];
    else if (k >= centers.length - 1) out[i] = values[values.length - 1];
    else {
      const t = (i - centers[k]) / (centers[k + 1] - centers[k]);
      out[i] = values[k] + (values[k + 1] - values[k]) * t;
    }
  }
  return out;
}

/** 1次元2-means。小さい側と大きい側の中心を返す。 */
export function twoMeans(xs: number[]): { lo: number; hi: number } | null {
  if (xs.length < 20) return null;
  const s = [...xs].sort((a, b) => a - b);
  let lo = quantile(s, 0.1);
  let hi = quantile(s, 0.9);
  if (hi - lo < 1e-6) return null;
  for (let it = 0; it < 20; it++) {
    const mid = (lo + hi) / 2;
    let ls = 0, ln = 0, hs = 0, hn = 0;
    for (const x of xs) {
      if (x < mid) { ls += x; ln++; } else { hs += x; hn++; }
    }
    if (ln === 0 || hn === 0) break;
    const nl = ls / ln, nh = hs / hn;
    if (Math.abs(nl - lo) + Math.abs(nh - hi) < 1e-4) { lo = nl; hi = nh; break; }
    lo = nl; hi = nh;
  }
  return { lo, hi };
}

export function diarize(a: number[], b: number[], params: Partial<Params> = {}): Diarization {
  const p = { ...DEFAULT_PARAMS, ...params };
  const n = Math.min(a.length, b.length);
  const empty: Diarization = { segments: [], separable: false, centers: { a: 0, b: 0 }, frames: n };
  if (n === 0) return empty;

  const fa = noiseFloor(a.slice(0, n), p);
  const fb = noiseFloor(b.slice(0, n), p);
  const sa = new Array<number>(n), sb = new Array<number>(n);
  const missing = new Array<boolean>(n);
  for (let i = 0; i < n; i++) {
    missing[i] = !Number.isFinite(a[i]) || !Number.isFinite(b[i]);
    sa[i] = missing[i] ? 0 : Math.max(0, a[i] - fa[i]);
    sb[i] = missing[i] ? 0 : Math.max(0, b[i] - fb[i]);
  }

  // 声が出ているとみなす高さ: 最低 minActiveDb、または、その端末のふだんの大きさの25%
  const thr = (s: number[]) => {
    const v = s.filter((x) => x > 0).sort((x, y) => x - y);
    return Math.max(p.minActiveDb, 0.25 * quantile(v, 0.95));
  };
  const ta = thr(sa), tb = thr(sb);

  const ds: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!missing[i] && (sa[i] > ta || sb[i] > tb)) ds.push(sa[i] - sb[i]);
  }
  const km = twoMeans(ds);
  if (!km) return { ...empty, centers: { a: 0, b: 0 } };
  const cB = km.lo, cA = km.hi;
  const mid = (cA + cB) / 2;
  const half = (cA - cB) / 2;
  const separable = half >= 3; // 端末間の差が3dB未満なら当てにならない
  const sigma = Math.max(half / 1.5, 2);

  // --- Viterbi ---
  const emit = (i: number, st: State): number => {
    if (missing[i]) return st === "S" ? 0 : -3;
    const aOn = sa[i] > ta, bOn = sb[i] > tb;
    const d = sa[i] - sb[i];
    const z = (c: number) => -((d - c) * (d - c)) / (2 * sigma * sigma);
    switch (st) {
      case "S": return aOn || bOn ? -(Math.max(sa[i] - ta, sb[i] - tb, 0) + 1) / 3 : 0;
      case "A": return (aOn ? 0 : -2) + z(cA);
      case "B": return (bOn ? 0 : -2) + z(cB);
      case "O": return (aOn && bOn ? 0 : -3) + z(mid) - 0.5;
    }
  };
  const trans = (from: State, to: State): number => {
    if (from === to) return 0;
    if (from === "S" || to === "S") return -p.switchCost / 2;
    return -p.switchCost;
  };

  const back = new Uint8Array(n * 4);
  let score = [emit(0, "S"), emit(0, "A"), emit(0, "B"), emit(0, "O")];
  for (let i = 1; i < n; i++) {
    const next = [0, 0, 0, 0];
    for (let j = 0; j < 4; j++) {
      let best = -Infinity, arg = 0;
      for (let k = 0; k < 4; k++) {
        const v = score[k] + trans(STATES[k], STATES[j]);
        if (v > best) { best = v; arg = k; }
      }
      back[i * 4 + j] = arg;
      next[j] = best + emit(i, STATES[j]);
    }
    score = next;
  }
  const path = new Uint8Array(n);
  let cur = score.indexOf(Math.max(...score));
  for (let i = n - 1; i >= 0; i--) {
    path[i] = cur;
    cur = back[i * 4 + cur];
  }

  const segments = toSegments(path, p);
  return { segments, separable, centers: { a: cA, b: cB }, frames: n };
}

function toSegments(path: Uint8Array, p: Params): Segment[] {
  const raw: Segment[] = [];
  let start = 0;
  for (let i = 1; i <= path.length; i++) {
    if (i === path.length || path[i] !== path[start]) {
      const st = STATES[path[start]];
      if (st !== "S") raw.push({ who: st, startMs: start * FRAME_MS, endMs: i * FRAME_MS });
      start = i;
    }
  }
  // 近い同一話者をつなぐ
  const merged: Segment[] = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    if (last && last.who === s.who && s.startMs - last.endMs <= p.mergeGapMs) last.endMs = s.endMs;
    else merged.push({ ...s });
  }
  // 短い区間を落とす
  const kept = merged.filter((s) => s.endMs - s.startMs >= p.minSegmentMs);
  // 落としたあとでもう一度つなぐ
  const out: Segment[] = [];
  for (const s of kept) {
    const last = out[out.length - 1];
    if (last && last.who === s.who && s.startMs - last.endMs <= p.mergeGapMs) last.endMs = s.endMs;
    else out.push({ ...s });
  }
  return out;
}

export interface Stats {
  totalMs: number;
  aMs: number;
  bMs: number;
  overlapMs: number;
  /** AとBが交代した回数(無音をはさんでも数える) */
  turns: number;
}

export function summarize(d: Diarization): Stats {
  let aMs = 0, bMs = 0, overlapMs = 0, turns = 0;
  let prev: "A" | "B" | null = null;
  for (const s of d.segments) {
    const len = s.endMs - s.startMs;
    if (s.who === "A") aMs += len;
    else if (s.who === "B") bMs += len;
    else overlapMs += len;
    if (s.who !== "O") {
      if (prev && prev !== s.who) turns++;
      prev = s.who;
    }
  }
  return { totalMs: d.frames * FRAME_MS, aMs, bMs, overlapMs, turns };
}
