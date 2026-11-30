/**
 * 会議室の人感センサーからの「動き」の合図で、記録を始める・終えるかを決める(純粋なロジック)。
 *
 * 守ること:
 *  - 既定は manual(何もしない)。
 *  - 人感センサーだけを理由に、同意なく記録を始めない。
 *    auto は「事前の同意と掲示がある」とチェックされた部屋だけ。チェックが無ければ、始める前に確認を出す。
 *  - センサーは「人がいるか」しか見ない。誰が何をしたかの判断には使わない。
 *  - 自動で始めた記録だけを、自動で終える。手で始めた記録は、勝手に終えない。
 */
export type PresenceMode = "manual" | "confirm" | "auto";

export interface PresenceCfg {
  mode: PresenceMode;
  /** 参加者が事前に同意し、部屋に掲示している */
  consented: boolean;
  /** この回数以上の動きが、windowSec 秒の中にあれば「人がいる」 */
  minEvents: number;
  windowSec: number;
  /** 最後の動きから、この秒数たったら終える */
  stopAfterSec: number;
  /** 「始めない」と答えたあと、この秒数は聞き直さない */
  declineSec: number;
}

export const DEFAULT_PRESENCE_CFG: PresenceCfg = {
  mode: "manual",
  consented: false,
  minEvents: 3,
  windowSec: 60,
  stopAfterSec: 180,
  declineSec: 600,
};

export interface PresenceState {
  motions: number[]; // 動きの時刻(ms)。windowSec より古いものは捨てる
  lastMotion: number | null;
  pending: boolean; // 「記録を始めますか」を出している
  declinedUntil: number;
  autoStarted: boolean;
  autoStopped: boolean;
}

export const newPresence = (): PresenceState => ({
  motions: [], lastMotion: null, pending: false, declinedUntil: 0, autoStarted: false, autoStopped: false,
});

export function recordMotion(s: PresenceState, now: number, cfg: PresenceCfg): PresenceState {
  const keep = s.motions.filter((t) => now - t <= cfg.windowSec * 1000);
  return { ...s, motions: [...keep.slice(-200), now], lastMotion: now };
}

export type Action = "none" | "start" | "ask" | "stop";

export function decide(s: PresenceState, running: boolean, now: number, cfg: PresenceCfg): Action {
  if (cfg.mode === "manual") return "none";
  if (!running) {
    if (s.pending || now < s.declinedUntil) return "none";
    const recent = s.motions.filter((t) => now - t <= cfg.windowSec * 1000).length;
    if (recent < cfg.minEvents) return "none";
    return cfg.mode === "auto" && cfg.consented ? "start" : "ask";
  }
  if (s.autoStarted && s.lastMotion !== null && now - s.lastMotion >= cfg.stopAfterSec * 1000) return "stop";
  return "none";
}
