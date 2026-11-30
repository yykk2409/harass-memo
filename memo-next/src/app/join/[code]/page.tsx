"use client";
import { useParams } from "next/navigation";
import { useState } from "react";
import { AsrPicker, Segmented } from "@/components/ui";
import { asrLabel, useRoomMic } from "@/components/useRoomMic";

export default function Join() {
  const { code } = useParams<{ code: string }>();
  const [side, setSide] = useState<"A" | "B">("B");
  const { mic, running, asrOn, setAsrOn, asr, pending, err, choice, setChoice } = useRoomMic(code, side);

  return (
    <>
      <div className="pagehead">
        <h1>この端末で聞く</h1>
        <div className="sub">部屋 {code}</div>
      </div>
      <p className="dim">この端末は、話す人の近くに置いて、動かさないでください。音声は端末の外に出しません。送るのは音量の数字と、文字にした結果だけです。</p>
      <label>この端末の持ち主</label>
      <Segmented value={side} onChange={(v) => !mic.on && setSide(v)} options={[{ v: "A" as const, label: "A（始めた人）" }, { v: "B" as const, label: "B（もう一方）" }]} />
      <div className="stage" style={{ marginTop: 28 }}>
        {mic.on ? (
          <button className={`rec-btn ${running ? "live" : ""}`} style={{ ["--ring" as string]: `${mic.level * 22}px` }} onClick={mic.stop}>■<span style={{ fontSize: ".8rem" }}>止める</span></button>
        ) : (
          <button className="rec-btn" onClick={mic.start}>🎙<span style={{ fontSize: ".8rem" }}>マイクを開く</span></button>
        )}
        <div className="cap"><span className={`dot ${running ? "rec" : mic.on ? "on" : ""}`} />{running ? "記録中" : mic.on ? "待機中" : "停止中"}</div>
      </div>
      <label className="check">
        <input type="checkbox" checked={asrOn} onChange={(e) => setAsrOn(e.target.checked)} />
        <span>この端末で文字起こしする<br /><span className="dim">初回だけモデルをダウンロードします</span></span>
      </label>
      {asrOn && <p className="dim" style={{ margin: "10px 4px 0" }}>{asrLabel(asr, pending)}</p>}
      <AsrPicker choice={choice} onChange={setChoice} />
      {(mic.error || err) && <p className="note" style={{ marginTop: 20 }}>{mic.error || err}</p>}
    </>
  );
}
