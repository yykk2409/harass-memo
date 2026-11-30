"""LocalLLMClassifier against a stand-in exo (OpenAI-compatible) on localhost."""

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from server.analysis.classifier import LLM_BATCH, LocalLLMClassifier, resolve_llm_url


class FakeExo:
    def __init__(self, reply=None):
        self.requests = []
        self.reply = reply  # callable(prompt) -> content
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, doc):
                data = json.dumps(doc).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self._send({"data": []})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.requests.append(body)
                prompt = body["messages"][0]["content"]
                content = outer.reply(prompt) if outer.reply else default_reply(prompt)
                self._send({"choices": [{"message": {"content": content}}]})

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


def ids_in(prompt):
    transcript = prompt.rsplit("<transcript>", 1)[1].split("</transcript>")[0]
    return [row["segment_id"] for row in json.loads(transcript)]


def default_reply(prompt):
    # wrapped in a code fence, as small models often do
    return "```json\n" + json.dumps({"items": [{"segment_id": i, "level": 0} for i in ids_in(prompt)]}) + "\n```"


def segs(n):
    return [{"id": i, "speaker": "A", "start_ms": i * 1000, "text": f"発言{i}", "loud_db": None, "overlap": False} for i in range(n)]


@pytest.fixture
def exo():
    f = FakeExo()
    yield f
    f.close()


def test_only_this_pc_is_accepted():
    assert resolve_llm_url(None) == "http://127.0.0.1:52415"
    assert resolve_llm_url("http://localhost:8080/") == "http://localhost:8080"
    for bad in ("http://192.168.1.5:52415", "https://api.example.com", "ftp://127.0.0.1"):
        with pytest.raises(RuntimeError):
            resolve_llm_url(bad)


def test_unreachable_exo_fails_at_once_with_a_clear_message():
    with pytest.raises(RuntimeError, match="exo"):
        LocalLLMClassifier("http://127.0.0.1:1")


def test_every_utterance_is_judged_once_across_batches(exo):
    n = LLM_BATCH * 2 + 3
    result = LocalLLMClassifier(exo.url, "m").classify(segs(n), {"A": "上司役", "B": "部下役"})
    assert sorted(i.segment_id for i in result.items) == list(range(n))
    assert len(exo.requests) == 3
    first = exo.requests[0]
    assert first["model"] == "m" and first["stream"] is False and first["temperature"] == 0
    prompt = first["messages"][0]["content"]
    assert "A = 上司役" in prompt and "<rubric>" in prompt and "JSON" in prompt


def test_broken_reply_is_retried_once_then_reported():
    calls = []

    def reply(prompt):
        calls.append(1)
        if len(calls) == 1:
            return "ごめんなさい"
        return json.dumps({"items": [{"segment_id": 0, "level": 2, "types": ["mental_attack"], "quote": "x"}]})

    f = FakeExo(reply)
    try:
        result = LocalLLMClassifier(f.url, "m").classify(segs(1), {})
        assert result.items[0].level == 2 and len(calls) == 2
        f.reply = lambda prompt: "still not json"
        with pytest.raises(RuntimeError, match="形式"):
            LocalLLMClassifier(f.url, "m").classify(segs(1), {})
    finally:
        f.close()
