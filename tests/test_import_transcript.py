"""harass-memo から文字起こしを取り込み、センサーと組み合わせる(センサーの扱いは前と同じ)。"""

import pytest
from fastapi.testclient import TestClient

from server.analysis.classifier import StaticClassifier
from server.main import create_app
from server.transcription import Segment, StaticTranscriber

TOKENS = {"A": "token-a", "B": "token-b"}
SEGMENTS = [
    {"start_ms": 1000, "end_ms": 4000, "text": "なんで報告してくれなかったの", "speaker": "B"},
    {"start_ms": 5000, "end_ms": 7000, "text": "すみません", "speaker": "A"},
    {"start_ms": 8000, "end_ms": 9000, "text": "不明な話者", "speaker": None},
]


@pytest.fixture
def client(tmp_path):
    app = create_app(
        data_dir=tmp_path,
        recorder_factory=None,
        transcriber=StaticTranscriber([Segment(0.0, 1.0, "x")]),
        diarizer_factory=lambda: None,
        classifier_factory=lambda: StaticClassifier({}),
        person_tokens=TOKENS,
    )
    with TestClient(app) as c:
        c.data_dir = tmp_path
        yield c


def start_and_stop(client) -> str:
    r = client.post("/api/sessions", json={"record_audio": False, "consent_confirmed": True})
    assert r.status_code == 200, r.text
    sid = r.json()["session_id"]
    client.post("/api/sessions/stop")
    return sid


def test_import_writes_transcript_and_fuses(client):
    sid = start_and_stop(client)
    r = client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS})
    assert r.status_code == 200, r.text
    assert r.json() == {"segments": 3, "rows": 3}
    t = (client.data_dir / sid / "transcript.json")
    assert t.exists() and (client.data_dir / sid / "candidates.json").exists()


def test_each_person_sees_only_their_own_view_of_the_imported_session(client):
    sid = start_and_stop(client)
    client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS})
    view = client.get(f"/api/me/A/sessions/{sid}/timeline", headers={"X-Person-Token": "token-a"}).json()
    assert view["person"] == "A"
    assert [s["text"] for s in view["transcript"]["segments"]][:2] == ["なんで報告してくれなかったの", "すみません"]
    assert set(view["candidates"]["coverage"]) == {"A"}  # B の生体データの状況は出ない
    # 他人のトークンでは見られない
    r = client.get(f"/api/me/A/sessions/{sid}/timeline", headers={"X-Person-Token": "token-b"})
    assert r.status_code == 401


def test_import_refused_while_recording_and_after_ai_analysis(client):
    r = client.post("/api/sessions", json={"record_audio": False, "consent_confirmed": True})
    sid = r.json()["session_id"]
    assert client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS}).status_code == 409
    client.post("/api/sessions/stop")
    (client.data_dir / sid / "analysis.json").write_text('{"items": []}', encoding="utf-8")
    assert client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS}).status_code == 409


def test_bad_segments_are_rejected(client):
    sid = start_and_stop(client)
    bad = [{"start_ms": -1, "end_ms": 5, "text": "x"}]
    assert client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": bad}).status_code == 422
    empty_text = [{"start_ms": 1, "end_ms": 5, "text": ""}]
    assert client.post(f"/api/sessions/{sid}/import-transcript", json={"segments": empty_text}).status_code == 422


class RecordingClassifier:
    """どんな役割が渡ったかを覚えておく(外部には送らない)。"""

    name = "recording"

    def __init__(self):
        self.roles = None

    def classify(self, segments, roles):
        from server.analysis.classifier import Judgement, UtteranceJudgement

        self.roles = roles
        return Judgement(items=[UtteranceJudgement(segment_id=s["id"], level=2 if s["id"] == 0 else 0, reason="人格への否定の可能性") for s in segments])


def test_classify_after_import_uses_given_roles_and_fuses(tmp_path):
    clf = RecordingClassifier()
    app = create_app(
        data_dir=tmp_path, recorder_factory=None, transcriber=StaticTranscriber([Segment(0.0, 1.0, "x")]),
        diarizer_factory=lambda: None, classifier_factory=lambda: clf, person_tokens=TOKENS,
    )
    with TestClient(app) as c:
        sid = c.post("/api/sessions", json={"record_audio": False, "consent_confirmed": True}).json()["session_id"]
        c.post("/api/sessions/stop")
        c.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS})
        roles = {"A": "部下（立場が下）", "B": "上司（優越的な立場）"}
        assert c.post(f"/api/sessions/{sid}/classify", json={"roles": roles}).status_code == 202
        for _ in range(50):
            job = c.get(f"/api/sessions/{sid}/timeline").json()["jobs"]["classify"]
            if job and job["state"] != "running":
                break
            import time
            time.sleep(0.05)
        assert job["state"] == "done", job
        assert clf.roles == roles
        view = c.get(f"/api/me/A/sessions/{sid}/timeline", headers={"X-Person-Token": "token-a"}).json()
        assert view["analysis"]["items"][0]["level"] == 2
        assert view["candidates"]["ai_available"] is True
        assert set(view["candidates"]["coverage"]) == {"A"}  # AI分類のあとも、Bの生体は出ない


def test_classify_without_body_still_works(tmp_path):
    clf = RecordingClassifier()
    app = create_app(
        data_dir=tmp_path, recorder_factory=None, transcriber=StaticTranscriber([Segment(0.0, 1.0, "x")]),
        diarizer_factory=lambda: None, classifier_factory=lambda: clf, person_tokens=TOKENS,
    )
    with TestClient(app) as c:
        sid = c.post("/api/sessions", json={"record_audio": False, "consent_confirmed": True}).json()["session_id"]
        c.post("/api/sessions/stop")
        c.post(f"/api/sessions/{sid}/import-transcript", json={"segments": SEGMENTS})
        assert c.post(f"/api/sessions/{sid}/classify").status_code == 202
