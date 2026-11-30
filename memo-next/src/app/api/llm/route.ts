import { NextResponse } from "next/server";
import { resolveLlmUrl } from "@/lib/llm-guard";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: { model?: string; system?: string; prompt?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  if (!body.prompt || !body.model) {
    return NextResponse.json({ error: "model と prompt が必要です" }, { status: 400 });
  }
  let base: URL;
  try {
    base = resolveLlmUrl(process.env.LLM_URL);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  try {
    const r = await fetch(new URL("/v1/chat/completions", base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: body.model,
        stream: false,
        enable_thinking: false, // 考える過程は出さず、すぐ答える
        max_tokens: 600,
        messages: [
          ...(body.system ? [{ role: "system", content: body.system }] : []),
          { role: "user", content: body.prompt },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) {
      return NextResponse.json({ error: `exoがエラーを返しました (${r.status})` }, { status: 502 });
    }
    const data = (await r.json()) as { choices?: { message?: { content?: string } }[] };
    return NextResponse.json({ text: data.choices?.[0]?.message?.content ?? "" });
  } catch {
    return NextResponse.json(
      { error: "exoに接続できません。自分のPCでexoを起動し、モデルを読み込んでください" },
      { status: 503 },
    );
  }
}
