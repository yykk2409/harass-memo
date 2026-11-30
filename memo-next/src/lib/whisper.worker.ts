/// <reference lib="webworker" />
// ブラウザの中でWhisperを動かす。音声はこのワーカーの外に出ない。
// 初回だけ、モデルのファイルをダウンロードする(以後はブラウザのキャッシュ)。
import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;

type In =
  | { type: "load"; model: string; device: "webgpu" | "wasm"; dtype: string | Record<string, string>; beams: number }
  | { type: "run"; id: number; pcm: Float32Array };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let asr: any = null;
let beams = 1;

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.type === "load") {
      beams = m.beams;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      asr = await (pipeline as any)("automatic-speech-recognition", m.model, {
        device: m.device,
        dtype: m.dtype,
        progress_callback: (p: { status: string; progress?: number }) => post({ type: "progress", status: p.status, progress: p.progress }),
      });
      post({ type: "ready" });
    } else if (m.type === "run") {
      if (!asr) throw new Error("not loaded");
      const out = await asr(m.pcm, {
        language: "japanese",
        task: "transcribe",
        chunk_length_s: 30,
        return_timestamps: false,
        num_beams: beams,
      });
      post({ type: "result", id: m.id, text: (Array.isArray(out) ? out[0].text : out.text) as string });
    }
  } catch (err) {
    post({ type: "error", id: (m as { id?: number }).id, message: String((err as Error)?.message ?? err) });
  }
};
