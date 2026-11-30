"use client";
import { useEffect, useMemo, useRef, useState } from "react";

interface Line { startMs: number; endMs: number; text: string }
interface Run { id: string; label: string; usedTier?: string; elapsedMs?: number; lines?: Line[] }
type Points = Record<string, Record<string, number>>; // runId -> 区間のキー -> 差異の数
type Missed = Record<string, number>; // runId -> 文字になっていない発言の数

const KEY = "bench-points-v1";
const BUCKET = 15000;
const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function Stepper({ v, onChange }: { v: number; onChange: (n: number) => void }) {
  return (
    <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
      <button type="button" style={{ minHeight: 34, padding: "0 12px" }} onClick={() => onChange(Math.max(0, v - 1))} aria-label="減らす">−</button>
      <b style={{ minWidth: 22, textAlign: "center", color: v ? "var(--warn)" : "var(--dim)" }}>{v}</b>
      <button type="button" style={{ minHeight: 34, padding: "0 12px" }} onClick={() => onChange(v + 1)} aria-label="増やす">＋</button>
    </span>
  );
}

export default function BenchCheck() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [points, setPoints] = useState<Points>({});
  const [missed, setMissed] = useState<Missed>({});
  const [err, setErr] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number | null>(null);
  const loaded = useRef(false);

  useEffect(() => {
    void fetch("/api/bench/save").then((r) => r.json()).then((j: { runs?: Run[]; error?: string }) => {
      if (j.error) return setErr(j.error);
      setRuns((j.runs ?? []).filter((r) => r.lines).sort((a) => (a.id === "old" ? -1 : 1)));
    }).catch(() => setErr("結果を読めません"));
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as { points: Points; missed: Missed } | null;
      if (s) { setPoints(s.points); setMissed(s.missed); }
    } catch { /* 保存なし */ }
    loaded.current = true;
  }, []);

  // 自動保存(ブラウザ + サーバー側の results/points.json)
  useEffect(() => {
    if (!loaded.current) return;
    try { localStorage.setItem(KEY, JSON.stringify({ points, missed })); } catch { /* 無視 */ }
    const t = setTimeout(() => {
      void fetch("/api/bench/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "points", points, missed, savedAt: new Date().toISOString() }) }).catch(() => {});
    }, 600);
    return () => clearTimeout(t);
  }, [points, missed]);

  const totals = useMemo(() => Object.fromEntries((runs ?? []).map((r) => {
    const seg = Object.values(points[r.id] ?? {}).reduce((s, n) => s + n, 0);
    const miss = missed[r.id] ?? 0;
    return [r.id, { seg, miss, all: seg + miss }];
  })), [runs, points, missed]);

  const buckets = useMemo(() => {
    const max = Math.max(0, ...(runs ?? []).flatMap((r) => (r.lines ?? []).map((l) => l.endMs)));
    return Array.from({ length: Math.ceil(max / BUCKET) }, (_, i) => i);
  }, [runs]);

  function play(l: Line) {
    const a = audio.current;
    if (!a) return;
    a.currentTime = Math.max(0, l.startMs / 1000 - 0.3);
    stopAt.current = l.endMs / 1000 + 0.3;
    void a.play();
  }

  function csv() {
    const rows = ["system,start,end,text,diff_points"];
    for (const r of runs ?? []) for (const l of r.lines ?? []) rows.push([r.id, mmss(l.startMs), mmss(l.endMs), `"${l.text.replace(/"/g, '""')}"`, points[r.id]?.[`${l.startMs}`] ?? 0].join(","));
    for (const r of runs ?? []) rows.push([r.id, "", "", "（文字になっていない発言）", missed[r.id] ?? 0].join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + rows.join("\n")], { type: "text/csv" }));
    a.download = "bench-points.csv";
    a.click();
  }

  if (err) return <p className="note">{err}。BENCH_DIR を付けて起動してください。</p>;
  if (!runs) return <p className="dim">読み込み中…</p>;
  if (runs.length === 0) return <p className="note">まだ結果がありません。先に「精度の比較」ページで実行してください。</p>;

  return (
    <>
      <audio ref={audio} src="/api/bench/audio" preload="auto" onTimeUpdate={() => { if (stopAt.current !== null && audio.current && audio.current.currentTime >= stopAt.current) { audio.current.pause(); stopAt.current = null; } }} />
      <div className="pagehead"><h1>差異のチェック</h1><div className="sub">実際の発言と違う箇所を、人の手で数えます</div></div>

      <div className="card" style={{ position: "sticky", top: 8, zIndex: 3 }}>
        <div className="row between">
          {runs.map((r) => (
            <div key={r.id} style={{ flex: 1, minWidth: 130 }}>
              <div className="dim">{r.label}</div>
              <div style={{ fontSize: "1.8rem", fontWeight: 800 }}>{totals[r.id].all}<span className="dim" style={{ fontSize: ".8rem", fontWeight: 400 }}>　点</span></div>
              <div className="dim">区間 {totals[r.id].seg} ＋ 抜け {totals[r.id].miss}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 700, marginBottom: 6 }}>数え方（先に決めておく）</div>
        <ul className="dim" style={{ margin: 0, paddingLeft: 18 }}>
          <li>▶で、その区間の音声を聞き、文字と見比べる</li>
          <li>実際の発言と違う<b>箇所</b>を1点（誤った語・聞き間違い・余計な語・抜けた語）。同じ語の連続した間違いは1点</li>
          <li>句読点、漢字／ひらがなの表記の違いは数えない（決めた基準を変えない）</li>
          <li>切り出されず、文字にならなかった発言は、下の「抜け」に1か所ずつ足す</li>
          <li>点が少ないほうが、実際の発言に近い</li>
        </ul>
      </div>

      {buckets.map((b) => (
        <div key={b}>
          <h2>{mmss(b * BUCKET)} 〜 {mmss((b + 1) * BUCKET)}</h2>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
            {runs.map((r) => {
              const ls = (r.lines ?? []).filter((l) => Math.floor(l.startMs / BUCKET) === b);
              return (
                <div key={r.id}>
                  <div className="tl-label" style={{ marginTop: 0 }}>{r.label}</div>
                  {ls.length === 0 && <div className="dim" style={{ padding: "8px 0" }}>（この時間に文字なし）</div>}
                  {ls.map((l) => (
                    <div key={l.startMs} className="line" style={{ maxWidth: "100%", marginLeft: 0 }}>
                      <span className="who row between" style={{ marginBottom: 4 }}>
                        <span className="row" style={{ gap: 8 }}>
                          <button type="button" style={{ minHeight: 30, padding: "0 12px", fontSize: ".8rem" }} onClick={() => play(l)}>▶ {mmss(l.startMs)}</button>
                        </span>
                        <Stepper v={points[r.id]?.[`${l.startMs}`] ?? 0} onChange={(n) => setPoints({ ...points, [r.id]: { ...(points[r.id] ?? {}), [`${l.startMs}`]: n } })} />
                      </span>
                      {l.text || <span className="dim">（空）</span>}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <h2>文字にならなかった発言（抜け）</h2>
      <div className="card">
        {runs.map((r) => (
          <div key={r.id} className="row between" style={{ padding: "6px 0" }}>
            <span>{r.label}</span>
            <Stepper v={missed[r.id] ?? 0} onChange={(n) => setMissed({ ...missed, [r.id]: n })} />
          </div>
        ))}
      </div>
      <div className="actions"><button onClick={csv}>CSVで書き出す</button></div>
      <p className="dim" style={{ margin: "6px 4px 0" }}>入力はこのブラウザと、<code>bench-data/results/points.json</code> に自動で保存されます。</p>
    </>
  );
}
