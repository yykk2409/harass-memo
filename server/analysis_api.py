"""HTTP routes for post-session analysis: transcribe(+diarize, loudness), speaker edits, AI judgement."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .analysis.classifier import Classifier
from .analysis.pipeline import (
    AnalysisError,
    Diarizer,
    audio_offset_ms,
    classify_session,
    fuse_session,
    transcribe_session,
)
from .analysis.prosody import relative_loudness
from .storage import SessionStore
from .transcription import Transcriber, with_speaker

log = logging.getLogger(__name__)

JobKind = Literal["transcribe", "classify", "analyze"]
JOB_KINDS: tuple[str, ...] = ("transcribe", "classify", "analyze")


class ImportedSegment(BaseModel):
    start_ms: int = Field(ge=0, description="Milliseconds from the session start")
    end_ms: int = Field(ge=0)
    text: str = Field(min_length=1, max_length=2000)
    speaker: Literal["A", "B"] | None = None
    overlap: bool = False


class ImportTranscriptBody(BaseModel):
    """A transcript made elsewhere (the memo app, harass-memo): the words and who said them, with times."""

    engine: str = Field(default="harass-memo", max_length=40)
    segments: list[ImportedSegment] = Field(max_length=5000)


def imported_transcript(body: ImportTranscriptBody) -> dict:
    """The same document as transcribe_session writes, with no audio-derived loudness."""
    segs = sorted(body.segments, key=lambda s: s.start_ms)
    return {
        "version": 2,
        "engine": body.engine,
        "diarization": {"engine": body.engine, "error": None},
        "audio_offset_ms": 0,
        "loud_threshold_db": None,
        "segments": [
            {
                "id": i,
                "start_ms": s.start_ms,
                "end_ms": max(s.end_ms, s.start_ms + 1),
                "text": s.text,
                "speaker": s.speaker,
                "speaker_source": "import" if s.speaker else None,
                "cluster": None,
                "overlap": s.overlap,
                "level_dbfs": None,
                "loud_db": None,
            }
            for i, s in enumerate(segs)
        ],
    }


class SpeakerUpdate(BaseModel):
    speaker: Literal["A", "B"] | None


class ClassifyBody(BaseModel):
    """Who is in what position, for the AI to read the power relation (rubric element 1)."""

    roles: dict[Literal["A", "B"], str] = Field(default_factory=dict)

    @property
    def clean_roles(self) -> dict[str, str] | None:
        out = {k: v.strip()[:60] for k, v in self.roles.items() if v and v.strip()}
        return out or None


class AnalyzeBody(BaseModel):
    use_ai: bool = Field(
        default=False, description="Classify the transcript text with the local LLM (exo on this PC). Only when the participants opted in."
    )


def with_recomputed_loudness(transcript: dict) -> dict:
    segs = transcript["segments"]
    loud = relative_loudness([s.get("level_dbfs") for s in segs], [s.get("speaker") for s in segs])
    return {**transcript, "segments": [{**s, "loud_db": ld} for s, ld in zip(segs, loud)]}


def swapped_speakers(transcript: dict) -> dict:
    swap = {"A": "B", "B": "A"}
    return with_recomputed_loudness(
        {
            **transcript,
            "segments": [{**s, "speaker": swap.get(s.get("speaker"), s.get("speaker"))} for s in transcript["segments"]],
        }
    )


class AnalysisService:
    def __init__(
        self,
        store_or_404: Callable[[str], SessionStore],
        is_recording: Callable[[str], bool],
        transcriber: Transcriber,
        diarizer_factory: Callable[[], Diarizer | None],
        classifier_factory: Callable[[], Classifier],
    ) -> None:
        self._store = store_or_404
        self._is_recording = is_recording
        self._transcriber = transcriber
        self._diarizer_factory = diarizer_factory
        self._classifier_factory = classifier_factory
        self._jobs: dict[tuple[str, str], dict] = {}

    def jobs_for(self, session_id: str) -> dict:
        return {kind: self._jobs.get((session_id, kind)) for kind in JOB_KINDS}

    def _start_job(self, session_id: str, kind: JobKind, work: Callable[[], dict], summary: Callable[[dict], dict]) -> dict:
        key = (session_id, kind)
        if any((self._jobs.get((session_id, k)) or {}).get("state") == "running" for k in JOB_KINDS):
            raise HTTPException(409, "another analysis is already running for this session")
        self._jobs[key] = {"state": "running"}

        async def run() -> None:
            try:
                result = await asyncio.to_thread(work)
                self._jobs[key] = {"state": "done", **summary(result)}
            except Exception as exc:
                log.exception("%s failed for %s", kind, session_id)
                self._jobs[key] = {"state": "error", "error": str(exc)}

        asyncio.create_task(run())
        return self._jobs[key]

    def router(self) -> APIRouter:
        r = APIRouter(prefix="/api/sessions/{session_id}")

        @r.post("/transcribe", status_code=202)
        async def transcribe(session_id: str) -> dict:
            store = self._store(session_id)
            if self._is_recording(session_id):
                raise HTTPException(409, "stop the session before transcribing")
            try:
                audio_offset_ms(store)
            except AnalysisError as exc:
                raise HTTPException(409, str(exc)) from exc

            def work() -> dict:
                transcript = transcribe_session(store, self._transcriber, self._diarizer_factory())
                fuse_session(store)
                return transcript

            return self._start_job(
                session_id,
                "transcribe",
                work,
                lambda t: {"segments": len(t["segments"]), "diarization": t["diarization"]},
            )

        @r.post("/analyze", status_code=202)
        async def analyze(session_id: str, body: AnalyzeBody) -> dict:
            """One button: transcribe + diarize + fuse, then (opt-in) local LLM + fuse again."""
            store = self._store(session_id)
            if self._is_recording(session_id):
                raise HTTPException(409, "stop the session before transcribing")
            try:
                audio_offset_ms(store)
            except AnalysisError as exc:
                raise HTTPException(409, str(exc)) from exc
            classifier = None
            if body.use_ai:
                try:
                    classifier = self._classifier_factory()
                except Exception as exc:
                    raise HTTPException(409, f"AI classifier unavailable: {exc}") from exc

            def work() -> dict:
                transcript = transcribe_session(store, self._transcriber, self._diarizer_factory())
                if transcript["segments"]:  # silence: nothing to fuse or classify, not an error
                    fuse_session(store)
                analysis = _classify_then_fuse(store, classifier) if classifier and transcript["segments"] else None
                return {
                    "segments": len(transcript["segments"]),
                    "diarization": transcript["diarization"],
                    "ai": None if analysis is None else {"engine": analysis["engine"], "candidates": len(analysis["candidates"])},
                }

            return self._start_job(session_id, "analyze", work, lambda summary: summary)

        @r.post("/import-transcript")
        def import_transcript(session_id: str, body: ImportTranscriptBody) -> dict:
            """Take a transcript from the memo app, then fuse it with this session's sensors.

            The sensors (GSR, pulse) are unchanged: only the words and who said them come from outside.
            Counts only in the reply, since the fused result holds both people's body data.
            """
            store = self._store(session_id)
            if self._is_recording(session_id):
                raise HTTPException(409, "stop the session before importing")
            if store.read_json("analysis.json") is not None:
                raise HTTPException(409, "this session was already analysed; its AI result would no longer match")
            transcript = imported_transcript(body)
            store.write_json("transcript.json", transcript)
            fused = None
            if transcript["segments"]:
                try:
                    fused = fuse_session(store)
                except AnalysisError as exc:
                    raise HTTPException(409, str(exc)) from exc
            return {"segments": len(transcript["segments"]), "rows": 0 if fused is None else len(fused["rows"])}

        @r.post("/classify", status_code=202)
        async def classify(session_id: str, body: ClassifyBody | None = None) -> dict:
            store = self._store(session_id)
            if not (store.read_json("transcript.json") or {}).get("segments"):
                raise HTTPException(409, "transcribe first")
            try:
                classifier = self._classifier_factory()
            except Exception as exc:
                raise HTTPException(409, f"AI classifier unavailable: {exc}") from exc
            return self._start_job(
                session_id,
                "classify",
                lambda: _classify_then_fuse(store, classifier, body.clean_roles if body else None),
                lambda a: {"engine": a["engine"], "candidates": len(a["candidates"])},
            )

        @r.put("/transcript/{segment_id}")
        def set_speaker(session_id: str, segment_id: int, body: SpeakerUpdate) -> dict:
            store = self._store(session_id)
            transcript = store.read_json("transcript.json")
            if transcript is None:
                raise HTTPException(404, "no transcript yet")
            try:
                updated = with_speaker(transcript, segment_id, body.speaker)
            except KeyError as exc:
                raise HTTPException(404, "segment not found") from exc
            updated = with_recomputed_loudness(updated)
            store.write_json("transcript.json", updated)
            return updated

        @r.post("/transcript/swap-speakers")
        def swap(session_id: str) -> dict:
            store = self._store(session_id)
            transcript = store.read_json("transcript.json")
            if transcript is None:
                raise HTTPException(404, "no transcript yet")
            updated = swapped_speakers(transcript)
            store.write_json("transcript.json", updated)
            return updated

        @r.post("/fuse")
        def fuse_now(session_id: str) -> dict:
            """Counts only: the result holds both people's body data, which only each person may see."""
            try:
                result = fuse_session(self._store(session_id))
                return {"rows": len(result["rows"]), "unlinked": len(result["unlinked_reactions"])}
            except AnalysisError as exc:
                raise HTTPException(409, str(exc)) from exc

        return r


def _classify_then_fuse(store: SessionStore, classifier: Classifier, roles: dict[str, str] | None = None) -> dict:
    analysis = classify_session(store, classifier, roles)
    fuse_session(store)
    return analysis
