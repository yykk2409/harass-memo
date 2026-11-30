import { describe, expect, it } from "vitest";
import { SAMPLE_RATE, Segmenter } from "./vad";

const CH = 2048;
const chunk = (amp: number) => Float32Array.from({ length: CH }, (_, i) => amp * Math.sin(i / 3));
const dur = (CH / SAMPLE_RATE) * 1000;

function run(plan: [number, number][], seg = new Segmenter()) {
  const out = [];
  let t = 1000;
  for (const [amp, n] of plan) for (let i = 0; i < n; i++) { t += dur; out.push(...seg.feed(chunk(amp), t)); }
  return { out, seg };
}

describe("Segmenter", () => {
  it("cuts one utterance after silence", () => {
    const { out } = run([[0.0005, 30], [0.2, 20], [0.0005, 15]]);
    expect(out).toHaveLength(1);
    const ms = out[0].endMs - out[0].startMs;
    expect(ms).toBeGreaterThan(20 * dur);
    expect(ms).toBeLessThan(35 * dur);
    expect(out[0].pcm.length).toBeGreaterThan(20 * CH);
  });
  it("keeps short pauses inside one utterance", () => {
    const { out } = run([[0.0005, 30], [0.2, 10], [0.0005, 3], [0.2, 10], [0.0005, 15]]);
    expect(out).toHaveLength(1);
  });
  it("splits two utterances", () => {
    const { out } = run([[0.0005, 30], [0.2, 10], [0.0005, 15], [0.2, 10], [0.0005, 15]]);
    expect(out).toHaveLength(2);
  });
  it("ignores clicks shorter than the minimum", () => {
    const { out } = run([[0.0005, 30], [0.2, 1], [0.0005, 20]]);
    expect(out).toHaveLength(0);
  });
  it("force-cuts very long speech and flushes the rest", () => {
    const { out, seg } = run([[0.0005, 30], [0.2, 200]]);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(seg.flush().length + out.length).toBeGreaterThanOrEqual(2);
  });
  it("emits nothing for silence", () => {
    const { out, seg } = run([[0.0005, 100]]);
    expect(out).toEqual([]);
    expect(seg.flush()).toEqual([]);
  });
});
