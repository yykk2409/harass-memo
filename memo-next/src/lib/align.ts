import { FRAME_MS } from "./diarize";

/**
 * 2台のフレーム列を、共通の時計(サーバー時刻)の50msの格子に並べ直す。
 * 各端末は「自分の時計でのフレーム時刻」を送る。端末の時計とサーバーの時計の差は、
 * 到着時刻 − 端末時刻 の最小値(=遅延が最も小さかった到着)で推定する。
 */
export interface Chunk {
  /** 先頭フレームの端末時刻(ms) */
  localMs: number;
  db: number[];
  /** サーバーが受け取った時刻(ms) */
  arrivedMs: number;
}

export function clockOffset(chunks: Chunk[]): number {
  let best = Infinity;
  for (const c of chunks) {
    const lastFrameLocal = c.localMs + (c.db.length - 1) * FRAME_MS;
    best = Math.min(best, c.arrivedMs - lastFrameLocal);
  }
  return Number.isFinite(best) ? best : 0;
}

export function toGrid(chunks: Chunk[], offset: number, originMs: number, frames: number): number[] {
  const grid = new Array<number>(frames).fill(NaN);
  for (const c of chunks) {
    c.db.forEach((v, i) => {
      const t = c.localMs + i * FRAME_MS + offset - originMs;
      const idx = Math.round(t / FRAME_MS);
      if (idx >= 0 && idx < frames) grid[idx] = v;
    });
  }
  return grid;
}

/** 音量の形の相関で、残っている時間ずれ(フレーム数)を探す。b を lag だけ遅らせると合う、の lag。 */
export function refineLag(a: number[], b: number[], maxLag = 12): { lag: number; score: number } {
  const norm = (x: number[]) => {
    const v = x.map((y) => (Number.isFinite(y) ? y : 0));
    const m = v.reduce((s, y) => s + y, 0) / Math.max(1, v.length);
    const c = v.map((y) => y - m);
    const sd = Math.sqrt(c.reduce((s, y) => s + y * y, 0) / Math.max(1, c.length)) || 1;
    return c.map((y) => y / sd);
  };
  const na = norm(a), nb = norm(b);
  let best = { lag: 0, score: -Infinity };
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0, cnt = 0;
    for (let i = 0; i < na.length; i++) {
      const j = i - lag;
      if (j < 0 || j >= nb.length) continue;
      s += na[i] * nb[j];
      cnt++;
    }
    const sc = cnt ? s / cnt : -Infinity;
    if (sc > best.score) best = { lag, score: sc };
  }
  return best;
}

export function shift(x: number[], lag: number): number[] {
  const out = new Array<number>(x.length).fill(NaN);
  for (let i = 0; i < x.length; i++) {
    const j = i - lag;
    if (j >= 0 && j < x.length) out[i] = x[j];
  }
  return out;
}
