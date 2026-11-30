"""Volume-difference speaker separation and device alignment, with synthetic two-device audio."""

import numpy as np

from memo.align import estimate_lag
from memo.audio import FRAME_MS, SAMPLE_RATE, frames_db
from memo.diarize import Calibration, DiarizeConfig, SegmentTracker, calibrate
from memo.room import Room

CHUNK = 1600  # 100 ms, what the browser sends


def make_streams(turns, seconds, near=0.2, far=0.05, floor=0.002, seed=1):
    """turns: (speaker, start_s, end_s). Each device hears its own person `near`, the other `far`."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SAMPLE_RATE)
    out = {"A": rng.normal(0, floor, n), "B": rng.normal(0, floor, n)}
    for speaker, start, end in turns:
        lo, hi = int(start * SAMPLE_RATE), int(end * SAMPLE_RATE)
        voice = rng.normal(0, 1, hi - lo) * (0.5 + 0.5 * np.sin(np.linspace(0, 30, hi - lo)) ** 2)
        for dev in "AB":
            out[dev][lo:hi] += voice * (near if dev == speaker else far)
    return {d: (np.clip(v, -1, 1) * 32767).astype("<i2") for d, v in out.items()}


def stream_into(room, streams, offset_b_ms=0):
    """Send both devices' audio in 100 ms chunks, B's stream starting offset_b_ms later."""
    skip = int(offset_b_ms * SAMPLE_RATE / 1000)
    pieces = {"A": streams["A"], "B": streams["B"][skip:]}
    base = 1_000_000
    for i in range(0, len(streams["A"]), CHUNK):
        for dev in "AB":
            chunk = pieces[dev][i : i + CHUNK]
            if chunk.size:
                start = base + (offset_b_ms if dev == "B" else 0) + i * 1000 // SAMPLE_RATE
                room.feed(dev, chunk.tobytes(), start + chunk.size * 1000 // SAMPLE_RATE)
    return room.process()


def run(turns, seconds=12, **kw):
    room = Room()
    for d in "AB":
        room.set_connected(d, True)
    room.start()
    found = stream_into(room, make_streams(turns, seconds), **kw)
    found += room.stop()
    return found


def test_louder_device_decides_the_speaker():
    found = run([("A", 1.0, 3.0), ("B", 4.5, 6.5), ("A", 8.0, 9.5)])
    assert [s.speaker for s in found] == ["A", "B", "A"]
    assert not any(s.overlap for s in found)


def test_segment_times_follow_the_speech():
    found = run([("A", 1.0, 3.0), ("B", 4.5, 6.5)])
    for seg, (start, end) in zip(found, [(1.0, 3.0), (4.5, 6.5)]):
        assert abs(seg.start_ms / 1000 - start) < 0.3
        assert abs(seg.end_ms / 1000 - end) < 0.3


def test_audio_comes_from_the_speakers_own_device():
    found = run([("A", 1.0, 3.0), ("B", 4.5, 6.5)])
    # own device is `near` (0.2), so its RMS is well above the other device's (0.05)
    a, b = found
    assert 0.05 < float(np.sqrt(np.mean(a.audio**2))) < 0.2
    assert float(np.sqrt(np.mean(b.audio**2))) > 0.05


def test_quiet_room_makes_no_segments():
    assert run([]) == []


def test_short_pause_does_not_split_one_speaker():
    found = run([("A", 1.0, 2.5), ("A", 3.0, 4.5)])
    assert [s.speaker for s in found] == ["A"]


def test_equal_levels_are_not_assigned_to_anyone_but_marked_overlap():
    room = Room()
    for d in "AB":
        room.set_connected(d, True)
    room.start()
    streams = make_streams([("A", 1.0, 3.0)], 5, near=0.1, far=0.1)
    found = stream_into(room, streams) + room.stop()
    assert len(found) == 1 and found[0].speaker is None and found[0].overlap


def test_stream_offset_is_corrected_by_comparing_loudness():
    turns = [("A", 1 + 6 * i, 3 + 6 * i) if i % 2 == 0 else ("B", 1 + 6 * i, 3 + 6 * i) for i in range(12)]
    room = Room()
    for d in "AB":
        room.set_connected(d, True)
    room.start()
    streams = make_streams(turns, 75)
    # B's stream is really 300 ms behind what its arrival time says (late start the server cannot see)
    shifted = {"A": streams["A"], "B": np.concatenate([np.zeros(int(0.3 * SAMPLE_RATE), "<i2"), streams["B"]])}
    stream_into(room, shifted)
    assert room.last_lag_score > 0.4
    assert abs(room._extra_b * FRAME_MS + 300) <= FRAME_MS


def test_estimate_lag_recovers_a_known_shift():
    rng = np.random.default_rng(3)
    env = np.abs(rng.normal(0, 1, 400)) * (rng.random(400) > 0.7) * 30 - 60
    a = env[10:310]
    b = env[0:300]  # b[j] = env[j]; a[k] = env[k + 10] -> a[k] ~ b[k + 10] -> lag -10
    lag, score = estimate_lag(a, b)
    assert lag == -10 and score > 0.9


def test_calibration_centres_the_decision_line_for_unequal_gains():
    # B's mic is 6 dB hotter, so A's voice only beats B by 2 dB and B's beats A by 14 dB
    cal = calibrate([2.0] * 20, [-14.0] * 20)
    assert cal.ok and cal.offset_db == -6.0
    assert calibrate([2.0] * 3, [-14.0] * 20) == Calibration()
    assert calibrate([-5.0] * 20, [3.0] * 20) == Calibration()  # swapped devices


def test_calibrated_offset_fixes_a_hot_microphone():
    tracker = SegmentTracker(DiarizeConfig(), offset_db=-6.0)
    out = []
    for k in range(60):
        speaking = 10 <= k < 40
        out += tracker.feed(k, -30.0 if speaking else -70.0, -32.0 if speaking else -70.0)
    out += tracker.flush()
    # raw diff is +2 dB (inside the margin), but minus the offset it is +8 dB -> A
    assert [s.speaker for s in out] == ["A"]


def test_frames_db_ignores_partial_frames():
    assert len(frames_db(np.zeros(800 * 3 + 100, "<i2"))) == 3


def test_leading_digital_silence_does_not_pin_the_noise_floor():
    """A device that sends zeros before its mic starts must not make later room noise look like speech."""
    tracker = SegmentTracker(DiarizeConfig())
    out = []
    for k in range(0, 40):  # B is muted (exact zeros), A has a quiet room
        out += tracker.feed(k, -54.0, -90.0)
    for k in range(40, 140):  # B's mic comes alive; both rooms are quiet, only A talks for 2 s
        talking = 60 <= k < 100
        out += tracker.feed(k, -14.0 if talking else -54.0, -30.0 if talking else -54.0)
    for k in range(140, 200):
        out += tracker.feed(k, -54.0, -54.0)
    assert [s.speaker for s in out] == ["A"]
