"""One meeting at a time: two devices stream audio in, the memo (transcript) comes out.

What each screen may see (PROJECT_SPEC §1, §7.5):
  - while recording: connection, microphone level, and the transcript as it is written. Nothing about
    the AI's reading of the conversation is sent to any screen or any API until the meeting has ended.
  - after the meeting: the transcript with the rubric level of each utterance, on both devices.
Nothing is sent outside this PC. Audio is stored under data/memo/<meeting>/ (git-ignored).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import wave
from collections.abc import Callable
from pathlib import Path
from statistics import median

from fastapi import WebSocket

from server.analysis.classifier import RUBRIC_VERSION, Classifier, to_analysis

from .audio import SAMPLE_RATE, pcm_to_array
from .diarize import DEVICES, calibrate
from .llm import LLMUnavailable
from .room import PendingSegment, Room
from .transcribe import SegmentTranscriber

log = logging.getLogger(__name__)

TICK_S = 0.2
STATUS_EVERY_TICKS = 3
LLM_CHECK_EVERY_TICKS = 100
CALIBRATE_S = 5.0
CALIBRATE_MIN_DB = -45.0  # only count moments when the person is actually talking into the mic
MAX_NOTE_CHARS = 500
MAX_ROLE_CHARS = 20
CONSENT_TEXT = "この会議の音声を、この端末とPCで録音・文字起こしすることに同意します"


def now_ms() -> int:
    return int(time.time() * 1000)


def write_json(path: Path, doc: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


class MemoService:
    def __init__(
        self,
        data_dir: Path,
        transcriber: SegmentTranscriber,
        classifier: Classifier,
        save_audio: bool = True,
        clock: Callable[[], int] = now_ms,
    ) -> None:
        self.data_dir = data_dir
        self.transcriber = transcriber
        self.classifier = classifier
        self.save_audio = save_audio
        self.clock = clock
        self.room = Room()
        self.state = "idle"  # idle -> recording -> judging -> done -> (start again)
        self.consent = {d: False for d in DEVICES}
        self.roles = {d: "" for d in DEVICES}
        self.segments: list[dict] = []  # utterances with text (no AI reading in here)
        self.notes: list[dict] = []
        self.analysis: dict | None = None
        self.meeting_id: str | None = None
        self.dir = data_dir
        self.started_ms = 0
        self.message: str | None = None  # last problem worth showing on screen
        self.llm_problem: str | None = None
        self.calibration_note: str | None = None
        self._clients: dict[str, WebSocket] = {}
        self._queue: asyncio.Queue[PendingSegment] = asyncio.Queue()
        self._raw: dict[str, object] = {}
        self._cal: dict | None = None
        self._cal_diffs: dict[str, list[float]] = {}
        self._tasks: list[asyncio.Task] = []
        self._ticks = 0

    # ---- lifecycle ---------------------------------------------------------
    async def run(self) -> None:
        self._tasks = [asyncio.create_task(self._tick_loop()), asyncio.create_task(self._transcribe_loop())]
        await self._check_llm()

    async def close(self) -> None:
        for task in self._tasks:
            task.cancel()
        if self.state == "recording":
            self.room.stop()
            self._close_audio(convert=False)

    # ---- clients -----------------------------------------------------------
    async def connect(self, device: str, ws: WebSocket) -> None:
        await ws.accept()
        old = self._clients.get(device)
        self._clients = {**self._clients, device: ws}
        self.room.set_connected(device, True)
        if old is not None:
            try:
                await old.close(code=4409)  # the same device opened the page twice
            except RuntimeError:
                pass
        await self._send(ws, self.status())
        await self._send(ws, self.snapshot())

    def disconnect(self, device: str, ws: WebSocket) -> None:
        if self._clients.get(device) is ws:
            self._clients = {d: w for d, w in self._clients.items() if d != device}
            self.room.set_connected(device, False)
            if self.state != "recording":
                self.consent = {**self.consent, device: False}

    async def _send(self, ws: WebSocket, message: dict) -> None:
        try:
            await ws.send_text(json.dumps(message, ensure_ascii=False))
        except Exception:  # a closed socket must not stop the others
            log.debug("send failed", exc_info=True)

    async def _broadcast(self, message: dict) -> None:
        for ws in list(self._clients.values()):
            await self._send(ws, message)

    # ---- incoming ----------------------------------------------------------
    def on_audio(self, device: str, data: bytes) -> None:
        self.room.feed(device, data, self.clock())
        raw = self._raw.get(device)
        if raw is not None and self.room.recording:
            raw.write(data[: len(data) // 2 * 2])  # type: ignore[attr-defined]

    async def on_command(self, device: str, msg: dict) -> None:
        cmd = msg.get("cmd")
        if cmd == "consent":
            if self.state != "recording":
                self.consent = {**self.consent, device: bool(msg.get("value"))}
        elif cmd == "role":
            self.roles = {**self.roles, device: str(msg.get("value", ""))[:MAX_ROLE_CHARS]}
        elif cmd == "start":
            await self._start()
        elif cmd == "stop":
            if self.state == "recording":
                self.state = "judging"
                self._tasks.append(asyncio.create_task(self._finish()))
        elif cmd == "note":
            await self._note(device, str(msg.get("text", "")))
        elif cmd == "calibrate":
            self._begin_calibration(str(msg.get("who", device)))
        elif cmd == "judge":
            if self.state == "done":
                self.state = "judging"
                self._tasks.append(asyncio.create_task(self._judge_and_finish()))
        await self._broadcast(self.status())

    # ---- start / stop ------------------------------------------------------
    def blocker(self) -> str | None:
        if self.state in ("recording", "judging"):
            return "いまは開始できません"
        missing = [d for d in DEVICES if not self.room.connected[d]]
        if missing:
            return f"{'と'.join(missing)} の端末がつながっていません"
        unconsented = [d for d in DEVICES if not self.consent[d]]
        if unconsented:
            return f"{'と'.join(unconsented)} の同意がまだです"
        return None

    async def _start(self) -> None:
        problem = self.blocker()
        self.message = problem
        if problem:
            return
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock() / 1000))
        self.meeting_id = stamp
        self.dir = self.data_dir / stamp
        self.dir.mkdir(parents=True, exist_ok=False)
        self.segments, self.notes, self.analysis = [], [], None
        self.started_ms = self.clock()
        self.room.start()
        if self.save_audio:
            self._raw = {d: (self.dir / f"audio_{d}.raw").open("ab") for d in DEVICES}
        self.state = "recording"
        self._write_transcript()
        await self._broadcast(self.snapshot())

    async def _finish(self) -> None:
        for seg in self.room.stop():
            self._queue.put_nowait(seg)
        await self._queue.join()  # every utterance has its text
        self._close_audio(convert=True)
        self._write_transcript()
        await self._judge_and_finish()

    async def _judge_and_finish(self) -> None:
        self.state = "judging"
        await self._broadcast(self.status())
        loop = asyncio.get_running_loop()
        self.analysis = await loop.run_in_executor(None, self._judge)
        write_json(self.dir / "analysis.json", self.analysis)
        self.state = "done"
        await self._broadcast(self.snapshot())
        await self._broadcast(self.status())

    def _judge(self) -> dict:
        """Rubric level for each utterance. Never raises: a missing LLM becomes an error note on the result."""
        spoken = self._for_classifier()
        roles = {d: self.roles[d] or "役割未設定" for d in DEVICES}
        try:
            judgement = self.classifier.classify(spoken, roles)
        except (LLMUnavailable, OSError, ValueError) as exc:
            log.warning("judging failed: %s", exc)
            return {
                "status": "error",
                "error": str(exc),
                "engine": self.classifier.name,
                "rubric_version": RUBRIC_VERSION,
                "items": [],
                "candidates": [],
            }
        return {"status": "ok", **to_analysis(judgement, spoken, self.classifier.name)}

    def _for_classifier(self) -> list[dict]:
        """Segments for the prompt, with loudness relative to that speaker's own usual level."""
        usual = {}
        for d in DEVICES:
            levels = [s["mean_db"] for s in self.segments if s["speaker"] == d]
            usual[d] = median(levels) if len(levels) >= 3 else None
        out = []
        for s in self.segments:
            base = usual.get(s["speaker"])
            loud = round(s["mean_db"] - base, 1) if base is not None else None
            out.append({**{k: s[k] for k in ("id", "speaker", "start_ms", "text", "overlap")}, "loud_db": loud})
        return out

    def _close_audio(self, convert: bool) -> None:
        for device, handle in self._raw.items():
            handle.close()  # type: ignore[attr-defined]
            path = self.dir / f"audio_{device}.raw"
            if convert:
                with wave.open(str(self.dir / f"audio_{device}.wav"), "wb") as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(SAMPLE_RATE)
                    wav.writeframes(pcm_to_array(path.read_bytes()).tobytes())
                path.unlink()
        self._raw = {}

    # ---- notes -------------------------------------------------------------
    async def _note(self, device: str, text: str) -> None:
        text = text.strip()[:MAX_NOTE_CHARS]
        if self.state != "recording" or not text:
            return
        note = {"id": f"n{len(self.notes)}", "device": device, "start_ms": self.clock() - self.started_ms, "text": text}
        self.notes = [*self.notes, note]
        self._write_transcript()
        await self._broadcast({"kind": "note", "note": note})

    # ---- calibration -------------------------------------------------------
    def _begin_calibration(self, who: str) -> None:
        if who not in DEVICES or self.state in ("recording", "judging"):
            return
        self._cal = {"who": who, "until": self.clock() + int(CALIBRATE_S * 1000), "diffs": []}
        self.calibration_note = f"{who} さんが普通の声で話してください（{int(CALIBRATE_S)}秒）"

    def _collect_calibration(self) -> None:
        cal = self._cal
        if cal is None:
            return
        levels = self.room.levels()
        who = cal["who"]
        if levels[who] >= CALIBRATE_MIN_DB:
            cal["diffs"].append(levels["A"] - levels["B"])
        if self.clock() < cal["until"]:
            return
        self._cal, self._cal_diffs = None, {**self._cal_diffs, who: cal["diffs"]}
        if len(self._cal_diffs) == len(DEVICES):
            result = calibrate(self._cal_diffs["A"], self._cal_diffs["B"])
            if result.ok:
                self.room.set_calibration(result)
                self.calibration_note = f"調整できました（差 {result.offset_db:+.1f} dB）"
            else:
                self.calibration_note = "調整できませんでした。マイクに向かってもう少し話し、A→Bの順にやり直してください"
            self._cal_diffs = {}
        else:
            other = next(d for d in DEVICES if d != who)
            self.calibration_note = f"次は {other} さんが話してください（調整ボタンを {other} の欄で押す）"

    # ---- loops -------------------------------------------------------------
    async def _tick_loop(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            await asyncio.sleep(TICK_S)
            self._ticks += 1
            try:
                self._collect_calibration()
                for seg in self.room.process():
                    self._queue.put_nowait(seg)
                if self._ticks % STATUS_EVERY_TICKS == 0:
                    await self._broadcast(self.status())
                if self._ticks % LLM_CHECK_EVERY_TICKS == 0 and self.state != "judging":
                    loop.create_task(self._check_llm())
            except Exception:  # keep recording even if one tick goes wrong
                log.exception("tick failed")

    async def _transcribe_loop(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            seg = await self._queue.get()
            try:
                text = await loop.run_in_executor(None, self.transcriber.transcribe, seg.audio)
            except Exception:
                log.exception("transcription failed for utterance %d", seg.id)
                self.message = "文字起こしに失敗した発言があります（ログを確認）"
                text = ""
            finally:
                self._queue.task_done()
            if text:
                item = {
                    "id": seg.id,
                    "speaker": seg.speaker,
                    "start_ms": seg.start_ms,
                    "end_ms": seg.end_ms,
                    "text": text,
                    "overlap": seg.overlap,
                    "mean_db": seg.mean_db,
                }
                self.segments = [*self.segments, item]
                self._write_transcript()
                await self._broadcast({"kind": "segment", "segment": public(item)})

    async def _check_llm(self) -> None:
        check = getattr(self.classifier, "check", None)
        if check is None:
            self.llm_problem = None
            return
        self.llm_problem = await asyncio.get_running_loop().run_in_executor(None, check)

    # ---- persistence -------------------------------------------------------
    def _write_transcript(self) -> None:
        if self.meeting_id is None:
            return
        write_json(
            self.dir / "transcript.json",
            {
                "meeting_id": self.meeting_id,
                "started_unix_ms": self.started_ms,
                "roles": self.roles,
                "transcriber": self.transcriber.name,
                "rubric_version": RUBRIC_VERSION,
                "segments": self.segments,
                "notes": self.notes,
            },
        )

    # ---- what screens may see ---------------------------------------------
    def status(self) -> dict:
        levels = self.room.levels()
        return {
            "kind": "status",
            "state": self.state,
            "meeting_id": self.meeting_id,
            "elapsed_ms": self.clock() - self.started_ms if self.state == "recording" else None,
            "devices": {d: {"connected": self.room.connected[d], "level_db": round(levels[d], 1)} for d in DEVICES},
            "consent": self.consent,
            "roles": self.roles,
            "can_start": self.blocker() is None,
            "message": self.message,
            "calibration": {"ok": self.room.calibration.ok, "note": self.calibration_note},
            "llm": {"engine": self.classifier.name, "problem": self.llm_problem},
            "consent_text": CONSENT_TEXT,
        }

    def snapshot(self) -> dict:
        """Transcript so far. Carries the AI's reading only once the meeting is over."""
        done = self.state == "done"
        return {
            "kind": "snapshot",
            "state": self.state,
            "segments": [public(s) for s in self.segments],
            "notes": self.notes,
            "result": self.result() if done else None,
        }

    def result(self) -> dict | None:
        if self.state != "done" or self.analysis is None:
            return None
        by_id = {i["segment_id"]: i for i in self.analysis.get("items", [])}
        return {
            "status": self.analysis.get("status"),
            "error": self.analysis.get("error"),
            "engine": self.analysis.get("engine"),
            "rubric_version": self.analysis.get("rubric_version"),
            "candidate_level": self.analysis.get("candidate_level"),
            "candidates": self.analysis.get("candidates", []),
            "readings": {str(k): v for k, v in by_id.items()},
        }


def public(segment: dict) -> dict:
    """The fields a screen may show for an utterance. Levels and the AI's reading are not among them."""
    return {k: segment[k] for k in ("id", "speaker", "start_ms", "end_ms", "text", "overlap")}
