import { describe, expect, it } from "vitest";
import { computeTrends } from "./trends";
import { resolveLlmUrl } from "./llm-guard";
import type { MeetingRecord } from "./types";

const stats = { totalMs: 100000, aMs: 30000, bMs: 50000, overlapMs: 0, turns: 4 };
const base: MeetingRecord = { id: "1", createdAt: "2026-11-02T10:00:00Z", title: "", who: "A", labels: { A: "自分", B: "相手" }, durationMs: 100000, segments: [], separable: true, stats, note: "", transcript: [] };

describe("computeTrends", () => {
  it("counts notes, recordings and months", () => {
    const t = computeTrends(
      [
        { ...base, transcript: [{ side: "A", startMs: 0, text: "普通は分かるよね。普通は。", overlap: false }, { side: "B", startMs: 1, text: "普通は", overlap: false }] },
        { ...base, id: "2", createdAt: "2026-12-01T10:00:00Z", durationMs: 0, note: "手書き" },
      ],
      ["普通は"],
    );
    expect(t.total).toBe(2);
    expect(t.recorded).toBe(1);
    expect(t.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
    expect(t.months[0].selfShare).toBeCloseTo(0.375);
    expect(t.months[1].selfShare).toBeNull();
    // 自分(A)の発言だけを数える
    expect(t.phrases[0].total).toBe(2);
  });
  it("has no per-person aggregation", () => {
    expect(Object.keys(computeTrends([base], []))).not.toContain("byWho");
  });
});

describe("resolveLlmUrl", () => {
  it("accepts loopback only", () => {
    expect(resolveLlmUrl(undefined).hostname).toBe("127.0.0.1");
    expect(resolveLlmUrl("http://localhost:52415").hostname).toBe("localhost");
    expect(() => resolveLlmUrl("http://192.168.0.5:52415")).toThrow();
    expect(() => resolveLlmUrl("https://example.com")).toThrow();
    expect(() => resolveLlmUrl("file:///etc/passwd")).toThrow();
  });
});
