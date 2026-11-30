import { clockOffset, refineLag, shift, toGrid, type Chunk } from "@/lib/align";
import { DEFAULT_PRESENCE_CFG, decide, newPresence, recordMotion, type PresenceCfg, type PresenceMode, type PresenceState } from "@/lib/presence";
import { FRAME_MS, diarize, summarize, type Diarization, type Stats } from "@/lib/diarize";

// 部屋はこのサーバーのメモリにだけ置く。音声は受け取らず、50msごとの音量(dB)だけ。
// 結果は取りに来た画面が自分のブラウザに保存し、サーバー側は1時間で消える。

export type Side = "A" | "B";

interface Room {
  code: string;
  createdAt: number;
  running: boolean;
  startedAt: number | null;
  stoppedAt: number | null;
  seen: Record<Side, number | null>; // 最後に届いた時刻
  chunks: Record<Side, Chunk[]>;
  utterances: Utterance[];
  result: MeetingResult | null;
  /** 会議室の人感センサーによる自動開始(既定は手動のみ) */
  presenceCfg: PresenceCfg;
  presence: PresenceState;
}

/** 端末が文字にした1発話。時刻は端末の時計 */
export interface Utterance { side: Side; startMs: number; endMs: number; text: string }

export interface Line {
  side: Side;
  startMs: number; // 面談の開始からの時間
  endMs: number;
  text: string;
  /** 2台の音量から、ほぼ同時に話していたと見られる発話 */
  overlap: boolean;
}

export interface MeetingResult {
  durationMs: number;
  diarization: Diarization;
  stats: Stats;
  /** 時間合わせで動かしたフレーム数 */
  lagFrames: number;
}

const g = globalThis as unknown as { __rooms?: Map<string, Room> };
const rooms = (g.__rooms ??= new Map<string, Room>());
const TTL = 60 * 60 * 1000;
const MAX_CHUNKS = 20000;

function sweep(now: number) {
  for (const [k, r] of rooms) if (now - r.createdAt > TTL) rooms.delete(k);
}

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

export function createRoom(now = Date.now()): string {
  sweep(now);
  const code = newCode();
  rooms.set(code, {
    code, createdAt: now, running: false, startedAt: null, stoppedAt: null,
    seen: { A: null, B: null }, chunks: { A: [], B: [] }, utterances: [], result: null, presenceCfg: { ...DEFAULT_PRESENCE_CFG }, presence: newPresence(),
  });
  return code;
}

export const getRoom = (code: string) => rooms.get(code);

export function status(r: Room, now = Date.now()) {
  const alive = (s: Side) => r.seen[s] !== null && now - (r.seen[s] as number) < 5000;
  return {
    running: r.running,
    joined: { A: alive("A"), B: alive("B") },
    startedAtMs: r.startedAt,
    elapsedMs: r.startedAt ? (r.stoppedAt ?? now) - r.startedAt : 0,
    done: r.result !== null,
    presence: {
      mode: r.presenceCfg.mode,
      consented: r.presenceCfg.consented,
      pending: r.presence.pending,
      autoStarted: r.presence.autoStarted,
      autoStopped: r.presence.autoStopped,
      recentMotions: r.presence.motions.filter((t) => now - t <= r.presenceCfg.windowSec * 1000).length,
      lastMotionAgoMs: r.presence.lastMotion === null ? null : now - r.presence.lastMotion,
    },
  };
}

export function start(r: Room, now = Date.now()) {
  if (r.running) return;
  r.chunks = { A: [], B: [] };
  r.utterances = [];
  r.result = null;
  r.running = true;
  r.startedAt = now;
  r.stoppedAt = null;
}

export function ingest(r: Room, side: Side, localMs: number, db: number[], now = Date.now()) {
  r.seen[side] = now;
  if (!r.running || db.length === 0) return;
  if (r.chunks[side].length >= MAX_CHUNKS) return;
  r.chunks[side].push({ localMs, db, arrivedMs: now });
}

export function stop(r: Room, now = Date.now()): MeetingResult {
  if (r.running) {
    r.running = false;
    r.stoppedAt = now;
  }
  if (r.result) return r.result;
  r.result = analyze(r);
  return r.result;
}

interface Prepared { origin: number; offsets: Record<Side, number>; lagFrames: number; frames: number; d: Diarization }

function prepare(r: Room): Prepared | null {
  const oa = clockOffset(r.chunks.A), ob = clockOffset(r.chunks.B);
  const first = (cs: Chunk[], o: number) => (cs.length ? Math.min(...cs.map((c) => c.localMs)) + o : Infinity);
  const last = (cs: Chunk[], o: number) => (cs.length ? Math.max(...cs.map((c) => c.localMs + c.db.length * FRAME_MS)) + o : -Infinity);
  const origin = Math.min(first(r.chunks.A, oa), first(r.chunks.B, ob));
  const end = Math.max(last(r.chunks.A, oa), last(r.chunks.B, ob));
  if (!Number.isFinite(origin) || end <= origin) return null;
  const frames = Math.ceil((end - origin) / FRAME_MS);
  const a = toGrid(r.chunks.A, oa, origin, frames);
  let b = toGrid(r.chunks.B, ob, origin, frames);
  // サーバー時刻だけでは残る小さなずれを、音量の形で直す(十分に似ているときだけ)
  const { lag, score } = refineLag(a, b);
  let lagFrames = 0;
  if (score > 0.3 && lag !== 0) {
    b = shift(b, lag);
    lagFrames = lag;
  }
  return { origin, offsets: { A: oa, B: ob }, lagFrames, frames, d: diarize(a, b) };
}

