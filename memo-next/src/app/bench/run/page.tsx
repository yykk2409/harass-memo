"use client";
import { useRef, useState } from "react";
import { normalizePcm, type AsrTier } from "@/lib/asr-tiers";
import { Transcriber } from "@/lib/transcribe-client";
import { Segmenter, SAMPLE_RATE, type SegmenterOptions, type Utterance } from "@/lib/vad";
import { parseWav } from "@/lib/wav";

interface Config {
  id: string;
  label: string;
  tier: AsrTier;
  normalize: boolean;
  vad: Partial<SegmenterOptions>;
}

// 「以前」= 精度を選べるようにする前の設定(base・音量そろえなし・旧い切り出し)
// 「今」  = 現在の既定(高精度・音量そろえあり・現在の切り出し)
const CONFIGS: Config[] = [
  { id: "old", label: "以前（whisper-base・音量そろえなし）", tier: "fast", normalize: false, vad: { endSilenceMs: 800, minSpeechMs: 300, maxMs: 15000, prerollMs: 250 } },
  { id: "new", label: "今（高精度 large-v3-turbo・音量そろえあり）", tier: "accurate", normalize: true, vad: {} },
];

export default function BenchRun() {
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const push = (s: string) => setLog((l) => [...l, s]);
  const running = useRef(false);

  async function runOne(c: Config, pcm: Float32Array) {
    push(`[${c.id}] モデルを読み込み中… ${c.label}`);
    const t = new Transcriber(c.tier);
    await new Promise<void>((res, rej) => {
      let last = -1;
      t.onState = (s) => {
        if (s.phase === "ready") res();
        else if (s.phase === "error") rej(new Error(s.message));
        else if (s.phase === "loading" && Math.floor(s.progress / 10) !== last) { last = Math.floor(s.progress / 10); push(`[${c.id}] 読み込み ${Math.round(s.progress)}%（${t.tier}）`); }
      };
    });
    push(`[${c.id}] 使うモデル: ${t.tier}`);
    const seg = new Segmenter(c.vad);
    const utts: Utterance[] = [];
    const CH = 2048;
    for (let i = 0; i < pcm.length; i += CH) {
      const chunk = pcm.slice(i, i + CH);
      utts.push(...seg.feed(chunk, ((i + chunk.length) / SAMPLE_RATE) * 1000));
    }
    utts.push(...seg.flush());
    push(`[${c.id}] 発話を${utts.length}個に切り出しました`);
    const started = performance.now();
    const lines: { startMs: number; endMs: number; text: string }[] = [];
    for (let k = 0; k < utts.length; k++) {
      const u = utts[k];
      const text = await t.transcribe(c.normalize ? normalizePcm(u.pcm) : u.pcm);
      lines.push({ startMs: Math.round(u.startMs), endMs: Math.round(u.endMs), text });
      if (k % 5 === 4 || k === utts.length - 1) push(`[${c.id}] ${k + 1}/${utts.length}`);
    }
    const elapsedMs = Math.round(performance.now() - started);
    const used = t.tier;
    t.close();
    const r = await fetch("/api/bench/save", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: c.id, label: c.label, requestedTier: c.tier, usedTier: used, normalize: c.normalize, vad: c.vad, elapsedMs, lines }) });
    push(`[${c.id}] 保存 ${r.ok ? "OK" : "失敗"}（文字にする時間 ${Math.round(elapsedMs / 1000)}秒）`);
  }

  async function go(ids: string[]) {
    if (running.current) return;
    running.current = true; setBusy(true); setLog([]);
    try {
      push(`WebGPU: ${typeof navigator !== "undefined" && "gpu" in navigator ? "あり" : "なし"}`);
      const r = await fetch("/api/bench/audio");
      if (!r.ok) throw new Error(`音声を取れません (${r.status})`);
      const { pcm, sampleRate } = parseWav(await r.arrayBuffer());
      if (sampleRate !== SAMPLE_RATE) throw new Error("16 kHz のWAVが必要です");
      push(`音声 ${Math.round(pcm.length / SAMPLE_RATE)}秒`);
      for (const c of CONFIGS.filter((x) => ids.includes(x.id))) await runOne(c, pcm);
      push("完了");
    } catch (e) {
      push(`エラー: ${(e as Error).message}`);
    } finally {
      running.current = false; setBusy(false);
    }
  }

  return (
    <>
      <div className="pagehead"><h1>精度の比較</h1><div className="sub">同じ音声を、以前と今の設定で文字にします</div></div>
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => go(["old", "new"])}>両方を実行</button>
        <button disabled={busy} onClick={() => go(["old"])}>以前だけ</button>
        <button disabled={busy} onClick={() => go(["new"])}>今だけ</button>
      </div>
      <div className="card" style={{ marginTop: 18, fontFamily: "ui-monospace, Menlo, monospace", fontSize: ".78rem", whiteSpace: "pre-wrap" }}>
        {log.length ? log.join("\n") : "待機中"}
      </div>
    </>
  );
}
