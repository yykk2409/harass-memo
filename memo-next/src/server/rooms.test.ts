import { describe, expect, it } from "vitest";
import { FRAME_MS } from "@/lib/diarize";
import { addUtterance, arm, buildTranscript, cleanText, confirm, createRoom, getRoom, ingest, motion, start, status, tick } from "./rooms";

function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
}

function setup(plan: [string, number][]) {
  const code = createRoom(0);
  const r = getRoom(code)!;
  start(r, 0);
  const rnd = rng(4);
  const a: number[] = [], b: number[] = [];
  for (const [w, sec] of plan) for (let i = 0; i < sec * 20; i++) {
    a.push(-60 + rnd() * 2 + (w === "A" ? 30 : w === "B" ? 14 : 0) + rnd() * 3);
    b.push(-60 + rnd() * 2 + (w === "B" ? 30 : w === "A" ? 14 : 0) + rnd() * 3);
  }
  const t0 = 1_000_000;
  for (let i = 0; i < a.length; i += 4) {
    ingest(r, "A", t0 + i * FRAME_MS, a.slice(i, i + 4), t0 + (i + 4) * FRAME_MS);
    ingest(r, "B", t0 + i * FRAME_MS, b.slice(i, i + 4), t0 + (i + 4) * FRAME_MS);
  }
  return { r, t0 };
}

describe("buildTranscript", () => {
  const plan: [string, number][] = [["S", 3], ["A", 6], ["S", 1], ["B", 5], ["S", 2], ["A", 4], ["B", 6], ["S", 2]];

  it("drops text of the other person's voice leaking into a device", () => {
    const { r, t0 } = setup(plan);
    // A の発話(3〜9秒)を A の端末が文字にした → 残る
    addUtterance(r, { side: "A", startMs: t0 + 3500, endMs: t0 + 8500, text: "進み具合はどうですか" });
    // 同じ区間の回り込みを B の端末が文字にした → 捨てる
    addUtterance(r, { side: "B", startMs: t0 + 3500, endMs: t0 + 8500, text: "進み具合はどうですか" });
    // B の発話(10〜15秒)
    addUtterance(r, { side: "B", startMs: t0 + 10500, endMs: t0 + 14500, text: "あと少しです" });
    const lines = buildTranscript(r);
    expect(lines.map((l) => [l.side, l.text])).toEqual([["A", "進み具合はどうですか"], ["B", "あと少しです"]]);
    expect(lines[0].startMs).toBeGreaterThan(3000);
    expect(lines[0].startMs).toBeLessThan(4500);
  });

  it("keeps everything per device when separation is unreliable", () => {
    const { r, t0 } = setup([["S", 5]]);
    addUtterance(r, { side: "A", startMs: t0 + 1000, endMs: t0 + 2000, text: "こんにちは" });
    expect(buildTranscript(r)).toHaveLength(1);
  });

  it("filters empty and hallucinated text", () => {
    expect(cleanText(" ")).toBe("");
    expect(cleanText("あ")).toBe("");
    expect(cleanText("ご視聴ありがとうございました")).toBe("");
    expect(cleanText("  今日は  よろしく ")).toBe("今日は よろしく");
  });
});

describe("人感センサーによる自動開始", () => {
  const room = () => getRoom(createRoom(0))!;
  const burst = (r: ReturnType<typeof room>, t0: number) => { for (let i = 0; i < 3; i++) motion(r, t0 + i * 1000); };

  it("既定(手動のみ)では、動きがあっても始めない", () => {
    const r = room();
    burst(r, 1000);
    expect(r.running).toBe(false);
    expect(status(r, 5000).presence.pending).toBe(false);
  });

  it("同意つきの自動なら始め、動きが止まって一定時間たつと自動で終える", () => {
    const r = room();
    arm(r, "auto", true, 0);
    burst(r, 1000);
    expect(r.running).toBe(true);
    expect(status(r, 4000).presence.autoStarted).toBe(true);
    tick(r, 100_000);
    expect(r.running).toBe(true); // まだ待つ
    tick(r, 1000 + 2000 + 181_000);
    expect(r.running).toBe(false);
    const st = status(r, 400_000);
    expect(st.done).toBe(true);
    expect(st.presence.autoStopped).toBe(true);
  });

  it("同意が無い自動は、勝手に始めず、確認を出す", () => {
    const r = room();
    arm(r, "auto", false, 0);
    burst(r, 1000);
    expect(r.running).toBe(false);
    expect(status(r, 4000).presence.pending).toBe(true);
  });

  it("確認で「始める」と答えたら始め、「始めない」なら一定時間は聞き直さない", () => {
    const a = room();
    arm(a, "confirm", false, 0);
    burst(a, 1000);
    confirm(a, true, 5000);
    expect(a.running).toBe(true);

    const b = room();
    arm(b, "confirm", false, 0);
    burst(b, 1000);
    confirm(b, false, 5000);
    expect(b.running).toBe(false);
    burst(b, 10_000);
    expect(status(b, 14_000).presence.pending).toBe(false);
  });

  it("設定を変えた時点より前の動きでは、始めない", () => {
    const r = room();
    arm(r, "auto", false, 0);
    burst(r, 1000); // 同意が無いので、確認が出る
    expect(status(r, 4000).presence.pending).toBe(true);
    arm(r, "auto", true, 5000); // 同意のチェックを入れても、すぐには始めない
    expect(r.running).toBe(false);
    burst(r, 6000); // 新しい動きがあって、はじめて始める
    expect(r.running).toBe(true);
  });

  it("手で始めた記録は、動きが止まっても勝手に終えない", () => {
    const r = room();
    arm(r, "auto", true, 0);
    start(r, 500);
    motion(r, 1000);
    tick(r, 10_000_000);
    expect(r.running).toBe(true);
  });
});
