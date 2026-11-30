export type AsrChoice = "auto" | "accurate" | "balanced" | "fast";
export type AsrTier = Exclude<AsrChoice, "auto">;

export interface TierConfig {
  model: string;
  device: "webgpu" | "wasm";
  dtype: string | Record<string, string>;
  beams: number;
  label: string;
  size: string;
}

// 日本語では、モデルが大きいほど認識が良くなる。小さいモデル(base)は誤りが多い。
export const TIERS: Record<AsrTier, TierConfig> = {
  accurate: {
    model: "onnx-community/whisper-large-v3-turbo",
    device: "webgpu",
    dtype: { encoder_model: "fp16", decoder_model_merged: "q4" },
    beams: 2,
    label: "高精度（large-v3-turbo・GPU）",
    size: "約0.8GB",
  },
  balanced: { model: "onnx-community/whisper-small", device: "wasm", dtype: "q8", beams: 1, label: "標準（small）", size: "約0.25GB" },
  fast: { model: "onnx-community/whisper-base", device: "wasm", dtype: "q8", beams: 1, label: "速い（base・精度は低め）", size: "約0.1GB" },
};

export const CHOICE_LABEL: Record<AsrChoice, string> = {
  auto: "自動（GPUがあれば高精度）",
  accurate: TIERS.accurate.label,
  balanced: TIERS.balanced.label,
  fast: TIERS.fast.label,
};

export function resolveTier(choice: AsrChoice, hasWebGpu: boolean): AsrTier {
  if (choice === "auto") return hasWebGpu ? "accurate" : "balanced";
  if (choice === "accurate" && !hasWebGpu) return "balanced"; // GPUが無ければ標準にする
  return choice;
}

/** 認識の前に、音の大きさをそろえる(生のマイクは小さいことが多い) */
export function normalizePcm(pcm: Float32Array, target = 0.9, maxGain = 20): Float32Array {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (peak < 1e-4) return pcm;
  const g = Math.min(target / peak, maxGain);
  if (Math.abs(g - 1) < 0.05) return pcm;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * g;
  return out;
}
