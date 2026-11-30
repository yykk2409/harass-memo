"""人感センサーの代わりに、「動いた」の合図をPCのメモアプリへ送る(センサー無しの試験用)。

    # 動きを3回送る
    python tools/presence_sim.py --url http://127.0.0.1:3100/api/room/<部屋のコード> --simulate 3

実機の人感センサーは ESP32 で読む(firmware/presence_esp32/)。送る内容は同じで、{"motion": true} だけ。
誰が何をしたかは扱わない。記録を始める・終えるかどうかは、PC側の設定(既定は手動のみ)で決まる。
標準ライブラリだけで動く。
"""
from __future__ import annotations

import argparse
import json
import time
import urllib.error
import urllib.request


def send_motion(url: str, timeout: float = 5.0) -> bool:
    req = urllib.request.Request(
        url, data=json.dumps({"motion": True}).encode(), headers={"content-type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return 200 <= r.status < 300
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        print(f"送れませんでした: {e}")
        return False


def run_simulate(url: str, n: int, interval: float) -> int:
    ok = 0
    for i in range(n):
        ok += send_motion(url)
        print(f"動き {i + 1}/{n} を送りました")
        if i < n - 1:
            time.sleep(interval)
    return ok


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", required=True, help="http://<PC>:3100/api/room/<部屋のコード>")
    ap.add_argument("--simulate", type=int, metavar="N", default=1, help="動きをN回送る(既定1)")
    ap.add_argument("--interval", type=float, default=1.0, help="--simulate の間隔(秒)")
    a = ap.parse_args()
    raise SystemExit(0 if run_simulate(a.url, a.simulate, a.interval) == a.simulate else 1)


if __name__ == "__main__":
    main()
