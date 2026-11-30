import { describe, expect, it } from "vitest";
import { DEFAULT_PRESENCE_CFG, decide, newPresence, recordMotion, type PresenceCfg } from "./presence";

const cfg = (o: Partial<PresenceCfg>): PresenceCfg => ({ ...DEFAULT_PRESENCE_CFG, ...o });
const motions = (n: number, from = 0, step = 5000, c = cfg({})) => {
  let s = newPresence();
  for (let i = 0; i < n; i++) s = recordMotion(s, from + i * step, c);
  return s;
};

describe("decide", () => {
  it("manual never does anything", () => {
    const c = cfg({ mode: "manual", consented: true });
    expect(decide(motions(10, 0, 1000, c), false, 10000, c)).toBe("none");
  });
  it("waits for enough motion events", () => {
    const c = cfg({ mode: "auto", consented: true });
    expect(decide(motions(2, 0, 1000, c), false, 3000, c)).toBe("none");
    expect(decide(motions(3, 0, 1000, c), false, 3000, c)).toBe("start");
  });
  it("ignores old motions outside the window", () => {
    const c = cfg({ mode: "auto", consented: true, windowSec: 10 });
    expect(decide(motions(3, 0, 1000, c), false, 60000, c)).toBe("none");
  });
  it("auto without consent only asks (never starts by itself)", () => {
    const c = cfg({ mode: "auto", consented: false });
    expect(decide(motions(3, 0, 1000, c), false, 3000, c)).toBe("ask");
  });
  it("confirm mode asks, and does not ask twice while pending or after declining", () => {
    const c = cfg({ mode: "confirm" });
    const s = motions(3, 0, 1000, c);
    expect(decide(s, false, 3000, c)).toBe("ask");
    expect(decide({ ...s, pending: true }, false, 3000, c)).toBe("none");
    expect(decide({ ...s, declinedUntil: 100000 }, false, 3000, c)).toBe("none");
    // 聞き直さない時間が過ぎたあと、新しく動きがあれば、また聞く
    const later = { ...motions(3, 198000, 1000, c), declinedUntil: 100000 };
    expect(decide(later, false, 200000, c)).toBe("ask");
  });
  it("stops only what it started itself, after the quiet time", () => {
    const c = cfg({ mode: "auto", consented: true, stopAfterSec: 120 });
    const s = { ...motions(3, 0, 1000, c), autoStarted: true };
    expect(decide(s, true, 100_000, c)).toBe("none");
    expect(decide(s, true, 130_000, c)).toBe("stop");
    // 手で始めた記録は、勝手に終えない
    expect(decide({ ...s, autoStarted: false }, true, 999_999, c)).toBe("none");
  });
});
