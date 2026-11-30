import { NextResponse } from "next/server";
import { addUtterance, arm, buildTranscript, confirm, getRoom, ingest, motion, resultOf, start, status, stop, tick, type Side } from "@/server/rooms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ code: string }> };

export async function GET(_: Request, { params }: Ctx) {
  const r = getRoom((await params).code);
  if (!r) return NextResponse.json({ error: "部屋が見つかりません" }, { status: 404 });
  tick(r); // 時間が進んだときの自動の判定(自動で終える等)
  return NextResponse.json(status(r));
}

/** body: {action:"start"|"stop"} か {side, localMs, db:number[]} */
export async function POST(req: Request, { params }: Ctx) {
  const r = getRoom((await params).code);
  if (!r) return NextResponse.json({ error: "部屋が見つかりません" }, { status: 404 });
  let body: { motion?: boolean; mode?: string; consented?: boolean; accept?: boolean; action?: string; side?: string; localMs?: number; db?: unknown; utterance?: { startMs?: number; endMs?: number; text?: string } };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  // 会議室の人感センサーからの合図。動きだけを受け取り、誰が何をしたかは扱わない
  if (body.motion === true) {
    motion(r);
    return NextResponse.json(status(r));
  }
  if (body.action === "arm") {
    const mode = body.mode === "confirm" || body.mode === "auto" ? body.mode : "manual";
    arm(r, mode, body.consented === true);
    return NextResponse.json(status(r));
  }
  if (body.action === "confirm") {
    confirm(r, body.accept === true);
    return NextResponse.json(status(r));
  }
  if (body.action === "result") return NextResponse.json({ ...status(r), result: resultOf(r) });
  if (body.action === "start") {
    start(r);
    return NextResponse.json(status(r));
  }
  if (body.action === "stop") {
    return NextResponse.json({ ...status(r), result: stop(r) });
  }
  if ((body.side === "A" || body.side === "B") && body.utterance) {
    const u = body.utterance;
    if (typeof u.startMs === "number" && typeof u.endMs === "number" && typeof u.text === "string") {
      addUtterance(r, { side: body.side, startMs: u.startMs, endMs: u.endMs, text: u.text.slice(0, 2000) });
      return NextResponse.json({ ok: true });
    }
  }
  if (body.action === "transcript") return NextResponse.json({ lines: buildTranscript(r) });
  if ((body.side === "A" || body.side === "B") && typeof body.localMs === "number" && Array.isArray(body.db)) {
    const db = body.db.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).slice(0, 400);
    ingest(r, body.side as Side, body.localMs, db);
    return NextResponse.json({ running: r.running });
  }
  return NextResponse.json({ error: "bad request" }, { status: 400 });
}
