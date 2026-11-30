"""Local LLM (Ollama) classification of utterances against docs/rubric_v1.md.

The transcript goes only to an Ollama server on this machine. A non-local address is refused unless
HARASS_BUSTER_ALLOW_REMOTE_LLM=1 is set (PROJECT_SPEC: external sending is opt-in only).
The result is a rubric level (0-3) with the quoted words, never a probability and never a verdict.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import urllib.error
import urllib.request
from urllib.parse import urlparse

from pydantic import ValidationError

from server.analysis.classifier import Judgement, build_prompt, load_rubric

log = logging.getLogger(__name__)

DEFAULT_URL = os.environ.get("HARASS_BUSTER_LLM_URL", "http://127.0.0.1:11434")
DEFAULT_MODEL = os.environ.get("HARASS_BUSTER_LLM_MODEL", "qwen2.5:7b")
ALLOW_REMOTE_ENV = "HARASS_BUSTER_ALLOW_REMOTE_LLM"
BATCH = 24  # utterances judged per request
CONTEXT = 4  # earlier utterances repeated in the next request so the model sees what came before
TIMEOUT_S = 300


class LLMUnavailable(RuntimeError):
    pass


def is_local_url(url: str) -> bool:
    host = urlparse(url).hostname or ""
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class OllamaClassifier:
    def __init__(self, url: str = DEFAULT_URL, model: str = DEFAULT_MODEL, timeout_s: float = TIMEOUT_S) -> None:
        if not is_local_url(url) and os.environ.get(ALLOW_REMOTE_ENV) != "1":
            raise LLMUnavailable(
                f"{url} is not this machine. Meeting text is not sent elsewhere unless {ALLOW_REMOTE_ENV}=1 is set"
            )
        self.url = url.rstrip("/")
        self.model = model
        self.name = f"ollama:{model}"
        self._timeout_s = timeout_s

    # ---- availability ------------------------------------------------------
    def check(self) -> str | None:
        """None when the server answers and has the model; otherwise a short reason in Japanese."""
        try:
            tags = self._get("/api/tags", timeout_s=3)
        except LLMUnavailable as exc:
            return str(exc)
        names = {m.get("name", "") for m in tags.get("models", [])}
        if self.model not in names and f"{self.model}:latest" not in names:
            return f"モデル {self.model} がありません（ollama pull {self.model}）"
        return None

    # ---- classification ----------------------------------------------------
    def classify(self, segments: list[dict], roles: dict[str, str]) -> Judgement:
        rubric = load_rubric()
        items, seen = [], set()
        for start in range(0, len(segments), BATCH):
            batch = segments[max(0, start - CONTEXT) : start + BATCH]
            wanted = {s["id"] for s in segments[start : start + BATCH]}
            for item in self._judge(batch, roles, rubric).items:
                if item.segment_id in wanted and item.segment_id not in seen:
                    seen.add(item.segment_id)
                    items.append(item)
        return Judgement(items=items)

    def _judge(self, batch: list[dict], roles: dict[str, str], rubric: str) -> Judgement:
        prompt = build_prompt(batch, roles, rubric)
        body = {
            "model": self.model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
            "format": Judgement.model_json_schema(),
            "options": {"temperature": 0},
        }
        last: Exception | None = None
        for _attempt in range(2):
            reply = self._post("/api/chat", body)
            try:
                return Judgement.model_validate_json(reply.get("message", {}).get("content", "{}"))
            except ValidationError as exc:  # small models sometimes break the format; ask once more
                last = exc
                log.warning("LLM reply did not match the schema: %s", exc.errors()[:1])
        raise LLMUnavailable(f"モデルの返答が形式に合いませんでした: {last}")

    # ---- http --------------------------------------------------------------
    def _get(self, path: str, timeout_s: float) -> dict:
        return self._open(urllib.request.Request(self.url + path), timeout_s)

    def _post(self, path: str, body: dict) -> dict:
        req = urllib.request.Request(
            self.url + path,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        return self._open(req, self._timeout_s)

    @staticmethod
    def _open(req: urllib.request.Request, timeout_s: float) -> dict:
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:  # noqa: S310 - url is checked in __init__
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            raise LLMUnavailable(f"Ollama に接続できません（ollama serve を起動してください）: {exc}") from exc
        except json.JSONDecodeError as exc:
            raise LLMUnavailable(f"Ollama の返答を読めません: {exc}") from exc
