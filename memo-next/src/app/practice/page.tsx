"use client";
import { useEffect, useState } from "react";
import { getSettings, putSettings } from "@/lib/db";
import { PRACTICE_SYSTEM, buildPracticePrompt } from "@/lib/practice";

export default function Practice() {
  const [model, setModel] = useState("mlx-community/Qwen3.5-9B-4bit");
  const [situation, setSituation] = useState("");
  const [draft, setDraft] = useState("");
  const [out, setOut] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getSettings().then((s) => setModel(s.model));
  }, []);

  async function run() {
    setBusy(true); setErr(""); setOut("");
    try {
      const r = await fetch("/api/llm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, system: PRACTICE_SYSTEM, prompt: buildPracticePrompt(situation, draft) }),
      });
      const j = (await r.json()) as { text?: string; error?: string };
      if (!r.ok) setErr(j.error ?? "失敗しました");
      else setOut((j.text ?? "").replace(/\*\*/g, ""));
    } catch {
      setErr("失敗しました");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="pagehead"><h1>言い換えの練習</h1></div>
      <p className="dim">
        言う前に、伝え方の案を出します。入力は自分のPCのexoにだけ渡り、保存はしません。案は参考で、使うかどうかは自分で決めてください。
      </p>
      <label>場面（任意）</label>
      <input value={situation} onChange={(e) => setSituation(e.target.value)} placeholder="例: 締切が遅れている後輩に、進み具合を聞く" />
      <label>言おうとしていること</label>
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />
      <div className="actions">
        <button className="primary" onClick={run} disabled={busy || !draft.trim()}>{busy ? "考え中…" : "言い換え案を出す"}</button>
        <input style={{ width: 220 }} value={model} onChange={(e) => setModel(e.target.value)}
          onBlur={async () => putSettings({ ...(await getSettings()), model })} aria-label="モデル名" />
      </div>
      {err && <p className="note">{err}</p>}
      {out && <><h2>案</h2><div className="out">{out}</div></>}
    </>
  );
}
