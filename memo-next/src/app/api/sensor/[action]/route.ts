import { NextResponse } from "next/server";
import { ownScenes, ownWords, rolesFor, type Relation } from "@/lib/harass-link";
import { resolveHarassUrl } from "@/lib/llm-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * harass-buster(センサー・解析)への、狭い橋。同じPCのサーバーだけ。
 * 本人(A)のトークンで、本人の分のビューだけを取る。相手(B)の身体のデータは、ここを通らない。
 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KEY = /^seg:\d{1,6}$/;
const ME = "A";

type Ctx = { params: Promise<{ action: string }> };

async function hb(path: string, init?: RequestInit): Promise<Response> {
  const base = resolveHarassUrl(process.env.HARASS_BUSTER_URL);
  const token = process.env.HARASS_BUSTER_TOKEN_A;
  return fetch(new URL(path, base), {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { "X-Person-Token": token } : {}) },
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
}

const fail = (error: string, status = 502) => NextResponse.json({ error }, { status });
const down = () => fail("harass-buster のサーバーにつながりません。センサー側のサーバーを起動してください", 503);

export async function GET(req: Request, { params }: Ctx) {
  const { action } = await params;
  try {
    if (action === "status") {
      const r = await hb("/api/status");
      if (!r.ok) return fail(`センサー側が ${r.status} を返しました`);
      const j = (await r.json()) as { session: unknown; devices: Record<string, { connected_recently?: boolean; loss_ratio?: number | null; ppg_contact?: unknown }> };
      return NextResponse.json({ available: true, session: j.session, devices: j.devices });
    }
    if (action === "job") {
      // AI分類の進み具合。会話の文字と、ジョブの状態だけ(身体のデータは含まれない)
      const sid = new URL(req.url).searchParams.get("session") ?? "";
      if (!SESSION_ID.test(sid)) return fail("session が不正です", 400);
      const r = await hb(`/api/sessions/${sid}/timeline`);
      if (!r.ok) return fail(`センサー側が ${r.status} を返しました`);
      const j = (await r.json()) as { jobs?: { classify?: { state?: string; error?: string } | null } };
      return NextResponse.json({ state: j.jobs?.classify?.state ?? "none", error: j.jobs?.classify?.error ?? null });
    }
    if (action === "me") {
      const sid = new URL(req.url).searchParams.get("session") ?? "";
      if (!SESSION_ID.test(sid)) return fail("session が不正です", 400);
      const r = await hb(`/api/me/${ME}/sessions/${sid}/timeline`);
      if (r.status === 401) return fail("本人のトークンが違います（HARASS_BUSTER_TOKEN_A）", 401);
      if (!r.ok) return fail(`センサー側が ${r.status} を返しました`);
      const view = await r.json();
      const cands = view.candidates as { coverage?: Record<string, unknown>; periods?: unknown[] } | null;
      return NextResponse.json({
        ready: !!cands,
        ai: view.analysis ? { engine: view.analysis.engine, candidateLevel: view.analysis.candidate_level } : null,
        ownWords: ownWords(view, ME),
        scenes: ownScenes(view, ME),
        coverage: cands?.coverage?.[ME] ?? null,
        selfReport: view.self_report ?? {},
      });
    }
  } catch {
    return down();
  }
  return fail("not found", 404);
}

export async function POST(req: Request, { params }: Ctx) {
  const { action } = await params;
  try {
    if (action === "start") {
      // 同意の確認は、記録画面でとる。ここでは、同意があると言われたときだけ始める
      const body = (await req.json().catch(() => ({}))) as { consent?: boolean };
      if (body.consent !== true) return fail("参加者の同意が確認できません", 400);
      const r = await hb("/api/sessions", { method: "POST", body: JSON.stringify({ record_audio: false, consent_confirmed: true, note: "harass-memo" }) });
      if (!r.ok) return fail(`センサー側が始められませんでした (${r.status}): ${(await r.text()).slice(0, 120)}`, 409);
      const j = (await r.json()) as { session_id: string; start_unix_ms: number };
      return NextResponse.json({ sessionId: j.session_id, startUnixMs: j.start_unix_ms });
    }
    if (action === "stop") {
      const r = await hb("/api/sessions/stop", { method: "POST" });
      return r.ok ? NextResponse.json({ ok: true }) : fail(`センサー側が止められませんでした (${r.status})`, 409);
    }
    if (action === "classify") {
      // 会話の「文字だけ」を、このPCのローカルLLM(exo)で読む（センサー側 server/ 経由）。毎回、本人の明示的な同意があるときだけ
      const body = (await req.json().catch(() => ({}))) as { session?: string; relation?: string; consent?: boolean };
      if (body.consent !== true) return fail("文字をAIで読むことへの同意が確認できません", 400);
      if (!body.session || !SESSION_ID.test(body.session)) return fail("bad request", 400);
      const rel = (["other_boss", "self_boss", "peer", "unknown"].includes(body.relation ?? "") ? body.relation : "unknown") as Relation;
      const r = await hb(`/api/sessions/${body.session}/classify`, { method: "POST", body: JSON.stringify({ roles: rolesFor(rel) }) });
      if (r.status === 409) {
        const t = await r.text();
        return fail(t.includes("exo") ? "ローカルLLM（exo）に接続できません。自分のPCでexoを起動し、モデルを読み込んでください" : `AI分類を始められませんでした: ${t.slice(0, 120)}`, 409);
      }
      return r.ok ? NextResponse.json({ state: "running" }) : fail(`AI分類を始められませんでした (${r.status})`);
    }
    if (action === "import") {
      const body = (await req.json()) as { sessionId?: string; segments?: unknown[] };
      if (!body.sessionId || !SESSION_ID.test(body.sessionId) || !Array.isArray(body.segments)) return fail("bad request", 400);
      const r = await hb(`/api/sessions/${body.sessionId}/import-transcript`, { method: "POST", body: JSON.stringify({ engine: "harass-memo", segments: body.segments }) });
      return r.ok ? NextResponse.json(await r.json()) : fail(`取り込めませんでした (${r.status}): ${(await r.text()).slice(0, 120)}`, 409);
    }
  } catch {
    return down();
  }
  return fail("not found", 404);
}

/** 本人の評価。本人(A)のものだけを書く。上書きや再考を促すことはしない */
export async function PUT(req: Request, { params }: Ctx) {
  const { action } = await params;
  if (action !== "self-report") return fail("not found", 404);
  try {
    const body = (await req.json()) as { session?: string; key?: string; answer?: string | null; note?: string };
    if (!body.session || !SESSION_ID.test(body.session) || !body.key || !KEY.test(body.key)) return fail("bad request", 400);
    if (body.answer !== null && !["discomfort", "no_discomfort", "unsure"].includes(body.answer ?? "")) return fail("bad request", 400);
    const r = await hb(`/api/me/${ME}/sessions/${body.session}/self-report/${body.key}`, { method: "PUT", body: JSON.stringify({ answer: body.answer, note: body.note }) });
    return r.ok ? NextResponse.json(await r.json()) : fail(`保存できませんでした (${r.status})`, 409);
  } catch {
    return down();
  }
}
