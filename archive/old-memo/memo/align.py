"""Line up the two devices' streams by comparing their loudness envelopes.

Each browser starts its stream at a slightly different moment and network delay differs, so the
server's arrival times are only accurate to a few tens of ms. Both mics hear the same conversation,
so the shape of the two loudness curves matches; the shift that matches best is the correction.
"""

from __future__ import annotations

import numpy as np

MAX_LAG_FRAMES = 20  # +-1 s
MIN_OVERLAP_FRAMES = 40
MIN_SCORE = 0.4
ACTIVITY_CAP_DB = 40.0


def activity(db: np.ndarray) -> np.ndarray:
    """Loudness above the quiet floor, capped, so loud speech dominates and steady noise drops out."""
    if db.size == 0:
        return db
    return np.clip(db - np.percentile(db, 10), 0.0, ACTIVITY_CAP_DB)


def estimate_lag(a: np.ndarray, b: np.ndarray, max_lag: int = MAX_LAG_FRAMES) -> tuple[int, float]:
    """Return (lag, score) with a[k] ~ b[k - lag]: B's frame j belongs at common frame j + lag.

    score is the Pearson correlation at that lag. (0, 0.0) when there is too little to compare.
    """
    a, b = activity(np.asarray(a, dtype=float)), activity(np.asarray(b, dtype=float))
    best_lag, best = 0, 0.0
    for lag in range(-max_lag, max_lag + 1):
        lo, hi = max(0, lag), min(a.size, b.size + lag)
        if hi - lo < MIN_OVERLAP_FRAMES:
            continue
        x, y = a[lo:hi], b[lo - lag : hi - lag]
        if x.std() < 1e-6 or y.std() < 1e-6:
            continue
        score = float(np.corrcoef(x, y)[0, 1])
        if score > best:
            best_lag, best = lag, score
    return best_lag, best
