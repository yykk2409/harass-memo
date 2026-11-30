/**
 * 16 kHz のPCMを小さな塊で受け取り、「ひと続きの発話」に切り出す。
 * 床(ふだんの雑音)より十分大きい塊が続く間を発話とし、少し静かな時間が続いたら区切る。
 */
export const SAMPLE_RATE = 16000;

export interface Utterance {
  pcm: Float32Array;
  startMs: number; // 端末の時計(Date.now)
  endMs: number;
}

export interface SegmenterOptions {
  speechDb: number; // 床からこれ以上高ければ声
  endSilenceMs: number;
  minSpeechMs: number;
  maxMs: number;
  prerollMs: number;
}

const DEFAULTS: SegmenterOptions = { speechDb: 10, endSilenceMs: 900, minSpeechMs: 400, maxMs: 20000, prerollMs: 400 };

const rmsDb = (x: Float32Array) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return 20 * Math.log10(Math.sqrt(s / Math.max(1, x.length)) + 1e-9);
};

interface Piece { pcm: Float32Array; startMs: number; endMs: number }

export class Segmenter {
  private o: SegmenterOptions;
  private floor: number | null = null;
  private pre: Piece[] = [];
  private cur: Piece[] = [];
  private silenceMs = 0;
  private speechMs = 0;

  constructor(o: Partial<SegmenterOptions> = {}) {
    this.o = { ...DEFAULTS, ...o };
  }

  /** chunk を渡す。endWallMs はその塊の終わりの端末時刻。出来上がった発話を返す。 */
  feed(chunk: Float32Array, endWallMs: number): Utterance[] {
    const dur = (chunk.length / SAMPLE_RATE) * 1000;
    const piece: Piece = { pcm: chunk, startMs: endWallMs - dur, endMs: endWallMs };
    const db = rmsDb(chunk);
    // 床: 下がるときは素早く、上がるときはごくゆっくり
    this.floor = this.floor === null ? db : db < this.floor ? db : this.floor + (db - this.floor) * 0.005;
    const speech = db > this.floor + this.o.speechDb && db > -60;
    const out: Utterance[] = [];

    if (this.cur.length === 0) {
      if (!speech) {
        this.pre.push(piece);
        const len = () => this.pre.reduce((t, q) => t + (q.endMs - q.startMs), 0);
        while (this.pre.length > 1 && len() - (this.pre[0].endMs - this.pre[0].startMs) >= this.o.prerollMs) this.pre.shift();
        return out;
      }
      this.cur = [...this.pre, piece];
      this.pre = [];
      this.silenceMs = 0;
      this.speechMs = dur;
      return out;
    }

    this.cur.push(piece);
    if (speech) {
      this.silenceMs = 0;
      this.speechMs += dur;
    } else {
      this.silenceMs += dur;
    }
    const length = this.cur[this.cur.length - 1].endMs - this.cur[0].startMs;
    if (this.silenceMs >= this.o.endSilenceMs || length >= this.o.maxMs) {
      const u = this.finish();
      if (u) out.push(u);
    }
    return out;
  }

  /** 途中の発話を出して終える(記録を止めたときなど) */
  flush(): Utterance[] {
    const u = this.cur.length ? this.finish() : null;
    return u ? [u] : [];
  }

  private finish(): Utterance | null {
    const pieces = this.cur;
    const speechMs = this.speechMs;
    this.cur = [];
    this.pre = [];
    this.silenceMs = 0;
    this.speechMs = 0;
    if (speechMs < this.o.minSpeechMs) return null;
    const n = pieces.reduce((s, p) => s + p.pcm.length, 0);
    const pcm = new Float32Array(n);
    let k = 0;
    for (const p of pieces) { pcm.set(p.pcm, k); k += p.pcm.length; }
    return { pcm, startMs: pieces[0].startMs, endMs: pieces[pieces.length - 1].endMs };
  }
}
