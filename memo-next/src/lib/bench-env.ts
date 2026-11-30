import path from "node:path";

/** 精度比較用の道具。BENCH_DIR を付けて起動したときだけ動く。パスはクライアントから受け取らない。 */
export function benchDir(): string | null {
  const d = process.env.BENCH_DIR;
  return d && d.trim() ? path.resolve(d) : null;
}
