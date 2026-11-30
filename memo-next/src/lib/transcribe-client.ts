"use client";

import { TIERS, type AsrTier } from "./asr-tiers";

export type AsrState =
  | { phase: "off" }
  | { phase: "loading"; progress: number }
  | { phase: "ready" }
  | { phase: "error"; message: string };

/** Whisperワーカーの薄い包み。同時に1件ずつ順番に処理する。 */
export class Transcriber {
  private w: Worker;
  private next = 1;
  private waiting = new Map<number, (t: string) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  onState: (s: AsrState) => void = () => {};
  private ready: Promise<boolean>;
  private resolveReady!: (ok: boolean) => void;

  tier: AsrTier;
  constructor(tier: AsrTier) {
    this.tier = tier;
    this.w = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
    this.ready = new Promise<boolean>((r) => (this.resolveReady = r));
    this.onState({ phase: "loading", progress: 0 });
    this.w.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: string; id?: number; text?: string; progress?: number; message?: string };
      if (m.type === "progress" && typeof m.progress === "number") this.onState({ phase: "loading", progress: m.progress });
      else if (m.type === "ready") {
        this.resolveReady(true);
        this.onState({ phase: "ready" });
      }
      else if (m.type === "result" && m.id !== undefined) {
        this.waiting.get(m.id)?.(m.text ?? "");
        this.waiting.delete(m.id);
      } else if (m.type === "error") {
        if (m.id !== undefined) {
          this.waiting.get(m.id)?.("");
          this.waiting.delete(m.id);
        } else if (this.tier === "accurate") {
          // GPUで読み込めなかったら、標準に切り替える
          this.tier = "balanced";
          this.load();
        } else {
          this.resolveReady(false);
          this.onState({ phase: "error", message: m.message ?? "読み込めませんでした" });
        }
      }
    };
    this.load();
  }

  private load() {
    const t = TIERS[this.tier];
    this.onState({ phase: "loading", progress: 0 });
    this.w.postMessage({ type: "load", model: t.model, device: t.device, dtype: t.dtype, beams: t.beams });
  }

  transcribe(pcm: Float32Array): Promise<string> {
    const run = () =>
      this.ready.then((ok) => new Promise<string>((resolve) => {
        if (!ok) return resolve("");
        const id = this.next++;
        this.waiting.set(id, resolve);
        this.w.postMessage({ type: "run", id, pcm }, [pcm.buffer]);
      }));
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  close() {
    this.w.terminate();
  }
}
