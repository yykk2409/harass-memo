"""Memo app end to end with synthetic two-device audio, a fake transcriber and a fake classifier."""

import json
import time
import wave

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from memo.app import create_app
from memo.llm import LLMUnavailable
from memo.transcribe import StaticSegmentTranscriber
from server.analysis.classifier import Judgement, StaticClassifier, UtteranceJudgement
from server.person_auth import PersonAuth
from tests.test_memo_room import CHUNK, make_streams

TOKENS = {"A": "tok-a", "B": "tok-b"}
TURNS = [("A", 1.0, 3.0), ("B", 4.5, 6.0), ("A", 7.5, 9.0)]
TEXTS = ["何回説明すれば分かるの？", "すみません", "この仕事向いてないんじゃない？"]


class FailingClassifier:
    name = "ollama:test"

    def classify(self, segments, roles):
        raise LLMUnavailable("Ollama に接続できません")


class LevelClassifier(StaticClassifier):
    """Level 2 for the first and last utterance. Remembers what the prompt would have contained."""

    def __init__(self):
        super().__init__({0: 2, 2: 2})
        self.seen = None

    def classify(self, segments, roles):
        self.seen = (segments, roles)
        return Judgement(
            items=[
                UtteranceJudgement(segment_id=s["id"], level=self._levels.get(s["id"], 0), quote=s["text"][:6], types=["mental_attack"] if s["id"] in self._levels else [])
                for s in segments
            ]
        )


def build(tmp_path, classifier):
    return create_app(
        tmp_path, StaticSegmentTranscriber(TEXTS), classifier, PersonAuth(TOKENS), save_audio=True
    )


def drain(ws, until, limit=400):
    """Read messages until one matches. Returns (matching message, everything read)."""
    seen = []
    for _ in range(limit):
        msg = ws.receive_json()
        seen.append(msg)
        if until(msg):
            return msg, seen
    raise AssertionError("expected message never came")


def send_audio(a, b, seconds=11):
    streams = make_streams(TURNS, seconds)
    for i in range(0, len(streams["A"]), CHUNK):
        a.send_bytes(streams["A"][i : i + CHUNK].tobytes())
        b.send_bytes(streams["B"][i : i + CHUNK].tobytes())
        if i % (CHUNK * 20) == 0:
            time.sleep(0.01)


def run_meeting(client, a, b):
    drain(a, lambda m: m["kind"] == "snapshot")
    drain(b, lambda m: m["kind"] == "snapshot")
    for ws in (a, b):
        ws.send_text(json.dumps({"cmd": "consent", "value": True}))
    a.send_text(json.dumps({"cmd": "role", "value": "上司"}))
    b.send_text(json.dumps({"cmd": "role", "value": "部下"}))
    drain(a, lambda m: m["kind"] == "status" and m["can_start"])
    a.send_text(json.dumps({"cmd": "start"}))
    drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "recording")
    send_audio(a, b)
    a.send_text(json.dumps({"cmd": "stop"}))


def test_bad_token_is_refused(tmp_path):
    with TestClient(build(tmp_path, StaticClassifier())) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws/memo/A?token=wrong") as ws:
                ws.receive_json()
        assert client.get("/api/memo/state", params={"device": "A", "token": "wrong"}).status_code == 401
        assert client.get("/api/memo/state", params={"device": "A", "token": "tok-a"}).status_code == 200


def test_cannot_start_without_both_devices_and_consent(tmp_path):
    with TestClient(build(tmp_path, StaticClassifier())) as client:
        with client.websocket_connect("/ws/memo/A?token=tok-a") as a:
            drain(a, lambda m: m["kind"] == "snapshot")
            a.send_text(json.dumps({"cmd": "start"}))
            msg, _ = drain(a, lambda m: m["kind"] == "status" and m["message"])
            assert "B" in msg["message"] and msg["state"] == "idle"


