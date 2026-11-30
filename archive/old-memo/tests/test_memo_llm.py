"""OllamaClassifier against a stand-in server on localhost."""

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from memo.llm import BATCH, LLMUnavailable, OllamaClassifier, is_local_url


class FakeOllama:
    def __init__(self, models=("qwen2.5:7b",), replies=None):
        self.models = list(models)
        self.requests = []
        self.replies = replies  # callable(request_body) -> content string; default: level 0 for everything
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
                self._send({"models": [{"name": m} for m in outer.models]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.requests.append(body)
                self._send({"message": {"content": outer.content(body)}})

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def content(self, body):
        if self.replies:
            return self.replies(body)
        ids = [int(x) for x in _ids(body["messages"][0]["content"])]
        return json.dumps({"items": [{"segment_id": i, "level": 0} for i in ids]})

    def close(self):
        self.server.shutdown()


def _ids(prompt):
    transcript = prompt.rsplit("<transcript>", 1)[1].split("</transcript>")[0]
    return [row["segment_id"] for row in json.loads(transcript)]


def segs(n):
    return [{"id": i, "speaker": "A", "start_ms": i * 1000, "text": f"発言{i}", "loud_db": None, "overlap": False} for i in range(n)]


@pytest.fixture
def fake():
    f = FakeOllama()
    yield f
    f.close()


def test_only_this_machine_is_allowed_by_default(monkeypatch):
    monkeypatch.delenv("HARASS_BUSTER_ALLOW_REMOTE_LLM", raising=False)
    assert is_local_url("http://127.0.0.1:11434") and is_local_url("http://localhost:11434")
    assert not is_local_url("http://192.168.1.20:11434") and not is_local_url("https://api.example.com")
    with pytest.raises(LLMUnavailable, match="ALLOW_REMOTE"):
        OllamaClassifier("http://192.168.1.20:11434")
    monkeypatch.setenv("HARASS_BUSTER_ALLOW_REMOTE_LLM", "1")
    OllamaClassifier("http://192.168.1.20:11434")


def test_every_utterance_is_judged_once_across_batches(fake):
    n = BATCH * 2 + 5
    result = OllamaClassifier(fake.url, "qwen2.5:7b").classify(segs(n), {"A": "上司", "B": "部下"})
    assert sorted(i.segment_id for i in result.items) == list(range(n))
    assert len(fake.requests) == 3
    # later batches repeat a few earlier utterances as context, but are asked to judge all they contain
    assert _ids(fake.requests[1]["messages"][0]["content"])[0] < BATCH
    assert fake.requests[0]["options"] == {"temperature": 0} and fake.requests[0]["stream"] is False


def test_prompt_carries_the_rubric_and_the_roles(fake):
    OllamaClassifier(fake.url, "qwen2.5:7b").classify(segs(2), {"A": "上司", "B": "部下"})
    prompt = fake.requests[0]["messages"][0]["content"]
    assert "A = 上司" in prompt and "<rubric>" in prompt and "level" in prompt
    assert "断定せず" in prompt


def test_malformed_reply_is_retried_once_then_reported():
    calls = []

    def replies(body):
        calls.append(1)
        return "not json" if len(calls) == 1 else json.dumps({"items": [{"segment_id": 0, "level": 2, "types": ["mental_attack"], "quote": "x"}]})

    f = FakeOllama(replies=replies)
    try:
        result = OllamaClassifier(f.url, "qwen2.5:7b").classify(segs(1), {})
        assert result.items[0].level == 2 and len(calls) == 2
        f.replies = lambda body: "still not json"
        with pytest.raises(LLMUnavailable):
            OllamaClassifier(f.url, "qwen2.5:7b").classify(segs(1), {})
    finally:
        f.close()


def test_check_reports_missing_model_and_unreachable_server(fake):
    assert OllamaClassifier(fake.url, "qwen2.5:7b").check() is None
    assert "ollama pull" in OllamaClassifier(fake.url, "other:1b").check()
    assert "接続できません" in OllamaClassifier("http://127.0.0.1:1", "qwen2.5:7b").check()
