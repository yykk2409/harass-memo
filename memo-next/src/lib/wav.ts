/** 16-bit PCM の WAV を Float32 に読む(精度比較用)。 */
export function parseWav(buf: ArrayBuffer): { pcm: Float32Array; sampleRate: number } {
  const v = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("WAVではありません");
  let o = 12, sampleRate = 16000, bits = 16, channels = 1;
  while (o + 8 <= v.byteLength) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === "fmt ") {
      channels = v.getUint16(o + 10, true);
      sampleRate = v.getUint32(o + 12, true);
      bits = v.getUint16(o + 22, true);
    } else if (id === "data") {
      if (bits !== 16 || channels !== 1) throw new Error("16bit モノラルのWAVだけ対応");
      const n = Math.floor(Math.min(size, v.byteLength - o - 8) / 2);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = v.getInt16(o + 8 + i * 2, true) / 32768;
      return { pcm, sampleRate };
    }
    o += 8 + size + (size % 2);
  }
  throw new Error("dataチャンクがありません");
}
