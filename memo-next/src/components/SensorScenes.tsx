"use client";
import { useCallback, useEffect, useState } from "react";
import { RELATION_LABEL, TYPE_LABELS, type OwnScene, type OwnWord, type Relation } from "@/lib/harass-link";

interface Me {
  ready: boolean;
  ai: { engine: string; candidateLevel: number } | null;
  ownWords: OwnWord[];
  scenes: OwnScene[];
  coverage: { usable?: boolean } | null;
  selfReport: Record<string, { answer: string }>;
  error?: string;
}

const ANSWERS = [
  { v: "discomfort", label: "不快だった" },
  { v: "no_discomfort", label: "不快ではない" },
  { v: "unsure", label: "分からない" },
] as const;

const t = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

const CATEGORY: Record<string, string> = {
  priority: "振り返り優先",
  audio_only: "発言由来（あなたの反応は検出されず）",
  ask: "気になれば確認",
};

/**
 * 面談と同時に計測した GSR・心拍から、本人(あなた)の体に反応のあった場面を出す。
 * 任意で、会話の「文字だけ」を、このPCのローカルLLM(exo)に渡し、発言の段階(0〜3)の目安を付ける。外部には送らない。
 * 計測・反応の見つけ方・AIの基準は、harass-buster のまま。ここは、あなた(A)の分だけを表示する。
 * どれも手がかりで、快・不快や、ハラスメントかどうかは、判断しない。
 */
