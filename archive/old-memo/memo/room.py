"""One meeting's audio: two devices stream PCM, this lines them up and cuts out who-spoke-when.

Pure and synchronous (no network, no threads), so it can be tested with synthetic audio.
Time inside a meeting is `frame * 50 ms`, counted from the earliest device's first sample.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .align import MIN_SCORE, estimate_lag
from .audio import FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE, SILENCE_DB, frames_db, pcm_to_array, rms_db, to_float
from .diarize import DEVICES, Calibration, DiarizeConfig, RawSegment, SegmentTracker

LATENCY_FRAMES = 4  # wait this long for the slower device before judging a frame
REALIGN_EVERY_FRAMES = 400  # 20 s
REALIGN_WINDOW_FRAMES = 1200  # 60 s
PAD_FRAMES = 3  # audio kept before and after an utterance for transcription
LEVEL_SMOOTHING = 0.5


@dataclass(frozen=True)
class PendingSegment:
    """An utterance that has ended and is waiting for transcription."""

    id: int
    speaker: str | None
    start_ms: int
    end_ms: int
    overlap: bool
    mean_db: float
    audio: np.ndarray  # float32, 16 kHz mono, from the speaker's own device


class DeviceStream:
    def __init__(self) -> None:
        self.level_db = SILENCE_DB  # live level for the setup meter, updated even when not recording
        self.reset()

    def reset(self) -> None:
        self.pcm = bytearray()
        self.db: list[float] = []
        self._carry = np.zeros(0, dtype="<i2")
        self.t0_ms: int | None = None

    def hear(self, samples: np.ndarray) -> None:
        if samples.size:
            self.level_db += LEVEL_SMOOTHING * (rms_db(samples) - self.level_db)

    def record(self, samples: np.ndarray, arrival_ms: int) -> None:
        if self.t0_ms is None:
            self.t0_ms = arrival_ms - samples.size * 1000 // SAMPLE_RATE
        self.pcm += samples.tobytes()
        joined = np.concatenate([self._carry, samples])
        self.db.extend(frames_db(joined))
        self._carry = joined[joined.size // FRAME_SAMPLES * FRAME_SAMPLES :]

    def samples_between(self, start: int, end: int) -> np.ndarray:
        """int16 samples in [start, end) of this device's own sample index, clipped to what exists."""
        view = np.frombuffer(self.pcm, dtype="<i2", count=len(self.pcm) // 2)
        out = view[max(0, start) : max(0, end)].copy()  # copy, so the buffer can grow again
        del view
        return out


class Room:
    def __init__(self, config: DiarizeConfig = DiarizeConfig()) -> None:
        self.config = config
        self.streams = {d: DeviceStream() for d in DEVICES}
        self.connected = {d: False for d in DEVICES}
        self.recording = False
        self.calibration = Calibration()
        self._reset_timeline()

    def _reset_timeline(self) -> None:
        self._tracker = SegmentTracker(self.config, self.calibration.offset_db)
        self._next_frame = 0
        self._next_id = 0
        self._extra_b = 0  # B's shift found by comparing the two loudness curves
        self._last_realign = 0
        self.last_lag_score = 0.0

    # ---- connection and control -------------------------------------------
    def set_connected(self, device: str, value: bool) -> None:
        self.connected = {**self.connected, device: value}

    def set_calibration(self, calibration: Calibration) -> None:
        if not self.recording:
            self.calibration = calibration

    def start(self) -> None:
        for stream in self.streams.values():
            stream.reset()
        self._reset_timeline()
        self.recording = True

    def stop(self) -> list[PendingSegment]:
        """Stop recording and return whatever utterance was still open."""
        self.recording = False
        end = max((self._shift(d) + len(s.db) for d, s in self.streams.items()), default=0)
        out = self._run(end)
        out += self._cut(self._tracker.flush())
        return out

    # ---- audio in ---------------------------------------------------------
    def feed(self, device: str, data: bytes, arrival_ms: int) -> None:
        samples = pcm_to_array(data)
        stream = self.streams[device]
        stream.hear(samples)
        if self.recording and samples.size:
            stream.record(samples, arrival_ms)

    def levels(self) -> dict[str, float]:
        return {d: s.level_db for d, s in self.streams.items()}

    # ---- timeline ---------------------------------------------------------
    def _t_ref(self) -> int | None:
        starts = [s.t0_ms for s in self.streams.values() if s.t0_ms is not None]
        return min(starts) if starts else None

    def _base_shift(self, device: str) -> int:
        t_ref, t0 = self._t_ref(), self.streams[device].t0_ms
        if t_ref is None or t0 is None:
            return 0
        return round((t0 - t_ref) / FRAME_MS)

    def _shift(self, device: str) -> int:
        """Common frame of this device's frame 0."""
        return self._base_shift(device) + (self._extra_b if device == "B" else 0)

    def _level(self, device: str, k: int) -> float:
        i = k - self._shift(device)
        db = self.streams[device].db
        return db[i] if 0 <= i < len(db) else SILENCE_DB

    def _ready_until(self) -> int:
        """First common frame not yet known to every connected device."""
        live = [d for d in DEVICES if self.connected[d] and self.streams[d].t0_ms is not None]
        pool = live or [d for d in DEVICES if self.streams[d].t0_ms is not None]
        if not pool:
            return 0
        return min(self._shift(d) + len(self.streams[d].db) for d in pool) - LATENCY_FRAMES

    def process(self) -> list[PendingSegment]:
        """Judge the frames that have arrived from both devices; return utterances that ended."""
        if not self.recording:
            return []
        return self._run(self._ready_until())

    def _run(self, until: int) -> list[PendingSegment]:
        raw: list[RawSegment] = []
        for k in range(self._next_frame, until):
            raw += self._tracker.feed(k, self._level("A", k), self._level("B", k))
        self._next_frame = max(self._next_frame, until)
        if self._next_frame - self._last_realign >= REALIGN_EVERY_FRAMES:
            self._realign()
        return self._cut(raw)

    def _realign(self) -> None:
        self._last_realign = self._next_frame
        a, b = self.streams["A"].db, self.streams["B"].db
        if not a or not b:
            return
        lo = max(0, self._next_frame - REALIGN_WINDOW_FRAMES)
        # place both on the common timeline using only the arrival-time shift, then compare
        sa = [self._base_level("A", k) for k in range(lo, self._next_frame)]
        sb = [self._base_level("B", k) for k in range(lo, self._next_frame)]
        lag, score = estimate_lag(np.array(sa), np.array(sb))
        self.last_lag_score = score
        if score >= MIN_SCORE:
            self._extra_b = lag

    def _base_level(self, device: str, k: int) -> float:
        i = k - self._base_shift(device)
        db = self.streams[device].db
        return db[i] if 0 <= i < len(db) else SILENCE_DB

    # ---- cutting ----------------------------------------------------------
    def _cut(self, raw: list[RawSegment]) -> list[PendingSegment]:
        out = []
        for seg in raw:
            device = seg.speaker or self._louder(seg)
            audio = self._audio(device, seg.start_frame - PAD_FRAMES, seg.end_frame + PAD_FRAMES)
            out.append(
                PendingSegment(
                    id=self._next_id,
                    speaker=seg.speaker,
                    start_ms=seg.start_frame * FRAME_MS,
                    end_ms=seg.end_frame * FRAME_MS,
                    overlap=seg.overlap,
                    mean_db=seg.mean_db,
                    audio=audio,
                )
            )
            self._next_id += 1
        return out

    def _louder(self, seg: RawSegment) -> str:
        span = range(seg.start_frame, seg.end_frame)
        mean = {d: sum(self._level(d, k) for k in span) / max(1, len(span)) for d in DEVICES}
        return max(DEVICES, key=lambda d: mean[d])

    def _audio(self, device: str, start_frame: int, end_frame: int) -> np.ndarray:
        shift = self._shift(device)
        samples = self.streams[device].samples_between(
            (start_frame - shift) * FRAME_SAMPLES, (end_frame - shift) * FRAME_SAMPLES
        )
        return to_float(samples)
