"""Speech-to-text for one utterance at a time. Local only (faster-whisper); nothing leaves this PC."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

import numpy as np


class SegmentTranscriber(Protocol):
    name: str

    def transcribe(self, audio: np.ndarray) -> str: ...


class WhisperSegmentTranscriber:
    def __init__(self) -> None:
        from server.transcription import WhisperTranscriber

        self._inner = WhisperTranscriber()
        self.name = self._inner.name

    def transcribe(self, audio: np.ndarray) -> str:
        return self._inner.transcribe_array(audio)


class StaticSegmentTranscriber:
    """Returns the given texts in order, then empty strings. For tests and demos without a model."""

    def __init__(self, texts: Sequence[str]) -> None:
        self.name = "static"
        self._texts = list(texts)
        self._calls = 0

    def transcribe(self, audio: np.ndarray) -> str:
        i, self._calls = self._calls, self._calls + 1
        return self._texts[i] if i < len(self._texts) else ""
