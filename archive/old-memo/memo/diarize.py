"""Speaker separation from loudness: each person's own device hears them louder than the other device does.

Per 50 ms frame, compare the two devices' levels. A is the speaker when A's device is louder than B's by
`margin_db`; B when the reverse; otherwise both devices hear about the same (overlap, or a person who is
equally far from both). Nothing here looks at voice characteristics, so it only works while the devices
stay where they are, one in front of each person.
"""

from __future__ import annotations

from dataclasses import dataclass
from statistics import median

DEVICES = ("A", "B")
NO_SIGNAL_DB = -80.0


@dataclass(frozen=True)
class DiarizeConfig:
    speech_db: float = 12.0  # a frame is speech when a device is this far above its own quiet floor
    margin_db: float = 4.0  # level difference that decides who is speaking
    min_run_frames: int = 6  # a speaker change shorter than this (300 ms) is absorbed
    hold_frames: int = 14  # 700 ms of quiet ends an utterance
    min_segment_frames: int = 6
    max_segment_frames: int = 560  # 28 s: cut long speech so it fits one transcription call
    overlap_ratio: float = 0.2  # share of "both" frames that marks a segment as overlapping


@dataclass(frozen=True)
class RawSegment:
    start_frame: int
    end_frame: int  # exclusive
    speaker: str | None  # None when the level difference never decides
    overlap: bool
    mean_db: float  # level on the speaker's own device (the louder one if speaker is None)


@dataclass
class _Frame:
    k: int
    label: str | None  # "A" / "B" / "both", None for a quiet frame
    diff: float
    db_a: float
    db_b: float


@dataclass
class _Run:
    label: str
    frames: list[_Frame]


class NoiseFloor:
    """Quiet-level tracker: falls fast to quieter frames, creeps up only through near-floor frames so speech never lifts it."""

    FALL = 0.3
    RISE = 0.02
    RISE_BAND_DB = 6.0

    def __init__(self) -> None:
        self.value: float | None = None

    def update(self, db: float) -> float:
        if db <= NO_SIGNAL_DB:  # exact digital silence: a muted or not-yet-started mic, not a quiet room
            return db if self.value is None else self.value
        if self.value is None or db < self.value:
            self.value = db if self.value is None else self.value + self.FALL * (db - self.value)
        elif db < self.value + self.RISE_BAND_DB:
            self.value += self.RISE * (db - self.value)
        return self.value


class SegmentTracker:
    """Feed it one frame pair at a time; it hands back utterances once they have ended."""

    def __init__(self, config: DiarizeConfig = DiarizeConfig(), offset_db: float = 0.0) -> None:
        self.config = config
        self.offset_db = offset_db  # A-minus-B level difference when both people talk equally loud
        self._floors = {d: NoiseFloor() for d in DEVICES}
        self._open: list[_Frame] = []
        self._gap = 0

    def feed(self, k: int, db_a: float, db_b: float) -> list[RawSegment]:
        cfg = self.config
        rel_a = db_a - self._floors["A"].update(db_a)
        rel_b = db_b - self._floors["B"].update(db_b)
        diff = db_a - db_b - self.offset_db
        if max(rel_a, rel_b) >= cfg.speech_db:
            label = "A" if diff >= cfg.margin_db else "B" if diff <= -cfg.margin_db else "both"
            self._open.append(_Frame(k, label, diff, db_a, db_b))
            self._gap = 0
        elif self._open:
            self._open.append(_Frame(k, None, diff, db_a, db_b))
            self._gap += 1
        out: list[RawSegment] = []
        if self._open and self._gap >= cfg.hold_frames:
            out = self._close()
        elif len(self._open) >= cfg.max_segment_frames:
            out = self._close()
        return out

    def flush(self) -> list[RawSegment]:
        return self._close() if self._open else []

    def _close(self) -> list[RawSegment]:
        frames = _trim(self._open)
        self._open, self._gap = [], 0
        return split_segments(frames, self.config)


def _trim(frames: list[_Frame]) -> list[_Frame]:
    end = len(frames)
    while end and frames[end - 1].label is None:
        end -= 1
    return frames[:end]


def split_segments(frames: list[_Frame], cfg: DiarizeConfig) -> list[RawSegment]:
    runs = _merge_short(_runs(frames), cfg)
    out = []
    for run in runs:
        active = [f for f in run.frames if f.label is not None]
        if len(active) < cfg.min_segment_frames:
            continue
        both = sum(1 for f in active if f.label == "both")
        overlap = both / len(active) >= cfg.overlap_ratio
        speaker = run.label if run.label in DEVICES else _decide(active, cfg)
        key = "db_b" if speaker == "B" else "db_a" if speaker == "A" else None
        if key:
            mean_db = sum(getattr(f, key) for f in active) / len(active)
        else:
            mean_db = sum(max(f.db_a, f.db_b) for f in active) / len(active)
        out.append(RawSegment(run.frames[0].k, run.frames[-1].k + 1, speaker, overlap, mean_db))
    return out


def _decide(active: list[_Frame], cfg: DiarizeConfig) -> str | None:
    mean = sum(f.diff for f in active) / len(active)
    if abs(mean) < cfg.margin_db / 2:
        return None
    return "A" if mean > 0 else "B"


def _runs(frames: list[_Frame]) -> list[_Run]:
    """Consecutive same-label frames; quiet frames inside stay with the run they fall in."""
    runs: list[_Run] = []
    pending: list[_Frame] = []  # quiet frames waiting to see which run they belong to
    for f in frames:
        if f.label is None:
            pending.append(f)
        elif runs and runs[-1].label == f.label:
            runs[-1].frames.extend(pending + [f])
            pending = []
        else:
            runs.append(_Run(f.label, [f]))
            pending = []  # a quiet stretch between two different labels splits them; drop it
    return runs


def _merge_short(runs: list[_Run], cfg: DiarizeConfig) -> list[_Run]:
    """Fold runs shorter than min_run_frames into a neighbour, then join neighbours with the same label."""
    if len(runs) < 2:
        return runs

    def size(r: _Run) -> int:
        return sum(1 for f in r.frames if f.label is not None)

    merged: list[_Run] = []
    for i, run in enumerate(runs):
        if size(run) >= cfg.min_run_frames or (not merged and i == len(runs) - 1):
            if merged and merged[-1].label == run.label:
                merged[-1].frames.extend(run.frames)
            else:
                merged.append(run)
        elif merged:
            merged[-1].frames.extend(run.frames)  # short: absorbed into the previous run
        else:
            runs[i + 1].frames[0:0] = run.frames  # short first run: absorbed into the next one
    return merged


@dataclass(frozen=True)
class Calibration:
    """Corrects for the two devices' different microphone gains (A-minus-B level when each person talks)."""

    offset_db: float = 0.0
    ok: bool = False


def calibrate(a_diffs: list[float], b_diffs: list[float], min_samples: int = 10) -> Calibration:
    """a_diffs: A-minus-B level while A spoke (positive). b_diffs: the same while B spoke (negative).

    The decision line goes midway between the two medians. Returns ok=False if either side is too short
    or if A did not come out louder than B (the devices were probably swapped or nobody spoke).
    """
    if len(a_diffs) < min_samples or len(b_diffs) < min_samples:
        return Calibration()
    med_a, med_b = median(a_diffs), median(b_diffs)
    if med_a <= med_b:
        return Calibration()
    return Calibration((med_a + med_b) / 2.0, True)
