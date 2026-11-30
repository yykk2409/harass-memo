import fs from "node:fs";
import path from "node:path";
import { benchDir } from "@/lib/bench-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const dir = benchDir();
  if (!dir) return new Response("BENCH_DIR が未設定です", { status: 404 });
  const file = path.join(dir, "audio.wav");
  if (!fs.existsSync(file)) return new Response("audio.wav がありません", { status: 404 });
  const size = fs.statSync(file).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") ?? "");
  const headers: Record<string, string> = { "content-type": "audio/wav", "accept-ranges": "bytes" };
  if (range) {
    const start = range[1] ? parseInt(range[1], 10) : 0;
    const end = range[2] ? Math.min(parseInt(range[2], 10), size - 1) : size - 1;
    const buf = Buffer.alloc(end - start + 1);
    const fd = fs.openSync(file, "r");
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return new Response(buf, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(buf.length) } });
  }
  return new Response(fs.readFileSync(file), { headers: { ...headers, "content-length": String(size) } });
}
