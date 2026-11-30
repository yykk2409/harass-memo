"use client";
import { useCallback, useEffect, useRef, useState } from "react";

const FRAME_MS = 50;

/** マイクを開き、50msごとの音量(dB)を onBatch に200msぶんずつ渡す。音声そのものは保存も送信もしない。 */
export function useMic(onBatch: (localMs: number, db: number[]) => void, onPcm?: (chunk: Float32Array, endMs: number) => void) {
  const [level, setLevel] = useState(0); // 0..1 メーター用
  const [error, setError] = useState("");
  const [on, setOn] = useState(false);
  const cleanup = useRef<() => void>(() => {});
  const cb = useRef(onBatch);
  cb.current = onBatch;
  const pcmCb = useRef(onPcm);
  pcmCb.current = onPcm;

  const stop = useCallback(() => {
    cleanup.current();
    cleanup.current = () => {};
    setOn(false);
    setLevel(0);
  }, []);

  const start = useCallback(async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const ctx = new AudioContext({ sampleRate: 16000 }); // 文字起こし用に16 kHzで受ける
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      src.connect(an);
      // 文字起こし用に、そのままのPCMも(この端末の中だけで)受け取る
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => pcmCb.current?.(new Float32Array(e.inputBuffer.getChannelData(0)), Date.now());
      const mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(sp);
      sp.connect(mute);
      mute.connect(ctx.destination);
      const buf = new Float32Array(an.fftSize);
      let batch: number[] = [];
      let batchStart = 0;
      const id = window.setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const db = Math.max(-100, 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-9));
        if (batch.length === 0) batchStart = Date.now();
        batch.push(Math.round(db * 10) / 10);
        setLevel(Math.min(1, Math.max(0, (db + 70) / 60)));
        if (batch.length >= 4) {
          cb.current(batchStart, batch);
          batch = [];
        }
      }, FRAME_MS);
      cleanup.current = () => {
        window.clearInterval(id);
        sp.onaudioprocess = null;
        sp.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      };
      setOn(true);
    } catch {
      setError("マイクを使えませんでした。許可と、https か localhost で開いているかを確かめてください");
    }
  }, []);

  useEffect(() => () => cleanup.current(), []);
  return { level, error, on, start, stop };
}