const EMPTY: Diarization = { segments: [], separable: false, centers: { a: 0, b: 0 }, frames: 0 };

function analyze(r: Room): MeetingResult {
  const p = prepare(r);
  if (!p) return { durationMs: 0, diarization: EMPTY, stats: summarize(EMPTY), lagFrames: 0 };
  return { durationMs: p.frames * FRAME_MS, diarization: p.d, stats: summarize(p.d), lagFrames: p.lagFrames };
}

// --- 文字起こし ---
// Whisperは気をつけないと、無音に定型句を出す。短すぎるものと、よく出る定型句は捨てる。
const HALLUCINATIONS = ["ご視聴ありがとうございました", "ご視聴ありがとうございます", "チャンネル登録", "ありがとうございました。", "おやすみなさい"];

export function cleanText(t: string): string {
  const x = t.replace(/\s+/g, " ").trim();
  if (x.length < 2) return "";
  if (HALLUCINATIONS.some((h) => x === h || x === h.replace(/。$/, ""))) return "";
  return x;
}

export function addUtterance(r: Room, u: Utterance) {
  const text = cleanText(u.text);
  if (!text || r.utterances.length > 5000) return;
  r.utterances.push({ ...u, text });
}

/**
 * 各端末が自分のマイクで文字にした発話を、2台の音量から推定した話者と照らし合わせる。
 * 相手の声が自分の端末に回り込んで文字になったものは、推定した話者が相手なので捨てる。
 * 分離が当てにならないとき(separable=false)は、端末ごとにそのまま出す。
 */
export function buildTranscript(r: Room): Line[] {
  const p = r.chunks.A.length + r.chunks.B.length > 0 ? prepare(r) : null;
  const lines: Line[] = [];
  for (const u of r.utterances) {
    const base = p ? p.origin : 0;
    const off = p ? p.offsets[u.side] : 0;
    const lag = p && u.side === "B" ? p.lagFrames * FRAME_MS : 0;
    const startMs = u.startMs + off + lag - base;
    const endMs = u.endMs + off + lag - base;
    let overlap = false;
    if (p && p.d.separable) {
      const share: Record<string, number> = { A: 0, B: 0, O: 0 };
      for (const s of p.d.segments) {
        const o = Math.min(endMs, s.endMs) - Math.max(startMs, s.startMs);
        if (o > 0) share[s.who] += o;
      }
      const best = (["A", "B", "O"] as const).reduce((x, y) => (share[y] > share[x] ? y : x));
      if (share[best] > 0) {
        if (best === "O") overlap = true;
        else if (best !== u.side) continue; // 相手の声の回り込み
      }
    }
    lines.push({ side: u.side, startMs: Math.max(0, startMs), endMs: Math.max(0, endMs), text: u.text, overlap });
  }
  return lines.sort((x, y) => x.startMs - y.startMs);
}

// --- 会議室の人感センサー ---

export function arm(r: Room, mode: PresenceMode, consented: boolean, now = Date.now()) {
  r.presenceCfg = { ...r.presenceCfg, mode, consented: mode === "manual" ? false : consented };
  // 設定を変えた時点より前の動きでは、始めない(同意のチェックを入れた瞬間に、記録が始まらないように)
  r.presence = { ...r.presence, pending: false, declinedUntil: 0, motions: [] };
  tick(r, now);
}

/** センサーの「動いた」。受け取ったら、始める・聞く・終えるを決める */
export function motion(r: Room, now = Date.now()) {
  r.presence = recordMotion(r.presence, now, r.presenceCfg);
  tick(r, now);
}

/** 時間が進んだときの判定。状態を取りに来たときにも呼ぶ(サーバーに時計は持たせない) */
export function tick(r: Room, now = Date.now()) {
  const act = decide(r.presence, r.running, now, r.presenceCfg);
  if (act === "start") {
    start(r, now);
    r.presence = { ...r.presence, autoStarted: true, autoStopped: false, pending: false, motions: [] };
  } else if (act === "ask") {
    r.presence = { ...r.presence, pending: true };
  } else if (act === "stop") {
    stop(r, now);
    r.presence = { ...r.presence, autoStarted: false, autoStopped: true };
  }
}

/** 「記録を始めますか」への答え。始める場合も、終わりは動きが止まったときに自動で */
export function confirm(r: Room, accept: boolean, now = Date.now()) {
  if (!r.presence.pending) return;
  if (accept) {
    start(r, now);
    r.presence = { ...r.presence, pending: false, autoStarted: true, autoStopped: false, motions: [] };
  } else {
    r.presence = { ...r.presence, pending: false, declinedUntil: now + r.presenceCfg.declineSec * 1000 };
  }
}

export const resultOf = (r: Room): MeetingResult | null => r.result;