def test_meeting_is_transcribed_and_judged_only_after_it_ends(tmp_path):
    classifier = LevelClassifier()
    with TestClient(build(tmp_path, classifier)) as client:
        with client.websocket_connect("/ws/memo/A?token=tok-a") as a, client.websocket_connect("/ws/memo/B?token=tok-b") as b:
            run_meeting(client, a, b)
            done, seen = drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "done")
            # nothing about the AI's reading reached the screen before the end
            before = [m for m in seen if m is not done]
            assert all("readings" not in json.dumps(m) and "level" not in json.dumps(m.get("segment", {})) for m in before)
            assert all(m.get("result") is None for m in before if m["kind"] == "snapshot")

            speakers = [s["speaker"] for s in done["segments"]]
            assert speakers == ["A", "B", "A"]
            assert [s["text"] for s in done["segments"]] == TEXTS
            result = done["result"]
            assert result["status"] == "ok" and result["candidates"] == [0, 2]
            assert result["readings"]["0"]["level"] == 2 and result["readings"]["2"]["types"] == ["mental_attack"]
            # no probability-like score anywhere
            assert "prob" not in json.dumps(result)

            # b gets the same transcript, with the same reading
            drain(b, lambda m: m["kind"] == "snapshot" and m["state"] == "done")

    segments, roles = classifier.seen
    assert roles == {"A": "上司", "B": "部下"}
    assert [s["speaker"] for s in segments] == ["A", "B", "A"]
    meeting = next(tmp_path.iterdir())
    for name in ("transcript.json", "analysis.json", "audio_A.wav", "audio_B.wav"):
        assert (meeting / name).exists(), name
    assert not list(meeting.glob("*.raw"))
    with wave.open(str(meeting / "audio_A.wav")) as wav:
        assert wav.getframerate() == 16000 and wav.getnframes() > 16000 * 8


def test_state_endpoint_hides_the_reading_while_recording(tmp_path):
    with TestClient(build(tmp_path, LevelClassifier())) as client:
        with client.websocket_connect("/ws/memo/A?token=tok-a") as a, client.websocket_connect("/ws/memo/B?token=tok-b") as b:
            drain(a, lambda m: m["kind"] == "snapshot")
            drain(b, lambda m: m["kind"] == "snapshot")
            for ws in (a, b):
                ws.send_text(json.dumps({"cmd": "consent", "value": True}))
            drain(a, lambda m: m["kind"] == "status" and m["can_start"])
            a.send_text(json.dumps({"cmd": "start"}))
            drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "recording")
            body = client.get("/api/memo/state", params={"device": "B", "token": "tok-b"}).json()
            assert body["status"]["state"] == "recording" and body["snapshot"]["result"] is None


def test_notes_are_kept_with_the_meeting(tmp_path):
    with TestClient(build(tmp_path, StaticClassifier())) as client:
        with client.websocket_connect("/ws/memo/A?token=tok-a") as a, client.websocket_connect("/ws/memo/B?token=tok-b") as b:
            drain(a, lambda m: m["kind"] == "snapshot")
            drain(b, lambda m: m["kind"] == "snapshot")
            for ws in (a, b):
                ws.send_text(json.dumps({"cmd": "consent", "value": True}))
            drain(a, lambda m: m["kind"] == "status" and m["can_start"])
            a.send_text(json.dumps({"cmd": "start"}))
            drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "recording")
            b.send_text(json.dumps({"cmd": "note", "text": "来週までに資料"}))
            msg, _ = drain(a, lambda m: m["kind"] == "note")
            assert msg["note"]["device"] == "B" and msg["note"]["text"] == "来週までに資料"
            a.send_text(json.dumps({"cmd": "stop"}))
            drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "done")
    saved = json.loads((next(tmp_path.iterdir()) / "transcript.json").read_text(encoding="utf-8"))
    assert saved["notes"][0]["text"] == "来週までに資料"


def test_llm_down_keeps_the_transcript_and_reports_why(tmp_path):
    with TestClient(build(tmp_path, FailingClassifier())) as client:
        with client.websocket_connect("/ws/memo/A?token=tok-a") as a, client.websocket_connect("/ws/memo/B?token=tok-b") as b:
            run_meeting(client, a, b)
            done, _ = drain(a, lambda m: m["kind"] == "snapshot" and m["state"] == "done")
            assert [s["text"] for s in done["segments"]] == TEXTS
            assert done["result"]["status"] == "error" and "Ollama" in done["result"]["error"]
            assert done["result"]["candidates"] == []
