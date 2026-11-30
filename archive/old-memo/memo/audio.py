"""PCM helpers. Browsers send 16 kHz mono int16 little-endian; levels are measured per 50 ms frame."""

from __future__ import annotations

import numpy as np

SAMPLE_RATE = 16_000
FRAME_MS = 50
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000
SILENCE_DB = -90.0


def pcm_to_array(data: bytes) -> np.ndarray:
    """int16 samples from little-endian bytes. A trailing odd byte is dropped."""
    return np.frombuffer(data[: len(data) // 2 * 2], dtype="<i2")


def to_float(samples: np.ndarray) -> np.ndarray:
    return samples.astype(np.float32) / 32768.0


def rms_db(samples: np.ndarray) -> float:
    """RMS level in dBFS of int16 samples (SILENCE_DB for empty or digital silence)."""
    if samples.size == 0:
        return SILENCE_DB
    x = to_float(samples)
    return float(max(SILENCE_DB, 20.0 * np.log10(np.sqrt(np.mean(x * x)) + 1e-9)))


def frames_db(samples: np.ndarray) -> list[float]:
    """Level of each whole 50 ms frame. Samples that do not fill a frame are ignored."""
    n = samples.size // FRAME_SAMPLES
    if n == 0:
        return []
    x = to_float(samples[: n * FRAME_SAMPLES]).reshape(n, FRAME_SAMPLES)
    db = 20.0 * np.log10(np.sqrt(np.mean(x * x, axis=1)) + 1e-9)
    return [float(v) for v in np.maximum(db, SILENCE_DB)]
