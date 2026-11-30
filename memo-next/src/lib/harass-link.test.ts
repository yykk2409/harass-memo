import { describe, expect, it } from "vitest";
import { ownScenes, ownWords, rolesFor, toImportSegments } from "./harass-link";
import { resolveHarassUrl } from "./llm-guard";

describe("toImportSegments", () => {
  it("センサーのセッションが遅れて始まったぶん、時間をずらす", () => {
    // 部屋は 10:00:00.000、センサーのセッションは 2秒後に開始
    const segs = toImportSegments(
      [{ side: "B", startMs: 5000, endMs: 8000, text: "なんで報告しなかったの", overlap: false }, { side: "A", startMs: 9000, text: "すみません", overlap: false }],
      1_000_000, 1_002_000,
    );
    expect(segs[0]).toMatchObject({ start_ms: 3000, end_ms: 6000, speaker: "B" });
    expect(segs[1].start_ms).toBe(7000);
    expect(segs[1].end_ms).toBeGreaterThan(7000); // 終わりが無いときは見積もる
  });
  it("センサーの開始より前に終わった発話は捨て、またぐものは0から", () => {
    const segs = toImportSegments(
      [{ side: "A", startMs: 0, endMs: 1500, text: "前", overlap: false }, { side: "B", startMs: 1000, endMs: 4000, text: "またぐ", overlap: false }],
      1_000_000, 1_002_000,
    );
    expect(segs.map((s) => s.text)).toEqual(["またぐ"]);
    expect(segs[0].start_ms).toBe(0);
  });
  it("空の文字は送らない", () => {
    expect(toImportSegments([{ side: "A", startMs: 0, text: "  ", overlap: false }], 0, 0)).toEqual([]);
  });
});

describe("ownScenes", () => {
  const view = {
    transcript: { segments: [{ id: 0, start_ms: 1000, text: "きつい一言", speaker: "B" }, { id: 1, start_ms: 6000, text: "自分の返事", speaker: "A" }] },
    candidates: { rows: [
      { segment_id: 0, speaker: "B", listener: "A", category: "ask", reactions: [{ source: "gsr" }, { source: "hr" }], notes: ["メモ"] },
      { segment_id: 1, speaker: "A", listener: "B" }, // 自分が話した場面は、相手の体から出るので出さない
    ] },
  };
  it("自分が聞き手で、反応のあった場面だけを返す", () => {
    const s = ownScenes(view, "A");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ segmentId: 0, text: "きつい一言", signals: ["gsr", "hr"] });
  });
});

describe("AI分類つきの表示", () => {
  const view = {
    transcript: { segments: [
      { id: 0, start_ms: 1000, text: "何回説明すれば分かるの", speaker: "B" },
      { id: 1, start_ms: 5000, text: "もういい、君には任せない", speaker: "A" },
      { id: 2, start_ms: 9000, text: "お疲れさま", speaker: "A" },
    ] },
    candidates: { rows: [
      { segment_id: 0, speaker: "B", listener: "A", category: "audio_only", level: 2, display_level: 2, reactions: [], notes: ["注"] },
      { segment_id: 1, speaker: "A", listener: "B" },
    ] },
    analysis: { candidate_level: 2, items: [
      { segment_id: 0, level: 2, types: ["mental_attack"], reason: "人格への否定の可能性" },
      { segment_id: 1, level: 2, types: ["isolation"], reason: "仕事から外す示唆" },
      { segment_id: 2, level: 0, types: [], reason: "" },
    ] },
  };
  it("反応が無くても、AIが候補とした相手の発言は、場面として出る", () => {
    const [s] = ownScenes(view, "A");
    expect(s).toMatchObject({ segmentId: 0, level: 2, category: "audio_only", types: ["mental_attack"], reason: "人格への否定の可能性", signals: [] });
  });
  it("「反応は検出されず」の場面には、反応の印を付けない（同時反応から、相手の反応を推測させない）", () => {
    const v = { ...view, candidates: { rows: [{ segment_id: 0, speaker: "B", listener: "A", category: "audio_only", level: 2, reactions: [{ source: "gsr" }] }] } };
    expect(ownScenes(v, "A")[0].signals).toEqual([]);
    const v2 = { ...view, candidates: { rows: [{ segment_id: 0, speaker: "B", listener: "A", category: "audio_only", level: 2, notes: ["反応の時点で聞き手自身も話していた", "別の注"] }] } };
    expect(ownScenes(v2, "A")[0].notes).toEqual(["別の注"]);
  });
  it("自分の発言のうち、段階2以上だけを、見直しの参考として返す", () => {
    expect(ownWords(view, "A").map((w) => w.segmentId)).toEqual([1]);
  });
  it("AIを使っていないときは、段階なし", () => {
    const [s] = ownScenes({ ...view, analysis: null }, "A");
    expect(s.level).toBe(2); // 行に段階があればそれを使う
    expect(ownWords({ ...view, analysis: null }, "A")).toEqual([]);
  });
  it("関係の選択肢から役割を作る(自由な文は渡さない)", () => {
    expect(rolesFor("other_boss")).toEqual({ A: "部下（立場が下）", B: "上司（優越的な立場）" });
    expect(rolesFor("unknown").A).toBe("立場は不明");
  });
});

describe("resolveHarassUrl", () => {
  it("同じPCのサーバーだけ", () => {
    expect(resolveHarassUrl(undefined).hostname).toBe("127.0.0.1");
    expect(() => resolveHarassUrl("http://192.168.0.9:8000")).toThrow();
  });
});
