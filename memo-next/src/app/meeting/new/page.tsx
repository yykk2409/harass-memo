"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Transcript } from "@/components/Transcript";
import { AsrPicker, Segmented } from "@/components/ui";
import { asrLabel, useRoomMic } from "@/components/useRoomMic";
import { newId, putMeeting } from "@/lib/db";
import { toImportSegments } from "@/lib/harass-link";
import type { MeetingRecord } from "@/lib/types";

interface Presence { mode: "manual" | "confirm" | "auto"; consented: boolean; pending: boolean; autoStarted: boolean; autoStopped: boolean; recentMotions: number; lastMotionAgoMs: number | null }
interface Status { running: boolean; joined: { A: boolean; B: boolean }; elapsedMs: number; startedAtMs?: number | null; done?: boolean; presence?: Presence }
interface SensorStatus { available: boolean; devices?: Record<string, { connected_recently?: boolean; loss_ratio?: number | null }>; error?: string }
type ResultT = { durationMs: number; diarization: { segments: MeetingRecord["segments"]; separable: boolean }; stats: MeetingRecord["stats"] };

export default function NewMeeting() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [st, setSt] = useState<Status | null>(null);
  const [labels, setLabels] = useState({ A: "自分", B: "相手" });
  const [base, setBase] = useState("");
  const [err, setErr] = useState("");
  const [lines, setLines] = useState<NonNullable<MeetingRecord["transcript"]>>([]);
  const [finishing, setFinishing] = useState(false);
  const [mode, setMode] = useState<"manual" | "confirm" | "auto">("manual");
  const [consent, setConsent] = useState(false);
  const saving = useRef(false);
  // センサー(GSR・心拍)との連携。計測は前と同じ harass-buster が行う
  const [link, setLink] = useState(false);
  const [sensor, setSensor] = useState<SensorStatus | null>(null);
  const [linked, setLinked] = useState<{ sessionId: string; startUnixMs: number } | null>(null);
  const linking = useRef(false);
  const { mic, asrOn, setAsrOn, asr, pending, err: micErr, choice, setChoice } = useRoomMic(code, "A"); // このページの端末が A

  const fetchLines = async (c: string) => {
    const r = await fetch(`/api/room/${c}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "transcript" }) });
    return r.ok ? ((await r.json()) as { lines: NonNullable<MeetingRecord["transcript"]> }).lines : [];
  };

  useEffect(() => {
    setBase(location.origin);
    void fetch("/api/room", { method: "POST" }).then((r) => r.json()).then((j: { code: string }) => setCode(j.code));
  }, []);

  useEffect(() => {
    if (!code) return;
    const id = window.setInterval(async () => {
      const r = await fetch(`/api/room/${code}`).catch(() => null);
      if (r?.ok) setSt((await r.json()) as Status);
    }, 1000);
    const idT = window.setInterval(async () => { if (!finishing) setLines(await fetchLines(code).catch(() => [])); }, 2000);
    return () => { window.clearInterval(id); window.clearInterval(idT); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, finishing]);

  // センサー側の様子(つながっているか)
  useEffect(() => {
    if (!link) { setSensor(null); return; }
    const t = window.setInterval(async () => {
      const r = await fetch("/api/sensor/status").catch(() => null);
      setSensor(r ? ((await r.json()) as SensorStatus) : { available: false });
    }, 2000);
    return () => window.clearInterval(t);
  }, [link]);

  // 記録が始まったら(手で始めても、人感センサーで始まっても)、センサーの計測も始める
  useEffect(() => {
    if (!link || !st?.running || linked || linking.current) return;
    linking.current = true;
    void fetch("/api/sensor/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consent: true }) })
      .then(async (r) => {
        const j = (await r.json()) as { sessionId?: string; startUnixMs?: number; error?: string };
        if (r.ok && j.sessionId && j.startUnixMs) setLinked({ sessionId: j.sessionId, startUnixMs: j.startUnixMs });
        else setErr(j.error ?? "センサーの計測を始められませんでした（文字起こしだけで続けます）");
      })
      .catch(() => setErr("センサーの計測を始められませんでした（文字起こしだけで続けます）"));
  }, [link, st?.running, linked]);

  const post = (body: unknown) => fetch(`/api/room/${code}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  /** 終わった記録を、メモとして保存して開く(手で終えたときも、センサーで自動で終わったときも同じ) */
  async function finalize(result: ResultT) {
    if (saving.current) return;
    saving.current = true;
    setFinishing(true);
    await new Promise((res) => setTimeout(res, asrOn ? 5000 : 0)); // もう一台が最後の発話を文字にして送る時間
    const rec: MeetingRecord = {
      id: newId(), createdAt: new Date().toISOString(), title: "", who: "", durationMs: result.durationMs, labels,
      segments: result.diarization.segments, separable: result.diarization.separable, stats: result.stats, note: "",
      transcript: await fetchLines(code),
    };
    // センサーの計測を止め、文字と「誰が言ったか」を渡して、反応と組み合わせる(本人の画面にだけ出る)
    if (linked) {
      await fetch("/api/sensor/stop", { method: "POST" }).catch(() => {});
      const segs = toImportSegments(rec.transcript ?? [], st?.startedAtMs ?? Date.now(), linked.startUnixMs);
      const r = await fetch("/api/sensor/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: linked.sessionId, segments: segs }) }).catch(() => null);
      if (r?.ok) rec.sensor = linked;
    }
    await putMeeting(rec);
    mic.stop();
    router.push(`/memo/${rec.id}`);
  }

  async function act(action: "start" | "stop") {
    setErr("");
    const r = await post({ action });
    if (!r.ok) return setErr("操作できませんでした");
    if (action === "stop") await finalize(((await r.json()) as { result: ResultT }).result);
    else setSt((await r.json()) as Status);
  }

  // 会議室の人感センサーの設定。同意のチェックが無い「自動」は、始める前に確認を出す
  async function arm(m: typeof mode, c: boolean) {
    setMode(m); setConsent(c);
    if (code) setSt((await (await post({ action: "arm", mode: m, consented: c })).json()) as Status);
  }
  async function answer(accept: boolean) { setSt((await (await post({ action: "confirm", accept })).json()) as Status); }
  async function fakeMotion() { for (let i = 0; i < 3; i++) setSt((await (await post({ motion: true })).json()) as Status); }

  // センサーで自動で終わった: 結果を取って保存する
  useEffect(() => {
    if (st?.presence?.autoStopped && st.done && !st.running && !saving.current) {
      void post({ action: "result" }).then((r) => r.json()).then((j: { result: ResultT | null }) => j.result && finalize(j.result));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st?.presence?.autoStopped, st?.done, st?.running]);

  const secs = Math.floor((st?.elapsedMs ?? 0) / 1000);
  const ready = mic.on && st?.joined.A && st?.joined.B;

  const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const joinedB = !!st?.joined.B;
  const busy = finishing;
  return (
    <>
      <div className="pagehead">
        <h1>面談を記録する</h1>
        <div className="sub">この端末が A（自分）です</div>
      </div>
      <div className="card">
        <div className="dim" style={{ textAlign: "center", marginBottom: 4 }}>もう一台で、このアドレスを開く</div>
        <div className="code">{code || "…"}</div>
        <p className="dim" style={{ textAlign: "center", margin: 0, wordBreak: "break-all" }}>{base}/join/{code}</p>
      </div>
      <ol className="steps">
        <li className={joinedB ? "done" : ""}>もう一台で開いて、マイクを開く</li>
        <li className={mic.on ? "done" : ""}>この端末のマイクを開く</li>
        <li className={st?.running ? "done" : ""}>始める。話す人の近くに置いて、動かさない</li>
      </ol>
      <div className="stage">
        {st?.running ? (
          <>
            <div className="time">{mm}</div>
            <div style={{ height: 14 }} />
            <button className="rec-btn live" style={{ ["--ring" as string]: `${mic.level * 22}px` }} onClick={() => act("stop")} disabled={busy}>■<span style={{ fontSize: ".8rem" }}>終える</span></button>
            <div className="cap"><span className="dot rec" />記録中</div>
          </>
        ) : mic.on ? (
          <>
            <button className="rec-btn" style={{ ["--ring" as string]: `${mic.level * 22}px` }} disabled={!ready || busy} onClick={() => act("start")}>●<span style={{ fontSize: ".8rem" }}>始める</span></button>
            <div className="cap">{ready ? "2台とも準備できました" : "もう一台を待っています"}</div>
          </>
        ) : (
          <>
            <button className="rec-btn" onClick={mic.start}>🎙<span style={{ fontSize: ".8rem" }}>マイクを開く</span></button>
            <div className="cap">この端末のマイクを開きます</div>
          </>
        )}
      </div>
      <div className="row" style={{ justifyContent: "center", marginTop: 18 }}>
        <span className={`pill ${mic.on ? "on" : ""}`}><span className={`dot ${mic.on ? "on" : ""}`} />A　{labels.A}</span>
        <span className={`pill ${joinedB ? "on" : ""}`}><span className={`dot ${joinedB ? "on" : ""}`} />B　{labels.B}</span>
      </div>
      <label className="check">
        <input type="checkbox" checked={asrOn} onChange={(e) => setAsrOn(e.target.checked)} />
        <span>この端末で文字起こしする<br /><span className="dim">初回だけモデルをダウンロードします。音声は端末の外に出ません</span></span>
      </label>
      {asrOn && <p className="dim" style={{ margin: "10px 4px 0" }}>{asrLabel(asr, pending)}</p>}
      <AsrPicker choice={choice} onChange={setChoice} />
      {finishing && <p className="dim" style={{ margin: "10px 4px 0" }}>最後の文字を集めています…</p>}
      {lines.length > 0 && <><h2>文字</h2><Transcript lines={lines} labels={labels} /></>}
      {(mic.error || err || micErr) && <p className="note" style={{ marginTop: 20 }}>{mic.error || err || micErr}</p>}
      <h2>センサー（GSR・心拍）</h2>
      <label className="check" style={{ marginTop: 0 }}>
        <input type="checkbox" checked={link} onChange={(e) => setLink(e.target.checked)} />
        <span>面談と同時に、GSR・心拍も計測する<br /><span className="dim">計測は、これまでの harass-buster と同じです。結果は面談のあとに、あなただけに表示します。相手には見せません</span></span>
      </label>
      {link && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="row between">
            <span><span className={`dot ${sensor?.devices?.A?.connected_recently ? "on" : ""}`} />あなたの端末（A）</span>
            <span className="dim">{!sensor ? "確認中…" : !sensor.available ? "センサー側のサーバーにつながりません" : sensor.devices?.A?.connected_recently ? "つながっています" : "つながっていません"}</span>
          </div>
          {linked && <p className="dim" style={{ margin: "8px 0 0" }}>計測中（セッション {linked.sessionId}）</p>}
        </div>
      )}
      <h2>会議室の人感センサー</h2>
      <p className="dim" style={{ margin: "0 4px 10px" }}>人感センサーの合図で、記録を始める選択肢です。既定は「手動のみ」です。</p>
      <Segmented value={mode} onChange={(v) => arm(v, consent)}
        options={[{ v: "manual" as const, label: "手動のみ" }, { v: "confirm" as const, label: "始める前に確認" }, { v: "auto" as const, label: "自動で開始" }]} />
      {mode === "auto" && (
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => arm(mode, e.target.checked)} />
          <span>この会議室で記録することに、参加者が事前に同意しています。部屋にも掲示しています。<br /><span className="dim">チェックが無いときは、始める前に確認を出します</span></span>
        </label>
      )}
      {mode !== "manual" && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="row between">
            <span><span className={`dot ${st?.presence && st.presence.recentMotions > 0 ? "on" : ""}`} />センサー</span>
            <span className="dim">{st?.presence?.lastMotionAgoMs == null ? "まだ合図がありません" : `最後の動き ${Math.round(st.presence.lastMotionAgoMs / 1000)}秒前`}</span>
          </div>
          <p className="dim" style={{ margin: "8px 0 0", wordBreak: "break-all" }}>
            送り先：<code>{base}/api/room/{code}</code>（<code>{`{"motion":true}`}</code> をPOST）
          </p>
          <div className="row" style={{ marginTop: 10 }}>
            <button onClick={fakeMotion}>センサーの代わりに「入室」を送る（試験用）</button>
          </div>
        </div>
      )}
      {st?.presence?.pending && (
        <div className="card" style={{ borderColor: "var(--accent2)" }}>
          <div style={{ fontWeight: 700 }}>人が入りました。記録を始めますか？</div>
          <p className="dim" style={{ margin: "6px 0 12px" }}>始めると、動きが止まってしばらくたったときに、自動で終わります。</p>
          <div className="row"><button className="primary" onClick={() => answer(true)}>始める</button><button onClick={() => answer(false)}>今回は始めない</button></div>
        </div>
      )}
      {st?.running && st.presence?.autoStarted && <p className="note" style={{ marginTop: 12 }}>センサーの合図で記録を始めました。動きが止まってしばらくたつと、自動で終わります。</p>}
      <h2>呼び名とアドレス</h2>
      <div className="row">
        <input style={{ flex: 1, minWidth: 0 }} value={labels.A} onChange={(e) => setLabels({ ...labels, A: e.target.value })} aria-label="Aの呼び名" />
        <input style={{ flex: 1, minWidth: 0 }} value={labels.B} onChange={(e) => setLabels({ ...labels, B: e.target.value })} aria-label="Bの呼び名" />
      </div>
      <label>アドレスの先頭（別の端末から開けるPCのアドレスに直せます）</label>
      <input value={base} onChange={(e) => setBase(e.target.value)} />
      <p className="dim" style={{ marginTop: 24 }}>記録中は、数字だけを集めます。結果は終えたあとに見られます。</p>
    </>
  );
}
