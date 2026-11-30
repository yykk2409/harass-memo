import { describe, expect, it } from "vitest";
import { normalizePcm, resolveTier } from "./asr-tiers";

describe("resolveTier", () => {
  it("picks by GPU availability", () => {
    expect(resolveTier("auto", true)).toBe("accurate");
    expect(resolveTier("auto", false)).toBe("balanced");
    expect(resolveTier("accurate", false)).toBe("balanced");
    expect(resolveTier("fast", true)).toBe("fast");
  });
});

describe("normalizePcm", () => {
  it("raises quiet speech to a usable level", () => {
    const quiet = Float32Array.from({ length: 1000 }, (_, i) => 0.1 * Math.sin(i / 5));
    const out = normalizePcm(quiet);
    expect(Math.max(...out.map(Math.abs))).toBeCloseTo(0.9, 1);
  });
  it("leaves silence and already-loud audio alone", () => {
    const silence = new Float32Array(100);
    expect(normalizePcm(silence)).toBe(silence);
    const loud = Float32Array.from({ length: 100 }, () => 0.9);
    expect(normalizePcm(loud)).toBe(loud);
  });
  it("caps the gain so noise is not blown up", () => {
    const noise = Float32Array.from({ length: 100 }, () => 0.001);
    expect(Math.max(...normalizePcm(noise))).toBeCloseTo(0.02, 2);
  });
});
