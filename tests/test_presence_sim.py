"""tools/presence_sim.py: 動きの送信(ローカルの簡易サーバーで確かめる)。"""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from tools import presence_sim


class _Handler(BaseHTTPRequestHandler):
    bodies: list = []

    def do_POST(self):  # noqa: N802
        n = int(self.headers.get("content-length", 0))
        _Handler.bodies.append(json.loads(self.rfile.read(n)))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *a):
        pass


def _serve():
    srv = HTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def test_simulate_sends_only_motion_flag():
    _Handler.bodies = []
    srv = _serve()
    try:
        url = f"http://127.0.0.1:{srv.server_port}/api/room/abc"
        assert presence_sim.run_simulate(url, 3, 0) == 3
    finally:
        srv.shutdown()
    assert _Handler.bodies == [{"motion": True}] * 3


def test_send_motion_reports_failure():
    assert presence_sim.send_motion("http://127.0.0.1:1/x", timeout=0.5) is False
