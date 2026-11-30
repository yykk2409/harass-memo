"""firmware/presence_esp32/motion_gate.h: 合図を送るかどうかの判定を、PCのC++コンパイラで確かめる。

ESP32への書き込み・実機のセンサーは、ここでは確かめない。
"""
import shutil
import subprocess
from pathlib import Path

import pytest

FW = Path(__file__).resolve().parents[1] / "firmware" / "presence_esp32"
CXX = shutil.which("c++") or shutil.which("clang++") or shutil.which("g++")

MAIN = r"""
#include "motion_gate.h"
#include <cstdio>
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d\n", __LINE__); return 1; } } while (0)
int main() {
  MotionGate g(5000);
  CHECK(!g.update(false, 0));
  CHECK(g.update(true, 100));        // 動き無し→あり: 送る
  CHECK(!g.update(true, 200));       // ありのまま: 送らない
  CHECK(!g.update(false, 300));
  CHECK(!g.update(true, 2000));      // 5秒以内の次の動き: 送らない
  CHECK(!g.update(false, 2100));
  CHECK(g.update(true, 5100));       // 5秒たった: 送る
  // 最初の合図は、起動直後(millis()=0)でも送る
  MotionGate h(5000);
  CHECK(h.update(true, 0));
  // millis() が一周しても比べられる
  MotionGate w(5000);
  CHECK(w.update(true, 0xFFFFF000u));
  CHECK(!w.update(false, 0xFFFFF100u));
  CHECK(!w.update(true, 0x00000100u));  // 一周後だが、まだ約4.3秒
  CHECK(!w.update(false, 0x00000200u));
  CHECK(w.update(true, 0x00001000u));   // 約8.2秒
  std::printf("ok\n");
  return 0;
}
"""


@pytest.mark.skipif(CXX is None, reason="C++コンパイラが無い")
def test_motion_gate(tmp_path):
    src = tmp_path / "t.cpp"
    src.write_text(MAIN)
    exe = tmp_path / "t"
    subprocess.run([CXX, "-std=c++17", "-Wall", "-Werror", f"-I{FW}", str(src), "-o", str(exe)], check=True)
    out = subprocess.run([str(exe)], capture_output=True, text=True)
    assert out.returncode == 0, out.stdout
    assert out.stdout.strip() == "ok"


def test_config_with_secrets_is_ignored():
    gi = (Path(__file__).resolve().parents[1] / ".gitignore").read_text()
    assert "firmware/presence_esp32/config.h" in gi
    assert (FW / "config.example.h").exists()
