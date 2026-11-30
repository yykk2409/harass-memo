"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { normalizePcm, resolveTier, type AsrChoice } from "@/lib/asr-tiers";
import { getSettings, putSettings } from "@/lib/db";
import { Transcriber, type AsrState } from "@/lib/transcribe-client";
import { Segmenter, type Utterance } from "@/lib/vad";
import { useMic } from "./useMic";

const MAX_PENDING = 8;

/**
 * 部屋に参加する端末の共通部分。マイクの音量を送り、(オンなら)この端末の中で文字起こしして、
 * できた文字だけを送る。音声は端末の外に出さない。
 */
export function useRoomMic(code: string, side: "A" | "B") {
  const [running, setRunning] = useState(false);
  const [asrOn, setAsrOnState] = useState(false);
  const [asr, setAsr] = useState<AsrState>({ phase: "off" });
  const [pending, setPending] = useState(0);
  const [choice, setChoiceState] = useState<AsrChoice>("auto");
  const [err, setErr] = useState("");
  const runningRef = useRef(false);
  const seg = useRef(new Segmenter());
  const tr = useRef<Transcriber | null>(null);
  const pend = useRef(0);
  const sideRef = useRef(side);
  sideRef.current = side;
  const codeRef = useRef(code);
  codeRef.current = code;

  const post = useCallback((body: unknown) =>
    fetch(`/api/room/${codeRef.current}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), []);

  const handle = useCallback((u: Utterance) => {
    const t = tr.current;
    if (!t || pend.current >= MAX_PENDING) return;
    pend.current++;
    setPending(pend.current);
    void t.transcribe(normalizePcm(u.pcm)).then(async (text) => {
      pend.current--;
      setPending(pend.current);
      if (text.trim()) await post({ side: sideRef.current, utterance: { startMs: u.startMs, endMs: u.endMs, text } }).catch(() => {});
    });
  }, [post]);

  const mic = useMic(
    async (localMs, db) => {
      if (!codeRef.current) return;
      try {
        const r = await post({ side: sideRef.current, localMs, db });
        if (!r.ok) return setErr("部屋につながりません");
        setErr("");
        const now = ((await r.json()) as { running: boolean }).running;
        if (runningRef.current && !now) seg.current.flush().forEach(handle); // 終わった: 途中の発話も文字にする
        runningRef.current = now;
        setRunning(now);
      } catch {
        setErr("部屋につながりません");
      }
    },
    (chunk, endMs) => {
      if (runningRef.current && tr.current) seg.current.feed(chunk, endMs).forEach(handle);
    },
  );

  useEffect(() => { void getSettings().then((st) => setChoiceState(st.asr)); }, []);

  const start = useCallback((c: AsrChoice) => {
    tr.current?.close();
    const t = new Transcriber(resolveTier(c, typeof navigator !== "undefined" && "gpu" in navigator));
    t.onState = setAsr;
    tr.current = t;
  }, []);

  const setAsrOn = useCallback((on: boolean) => {
    setAsrOnState(on);
    if (on) start(choice);
    else if (tr.current) {
      tr.current.close();
      tr.current = null;
      setAsr({ phase: "off" });
    }
  }, [choice, start]);

  /** 精度(モデルの大きさ)を変える。オンのときは、読み込み直す */
  const setChoice = useCallback(async (c: AsrChoice) => {
    setChoiceState(c);
    await putSettings({ ...(await getSettings()), asr: c });
    if (tr.current) start(c);
  }, [start]);

  useEffect(() => () => tr.current?.close(), []);
  return { mic, running, asrOn, setAsrOn, asr, pending, err, choice, setChoice };
}

export function asrLabel(a: AsrState, pending: number): string {
  switch (a.phase) {
    case "off": return "";
    case "loading": return a.progress ? `文字起こしのモデルを準備中 ${Math.round(a.progress)}%` : "文字起こしのモデルを準備中";
    case "ready": return pending ? `文字にしています（${pending}件待ち）` : "文字起こし オン";
    case "error": return `文字起こしを始められません: ${a.message}`;
  }
}
