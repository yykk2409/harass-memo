"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Timeline, mmss } from "@/components/Timeline";
import { SensorScenes } from "@/components/SensorScenes";
import { Transcript } from "@/components/Transcript";
import { Donut } from "@/components/ui";
import { deleteMeeting, getMeeting, newId, putMeeting } from "@/lib/db";
import type { MeetingRecord } from "@/lib/types";

const blank = (): MeetingRecord => ({
  id: newId(), createdAt: new Date().toISOString(), title: "", who: "", labels: { A: "自分", B: "相手" },
  durationMs: 0, segments: [], separable: true, stats: { totalMs: 0, aMs: 0, bMs: 0, overlapMs: 0, turns: 0 }, note: "", transcript: [],
});

export default function NoteView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const isNew = id === "new";
  const [m, setM] = useState<MeetingRecord | null>(null);
  const [saved, setSaved] = useState(true);

  useEffect(() => {
    if (isNew) return setM(blank());
    void getMeeting(id).then((x) => (x ? setM(x) : router.replace("/")));
  }, [id, isNew, router]);
  if (!m) return <p className="dim">読み込み中…</p>;

  const edit = (patch: Partial<MeetingRecord>) => { setM({ ...m, ...patch }); setSaved(false); };
  const s = m.stats;
  const rec = m.durationMs > 0;
  const talk = s.aMs + s.bMs + s.overlapMs;
  const pct = (x: number) => (talk ? `${Math.round((x / talk) * 100)}%` : "-");
  const silent = Math.max(0, s.totalMs - talk);
  const canSave = !saved && (m.title.trim() || m.note.trim() || rec);

  async function save() {
    if (!m) return;
    await putMeeting(m);
    if (isNew) router.replace(`/memo/${m.id}`);
    setSaved(true);
  }

  return (
    <>
      <button className="back" onClick={() => router.push("/")}>‹ メモ</button>
      <input className="titlein" value={m.title} onChange={(e) => edit({ title: e.target.value })} placeholder={rec ? "題をつける（任意）" : "題"} />
      <div className="dim" style={{ margin: "6px 4px 0" }}>
        {new Date(m.createdAt).toLocaleString("ja-JP", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}
        {rec ? `　${mmss(m.durationMs)}の面談` : "　手書きのメモ"}
      </div>
      <label>相手（任意。集計には使いません）</label>
      <input value={m.who} onChange={(e) => edit({ who: e.target.value })} placeholder="例: 後輩、上司" />

      {rec && !m.separable && (
        <p className="note" style={{ marginTop: 18 }}>2台の音量の差が小さく、話した人を分けられていない可能性があります。端末を、それぞれの人の近くに置き直してみてください。</p>
      )}

      {rec && m.transcript && m.transcript.length > 0 && (
        <>
          <h2>文字起こし</h2>
          <Transcript lines={m.transcript} labels={m.labels} />
          <p className="dim" style={{ margin: "4px 4px 0" }}>各端末で文字にし、2台の音量から相手の声の回り込みを除いています。誤りがあります。</p>
        </>
      )}

      {m.sensor && (
        <>
          <h2>あなたの体の反応</h2>
          <SensorScenes sessionId={m.sensor.sessionId} />
        </>
      )}

      <h2>メモ</h2>
      <textarea value={m.note} onChange={(e) => edit({ note: e.target.value })} placeholder="決まったこと、あとで見返したいこと、自分の言葉で" />
      <div className="counter">{m.note.length}文字</div>

      {rec && (
        <>
          <h2>誰がどれくらい話したか</h2>
          <div className="card">
            <div className="ringwrap">
              <Donut center={mmss(talk)} sub="話していた時間"
                parts={[{ v: s.aMs, color: "var(--accent)" }, { v: s.bMs, color: "var(--b)" }, { v: s.overlapMs, color: "#f1efea88" }, { v: silent, color: "#ffffff10" }]} />
              <div className="legend">
                <div><span className="k"><i style={{ background: "var(--accent)" }} />{m.labels.A}</span><b>{pct(s.aMs)}</b></div>
                <div><span className="k"><i style={{ background: "var(--b)" }} />{m.labels.B}</span><b>{pct(s.bMs)}</b></div>
                <div><span className="k"><i style={{ background: "#f1efea88" }} />重なり</span><b>{pct(s.overlapMs)}</b></div>
              </div>
            </div>
          </div>
          <div className="card"><Timeline m={m} /></div>
          <p className="dim" style={{ margin: "0 4px" }}>2台の音量の比べ合いからの推定です。話の良し悪しは判定しません。</p>
        </>
      )}

      <div className="actions">
        <button onClick={() => router.push("/")}>戻る</button>
        <button className="primary" disabled={!canSave} onClick={save}>{saved && !isNew ? "保存済み" : "保存"}</button>
      </div>
      {!isNew && (
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          <button className="danger" onClick={async () => { if (confirm("このメモを削除します。元に戻せません。")) { await deleteMeeting(m.id); router.push("/"); } }}>このメモを削除</button>
        </div>
      )}
    </>
  );
}
