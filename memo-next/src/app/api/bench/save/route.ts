import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { benchDir } from "@/lib/bench-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[a-z0-9_-]{1,40}$/;

/** GET: 保存済みの結果を全部返す。POST {id, ...}: results/<id>.json に保存する */
export async function GET() {
  const dir = benchDir();
  if (!dir) return NextResponse.json({ error: "BENCH_DIR が未設定です" }, { status: 404 });
  const rd = path.join(dir, "results");
  const runs = fs.existsSync(rd) ? fs.readdirSync(rd).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(rd, f), "utf8"))) : [];
  return NextResponse.json({ runs });
}

export async function POST(req: Request) {
  const dir = benchDir();
  if (!dir) return NextResponse.json({ error: "BENCH_DIR が未設定です" }, { status: 404 });
  const body = (await req.json()) as { id?: string };
  if (!body.id || !ID.test(body.id)) return NextResponse.json({ error: "id が不正です" }, { status: 400 });
  const rd = path.join(dir, "results");
  fs.mkdirSync(rd, { recursive: true });
  fs.writeFileSync(path.join(rd, `${body.id}.json`), JSON.stringify(body, null, 2));
  return NextResponse.json({ ok: true });
}
