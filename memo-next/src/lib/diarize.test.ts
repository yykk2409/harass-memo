import { describe, expect, it } from "vitest";
import { clockOffset, refineLag, shift, toGrid } from "./align";
import { FRAME_MS, diarize, noiseFloor, summarize, twoMeans } from "./diarize";

// 決定的な疑似乱数
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
}

type Plan = { who: "S" | "A" | "B" | "O"; sec: number }[];

/** 計画から2台のdB列を作る。own: 自分の端末で聞こえる声の高さ、cross: 相手の端末に回り込む高さ */
function synth(plan: Plan, opt: { gainA?: number; gainB?: number; own?: number; cross?: number; seed?: number } = {}) {
  const { gainA = 0, gainB = 0, own = 30, cross = 14, seed = 1 } = opt;
  const r = rng(seed);
  const a: number[] = [], b: number[] = [];
  for (const { who, sec } of plan) {
    for (let i = 0; i < (sec * 1000) / FRAME_MS; i++) {
      const noiseA = -60 + r() * 2 + gainA, noiseB = -58 + r() * 2 + gainB;
      const va = who === "A" ? noiseA + own : who === "B" ? noiseA + cross : who === "O" ? noiseA + own - 3 : noiseA;
      const vb = who === "B" ? noiseB + own : who === "A" ? noiseB + cross : who === "O" ? noiseB + own - 3 : noiseB;
      a.push(va + r() * 3); b.push(vb + r() * 3);
    }
  }
  return { a, b };
}

const dialogue: Plan = [
  { who: "S", sec: 3 }, { who: "A", sec: 6 }, { who: "S", sec: 1 }, { who: "B", sec: 5 },
  { who: "S", sec: 2 }, { who: "A", sec: 4 }, { who: "B", sec: 7 }, { who: "S", sec: 2 },
];

/** 計画と推定のフレーム単位の一致率(無音も含む) */
function accuracy(plan: Plan, segs: { who: string; startMs: number; endMs: number }[]) {
  const truth: string[] = [];
  plan.forEach((p) => truth.push(...new Array((p.sec * 1000) / FRAME_MS).fill(p.who)));
  const est = new Array(truth.length).fill("S");
  for (const s of segs) for (let i = s.startMs / FRAME_MS; i < s.endMs / FRAME_MS && i < est.length; i++) est[i] = s.who;
  return truth.filter((t, i) => t === est[i]).length / truth.length;
}

describe("diarize", () => {
  it("separates two speakers by comparing the two devices", () => {
    const { a, b } = synth(dialogue);
    const d = diarize(a, b);
    expect(d.separable).toBe(true);
    expect(accuracy(dialogue, d.segments)).toBeGreaterThan(0.93);
    expect(summarize(d).turns).toBeGreaterThanOrEqual(3);
  });

  it("absorbs a big mic-gain difference between the devices", () => {
    const { a, b } = synth(dialogue, { gainA: 0, gainB: 9 });
    expect(accuracy(dialogue, diarize(a, b).segments)).toBeGreaterThan(0.9);
  });

  it("marks overlapping speech as overlap", () => {
    const plan: Plan = [{ who: "S", sec: 2 }, { who: "A", sec: 5 }, { who: "O", sec: 3 }, { who: "B", sec: 5 }, { who: "A", sec: 5 }, { who: "B", sec: 5 }, { who: "S", sec: 2 }];
    const { a, b } = synth(plan, { seed: 3 });
    const st = summarize(diarize(a, b));
    expect(st.overlapMs).toBeGreaterThan(1500);
    expect(st.overlapMs).toBeLessThan(4500);
  });

  it("says not separable when both devices hear the same thing", () => {
    const { a, b } = synth(dialogue, { own: 30, cross: 29 });
    expect(diarize(a, b).separable).toBe(false);
  });

  it("returns nothing for silence", () => {
    const { a, b } = synth([{ who: "S", sec: 20 }]);
    expect(diarize(a, b).segments).toEqual([]);
    expect(diarize([], []).segments).toEqual([]);
  });

  it("drops very short blips", () => {
    const plan: Plan = [{ who: "S", sec: 3 }, { who: "A", sec: 5 }, { who: "S", sec: 3 }, { who: "B", sec: 0.1 }, { who: "S", sec: 3 }, { who: "B", sec: 5 }, { who: "A", sec: 3 }];
    const { a, b } = synth(plan, { seed: 5 });
    const segs = diarize(a, b).segments;
    expect(segs.every((s) => s.endMs - s.startMs >= 300)).toBe(true);
  });
});

describe("helpers", () => {
  it("noiseFloor follows slow drift", () => {
    const x = Array.from({ length: 1200 }, (_, i) => -60 + (i / 1200) * 10);
    const f = noiseFloor(x);
    expect(f[0]).toBeLessThan(f[1199]);
  });
  it("twoMeans needs enough data", () => {
    expect(twoMeans([1, 2, 3])).toBeNull();
    const k = twoMeans([...Array(30).fill(10), ...Array(30).fill(-10)]);
    expect(k!.hi).toBeCloseTo(10);
    expect(k!.lo).toBeCloseTo(-10);
  });
  it("clockOffset picks the least-delayed arrival", () => {
    const o = clockOffset([
      { localMs: 1000, db: [0, 0], arrivedMs: 5000 + 1050 },
      { localMs: 2000, db: [0, 0], arrivedMs: 5000 + 2050 + 80 },
    ]);
    expect(o).toBe(5000);
  });
  it("toGrid places frames by common clock", () => {
    const g = toGrid([{ localMs: 100, db: [1, 2], arrivedMs: 0 }], 0, 100, 4);
    expect(g).toEqual([1, 2, NaN, NaN]);
  });
  it("refineLag finds the shift", () => {
    const r = rng(9);
    const x = Array.from({ length: 400 }, () => r() * 20);
    const y = shift(x, 5);
    expect(refineLag(x, y).lag).toBe(-5);
  });
});
