/**
 * harass-memo(メモアプリ)と harass-buster(センサー・解析)をつなぐ、純粋な部分。
 *
 * メモアプリは、面談の文字と「誰が言ったか」を渡す。GSR・心拍の計測と、反応の見つけ方は、前と変えない。
 * 時間は、同じPCの時計(unix ms)でそろえる。
 */
export interface ImportSegment {
  start_ms: number; // センサーのセッション開始からのms
  end_ms: number;
  text: string;
  speaker: "A" | "B" | null;
  overlap: boolean;
}

export interface MemoLine {
  side: "A" | "B";
  startMs: number; // 面談(部屋)の開始からのms
  endMs?: number;
  text: string;
  overlap: boolean;
}

/** 発話の終わりが分からないとき、文字数から見積もる(1文字あたり150 ms、最低1秒) */
const estimatedLengthMs = (text: string) => Math.max(1000, text.length * 150);

/**
 * 面談(部屋)の開始時刻と、センサーのセッション開始時刻の差を引いて、センサーの時間軸に直す。
 * センサーのセッションが少し遅れて始まったときは、始まる前の分を切る。
 */
export function toImportSegments(lines: MemoLine[], roomStartedAtMs: number, sessionStartUnixMs: number): ImportSegment[] {
  const shift = roomStartedAtMs - sessionStartUnixMs;
  const out: ImportSegment[] = [];
  for (const l of lines) {
    const start = Math.round(l.startMs + shift);
    const end = Math.round((l.endMs && l.endMs > l.startMs ? l.endMs : l.startMs + estimatedLengthMs(l.text)) + shift);
    if (end <= 0 || !l.text.trim()) continue;
    out.push({ start_ms: Math.max(0, start), end_ms: Math.max(1, end), text: l.text.slice(0, 2000), speaker: l.side, overlap: l.overlap });
  }
  return out.sort((a, b) => a.start_ms - b.start_ms);
}

/** 面談の相手との関係。AIが「優越的な関係」を読むための手がかり(自由な文は渡さず、選択肢だけ) */
export type Relation = "other_boss" | "self_boss" | "peer" | "unknown";

export const RELATION_LABEL: Record<Relation, string> = {
  other_boss: "相手が上司（自分は部下）",
  self_boss: "自分が上司（相手は部下）",
  peer: "同僚・対等",
  unknown: "分からない・書かない",
};

export function rolesFor(rel: Relation): { A: string; B: string } {
  switch (rel) {
    case "other_boss": return { A: "部下（立場が下）", B: "上司（優越的な立場）" };
    case "self_boss": return { A: "上司（優越的な立場）", B: "部下（立場が下）" };
    case "peer": return { A: "同僚（対等）", B: "同僚（対等）" };
    default: return { A: "立場は不明", B: "立場は不明" };
  }
}

export const TYPE_LABELS: Record<string, string> = {
  mental_attack: "精神的な攻撃",
  isolation: "人間関係からの切り離し",
  excessive_demand: "過大な要求",
  insufficient_demand: "過小な要求",
  privacy_intrusion: "個の侵害",
  physical_threat: "身体的な攻撃",
  interruption_pressure: "遮り・圧力",
};

/** 本人の画面に出す場面(自分が聞き手の場面) */
export interface OwnScene {
  segmentId: number;
  startMs: number;
  text: string;
  speaker: string | null;
  signals: ("gsr" | "hr")[];
  notes: string[];
  category: string | null;
  /** AIの段階(0〜3)。AIを使っていないときは null */
  level: number | null;
  /** 聞き手(あなた)に反応があったとき、表示上の優先度。AIの段階そのものは変えない */
  displayLevel: number | null;
  types: string[];
  reason: string;
}

/** あなたの発言を、AIが読んだ目安(言い方を見直す参考) */
export interface OwnWord {
  segmentId: number;
  startMs: number;
  text: string;
  level: number;
  types: string[];
  reason: string;
}

interface ViewRow { segment_id: number; speaker?: string | null; listener?: string | null; category?: string | null; level?: number | null; display_level?: number | null; reactions?: { source?: string }[]; notes?: string[] }
interface ViewSeg { id: number; start_ms: number; text: string; speaker?: string | null }
interface AiItem { segment_id: number; level: number; types?: string[]; reason?: string }
interface View {
  transcript?: { segments?: ViewSeg[] } | null;
  candidates?: { rows?: ViewRow[] } | null;
  analysis?: { items?: AiItem[]; candidate_level?: number } | null;
}

export function ownScenes(view: View, person: "A" | "B"): OwnScene[] {
  const segs = new Map((view.transcript?.segments ?? []).map((s) => [s.id, s]));
  const ai = new Map((view.analysis?.items ?? []).map((i) => [i.segment_id, i]));
  const out: OwnScene[] = [];
  for (const r of view.candidates?.rows ?? []) {
    if (r.listener !== person || !r.category) continue; // 自分が聞き手で、候補になった場面だけ
    const seg = segs.get(r.segment_id);
    if (!seg) continue;
    const j = ai.get(r.segment_id);
    out.push({
      segmentId: r.segment_id,
      startMs: seg.start_ms,
      text: seg.text,
      speaker: seg.speaker ?? null,
      // 「反応は検出されず」(発言由来)の場面には、反応の印を出さない。
      // 両者が同時に反応した場面は、外部の要因かもしれないため、反応として数えず、相手の反応も推測させない
      signals: r.category === "audio_only" ? [] : [...new Set((r.reactions ?? []).map((x) => (x.source === "hr" ? "hr" : "gsr") as "gsr" | "hr"))],
      // 反応の印を出さない場面では、反応の有無をにおわせる注も出さない
      notes: (r.notes ?? []).filter((n) => r.category !== "audio_only" || !n.includes("反応")),
      category: r.category,
      level: r.level ?? j?.level ?? null,
      displayLevel: r.display_level ?? null,
      types: j?.types ?? [],
      reason: j?.reason ?? "",
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** 自分の発言のうち、AIが見直しの候補(段階2以上)とみたもの。段階や分類は、相手の体からは作られない */
export function ownWords(view: View, person: "A" | "B"): OwnWord[] {
  const min = view.analysis?.candidate_level ?? 2;
  const items = new Map((view.analysis?.items ?? []).map((i) => [i.segment_id, i]));
  const out: OwnWord[] = [];
  for (const s of view.transcript?.segments ?? []) {
    if (s.speaker !== person) continue;
    const j = items.get(s.id);
    if (!j || j.level < min) continue;
    out.push({ segmentId: s.id, startMs: s.start_ms, text: s.text, level: j.level, types: j.types ?? [], reason: j.reason ?? "" });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}