export function SensorScenes({ sessionId }: { sessionId: string }) {
  const [me, setMe] = useState<Me | null>(null);
  const [panel, setPanel] = useState(false);
  const [relation, setRelation] = useState<Relation>("unknown");
  const [consent, setConsent] = useState(false);
  const [job, setJob] = useState<"idle" | "running" | "error">("idle");
  const [aiErr, setAiErr] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`/api/sensor/me?session=${encodeURIComponent(sessionId)}`).catch(() => null);
    setMe(r ? ((await r.json()) as Me) : { ready: false, ai: null, ownWords: [], scenes: [], coverage: null, selfReport: {}, error: "センサー側につながりません" });
  }, [sessionId]);
  useEffect(() => { void load(); }, [load]);

  async function answer(segmentId: number, v: string | null) {
    const key = `seg:${segmentId}`;
    const now = me?.selfReport[key]?.answer;
    await fetch("/api/sensor/self-report", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ session: sessionId, key, answer: now === v ? null : v }), // もう一度押すと、選んだものを外せる
    });
    await load();
  }

  async function runAi() {
    setAiErr(""); setJob("running");
    const r = await fetch("/api/sensor/classify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: sessionId, relation, consent: true }) }).catch(() => null);
    if (!r || !r.ok) {
      setJob("error");
      setAiErr(r ? ((await r.json()) as { error?: string }).error ?? "始められませんでした" : "センサー側につながりません");
      return;
    }
    for (let i = 0; i < 120; i++) { // 最大約2分、進み具合を見る
      await new Promise((res) => setTimeout(res, 1000));
      const j = (await (await fetch(`/api/sensor/job?session=${encodeURIComponent(sessionId)}`)).json()) as { state?: string; error?: string | null };
      if (j.state === "done") { setJob("idle"); setPanel(false); setConsent(false); await load(); return; }
      if (j.state === "error") { setJob("error"); setAiErr(j.error ?? "AI分類に失敗しました"); return; }
    }
    setJob("error"); setAiErr("時間がかかっています。あとでもう一度、開いてください");
  }

  if (!me) return <p className="dim">体の反応を読み込み中…</p>;
  if (me.error) return <p className="note">{me.error}</p>;
  const chip = (txt: string) => <span className="chip">{txt}</span>;
  return (
    <>
      <p className="dim" style={{ margin: "0 4px 12px" }}>
        GSR（汗）・脈に変化があった場面です。<b>あなたの画面にだけ</b>出ます。「緊張していたかもしれない」という手がかりで、快・不快や、ハラスメントかどうかは、ここからは分かりません。どう受け取ったかは、ご自身で選べます。
      </p>
      {me.coverage && me.coverage.usable === false && <p className="note">この面談では、GSR・脈が十分に取れていません。反応の有無は、分かりません。</p>}
      {!me.ready && <p className="dim">まだ組み合わせた結果がありません。</p>}
      {me.ready && me.scenes.length === 0 && me.coverage?.usable !== false && <p className="dim">反応が見つかった場面は、ありませんでした。</p>}
      {me.scenes.map((s) => {
        const mine = me.selfReport[`seg:${s.segmentId}`]?.answer ?? null;
        return (
          <div key={s.segmentId} className="card">
            <div className="row between" style={{ marginBottom: 6 }}>
              <span className="dim">{t(s.startMs)}　相手の発言</span>
              <span className="row" style={{ gap: 6 }}>
                {s.signals.includes("gsr") && chip("汗に反応")}
                {s.signals.includes("hr") && chip("脈に反応")}
                {s.level !== null && chip(`AI 段階${s.level}`)}
              </span>
            </div>
            <div style={{ marginBottom: 8 }}>{s.text}</div>
            {s.category && me.ai && <div className="dim" style={{ marginBottom: 4 }}>{CATEGORY[s.category] ?? ""}</div>}
            {s.types.length > 0 && <div className="row" style={{ gap: 6, marginBottom: 4 }}>{s.types.map((x) => <span key={x} className="chip">{TYPE_LABELS[x] ?? x}</span>)}</div>}
            {s.reason && <div className="dim" style={{ marginBottom: 4 }}>AI：{s.reason}</div>}
            {s.notes.map((n, i) => <div key={i} className="dim" style={{ marginBottom: 4 }}>{n}</div>)}
            <div className="seg" style={{ marginTop: 10 }} role="group" aria-label="自分の受け取り方">
              {ANSWERS.map((a) => (
                <button key={a.v} type="button" className={mine === a.v ? "on" : ""} onClick={() => answer(s.segmentId, a.v)}>{a.label}</button>
              ))}
            </div>
          </div>
        );
      })}

      {me.ai && me.ownWords.length > 0 && (
        <>
          <h2>あなたの発言：言い方を見直す参考</h2>
          <p className="dim" style={{ margin: "0 4px 10px" }}>AIが、あなたの発言の文字だけを読んだ目安です。ハラスメントかどうかの判断ではありません。相手の体の反応は、ここには使っていません。</p>
          {me.ownWords.map((w) => (
            <div key={w.segmentId} className="card">
              <div className="row between" style={{ marginBottom: 6 }}>
                <span className="dim">{t(w.startMs)}　あなたの発言</span>
                {chip(`AI 段階${w.level}`)}
              </div>
              <div style={{ marginBottom: 6 }}>{w.text}</div>
              {w.types.length > 0 && <div className="row" style={{ gap: 6, marginBottom: 4 }}>{w.types.map((x) => <span key={x} className="chip">{TYPE_LABELS[x] ?? x}</span>)}</div>}
              {w.reason && <div className="dim">AI：{w.reason}</div>}
            </div>
          ))}
        </>
      )}

      {/* AIによる発言の段階づけ。このPCのexoに文字だけ渡す（外部には送らない）。毎回の明示的な同意が要る */}
      <h2>AIによる発言の目安（任意）</h2>
      {me.ai ? (
        <p className="dim" style={{ margin: "0 4px 6px" }}>AIの目安を付けました（{me.ai.engine}）。段階0〜3は、発言の文字だけを基準（rubric v1）に照らした目安です。</p>
      ) : !panel ? (
        <>
          <p className="dim" style={{ margin: "0 4px 10px" }}>会話の<b>文字だけ</b>を、このPCのローカルLLM（exo）に渡して、発言ごとの段階（0〜3）の目安を付けます。外部には送りません。音声と、体の反応は渡しません。</p>
          <button type="button" onClick={() => setPanel(true)}>AIの目安を付ける…</button>
        </>
      ) : (
        <div className="card">
          <p style={{ marginTop: 0, fontWeight: 700 }}>文字を、このPCのローカルLLM（exo）に渡します</p>
          <ul className="dim" style={{ margin: "0 0 12px", paddingLeft: 18 }}>
            <li>渡すのは、会話の<b>文字だけ</b>（誰の発言かの印つき）。音声・体の反応は渡しません</li>
            <li>外部のサービスには送りません（接続先は自分のPCだけ）</li>
            <li>架空の会話、または、参加者全員が同意した会話に限ります</li>
          </ul>
          <label style={{ marginTop: 0 }}>相手との関係（AIが立場の違いを読む手がかり）</label>
          <select value={relation} onChange={(e) => setRelation(e.target.value as Relation)}>
            {(Object.keys(RELATION_LABEL) as Relation[]).map((r) => <option key={r} value={r}>{RELATION_LABEL[r]}</option>)}
          </select>
          <label className="check">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>上の内容を確認し、この会話の文字をAIで読むことに同意します（毎回確認します）</span>
          </label>
          {aiErr && <p className="note" style={{ marginTop: 12 }}>{aiErr}</p>}
          <div className="row" style={{ marginTop: 14 }}>
            <button type="button" className="primary" disabled={!consent || job === "running"} onClick={runAi}>{job === "running" ? "AIが読んでいます…" : "目安を付ける"}</button>
            <button type="button" disabled={job === "running"} onClick={() => { setPanel(false); setConsent(false); setAiErr(""); }}>やめる</button>
          </div>
        </div>
      )}

      <p className="dim" style={{ margin: "8px 4px 0" }}>相談窓口へのレポートは、これまでの本人画面（harass-buster）で、プレビューを確認して、自分で送ります。AIの段階を理由に、送ることを勧めることはしません。</p>
    </>
  );
}
