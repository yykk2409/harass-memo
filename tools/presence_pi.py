"""会議室の人感センサーの「動いた」を、PCのメモアプリへ送る。

    # 試験(センサー無し): 動きを3回送る
    python tools/presence_pi.py --url http://<PCのアドレス>:3100/api/room/<部屋のコード> --simulate 3

    # 実機(Pi + 人感センサー): --pin は、実際に配線したGPIO番号(BCM)
    python tools/presence_pi.py --url http://<PCのアドレス>:3100/api/room/<部屋のコード> --pin <番号>

送るのは {"motion": true} だけ。誰が何をしたかは扱わない。

注意(ハード):
  - センサーの電源の電圧、出力の電圧(Piの入力は3.3 V)、配線は、使うモジュールのデータシートで確かめること。
    この文書では、どの値が安全かを推測しない。実機で未確認。
  - 記録を始める・終えるかどうかは、PC側の設定(既定は手動のみ)で決まる。ここでは決めない。
標準ライブラリだけで動く。実機の読み取りには gpiozero が要る(pip install gpiozero)。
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


def run_sensor(url: str, pin: int, min_gap: float) -> None:
    from gpiozero import MotionSensor  # 実機でだけ必要

    sensor = MotionSensor(pin)
    last = 0.0
    print(f"GPIO{pin} の動きを待っています(同じ合図は{min_gap}秒あけて送る)")
    while True:
        sensor.wait_for_motion()
        now = time.time()
        if now - last >= min_gap:
            send_motion(url)
            last = now
        sensor.wait_for_no_motion()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", required=True, help="http://<PC>:3100/api/room/<部屋のコード>")
    ap.add_argument("--simulate", type=int, metavar="N", help="センサー無しで、動きをN回送る(試験用)")
    ap.add_argument("--interval", type=float, default=1.0, help="--simulate の間隔(秒)")
    ap.add_argument("--pin", type=int, help="人感センサーを繋いだGPIO番号(BCM)。配線は自分で確かめる")
    ap.add_argument("--min-gap", type=float, default=5.0, help="同じ合図を送る最短の間隔(秒)")
    a = ap.parse_args()
    if a.simulate:
        raise SystemExit(0 if run_simulate(a.url, a.simulate, a.interval) == a.simulate else 1)
    if a.pin is None:
        ap.error("--pin か --simulate が必要です")
    run_sensor(a.url, a.pin, a.min_gap)


if __name__ == "__main__":
    main()
