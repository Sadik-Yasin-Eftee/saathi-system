"""
Unit tests for the FusionEngine.

We feed it synthetic FrameFeatures with controlled timestamps and EAR
values, then assert PERCLOS, blink detection, and alert-level outputs.
Determinism comes from passing timestamps explicitly — no clock involved.
"""

from __future__ import annotations

import pytest

from app.fusion.engine import FusionEngine, FusionConfig
from app.models.schemas import (
    FrameFeatures, HeadPose, EyeState, AlertLevel, SessionConfig,
)


def _frame(
    ts: float,
    eye_state: EyeState = EyeState.OPEN,
    ear: float = 0.30,
    mar: float = 0.1,
    head: HeadPose = None,
    face: bool = True,
) -> FrameFeatures:
    return FrameFeatures(
        timestamp=ts,
        ear=ear,
        mar=mar,
        head_pose=head or HeadPose(),
        eye_state=eye_state,
        face_detected=face,
        landmark_confidence=0.95,
    )


# ─────────────────────────── PERCLOS ───────────────────────────────────

def test_perclos_zero_when_eyes_always_open():
    eng = FusionEngine()
    state = None
    for i in range(30):
        state = eng.update(_frame(float(i), EyeState.OPEN))
    assert state is not None
    assert state.perclos == 0.0


def test_perclos_full_when_eyes_always_closed():
    eng = FusionEngine()
    state = None
    for i in range(30):
        state = eng.update(_frame(float(i), EyeState.CLOSED, ear=0.10))
    assert state is not None
    assert state.perclos == 100.0


def test_perclos_half_when_alternating():
    eng = FusionEngine()
    state = None
    for i in range(30):
        es = EyeState.CLOSED if i % 2 == 0 else EyeState.OPEN
        state = eng.update(_frame(float(i), es, ear=0.10 if i % 2 == 0 else 0.30))
    assert state is not None
    assert 40 < state.perclos < 60


def test_perclos_window_evicts_old_data():
    """PERCLOS over the last 30s should ignore samples older than 30s."""
    eng = FusionEngine(fusion_config=FusionConfig(perclos_window_s=30.0))
    # 30 closed frames at t=0..29
    for i in range(30):
        eng.update(_frame(float(i), EyeState.CLOSED, ear=0.10))
    # Now 30 open frames at t=60..89 (the closed ones are >30s old)
    state = None
    for i in range(60, 90):
        state = eng.update(_frame(float(i), EyeState.OPEN))
    assert state is not None
    assert state.perclos == 0.0, \
        f"old closed samples should be evicted, got perclos={state.perclos}"


# ─────────────────────────── Blink rate ────────────────────────────────

def test_blink_detected_for_short_closure():
    eng = FusionEngine()
    # Open at t=0, closed t=0.1..0.3, open again at t=0.4
    eng.update(_frame(0.0, EyeState.OPEN))
    eng.update(_frame(0.1, EyeState.CLOSED, ear=0.10))
    eng.update(_frame(0.2, EyeState.CLOSED, ear=0.10))
    eng.update(_frame(0.3, EyeState.CLOSED, ear=0.10))
    state = eng.update(_frame(0.4, EyeState.OPEN))
    assert state.blink_rate > 0, \
        f"a 200ms closure should register as a blink, got rate {state.blink_rate}"


def test_long_closure_does_not_count_as_blink():
    """Closures > blink_max_duration_s are *not* blinks (they're drowsiness)."""
    eng = FusionEngine(fusion_config=FusionConfig(blink_max_duration_s=0.4))
    eng.update(_frame(0.0, EyeState.OPEN))
    # Closed for 1 full second
    for i in range(1, 11):
        eng.update(_frame(i * 0.1, EyeState.CLOSED, ear=0.10))
    state = eng.update(_frame(1.1, EyeState.OPEN))
    assert state.blink_rate == 0.0, \
        f"long closure should not be a blink, got {state.blink_rate}"


# ─────────────────────────── Yawn detection ────────────────────────────

def test_yawn_detected_when_mar_high_for_long_enough():
    cfg = FusionConfig(min_yawn_duration_s=1.0, mar_yawn_threshold=0.6)
    eng = FusionEngine(fusion_config=cfg)
    # Mouth open from t=0 to t=2 (well above the 1s min)
    for i in range(20):
        eng.update(_frame(i * 0.1, mar=0.7))
    state = eng.update(_frame(2.1, mar=0.1))
    assert state.yawn_rate > 0, "sustained MAR>0.6 should register a yawn"


def test_quick_mouth_open_does_not_yawn():
    cfg = FusionConfig(min_yawn_duration_s=1.0, mar_yawn_threshold=0.6)
    eng = FusionEngine(fusion_config=cfg)
    eng.update(_frame(0.0, mar=0.7))
    state = eng.update(_frame(0.3, mar=0.1))  # only 0.3s — below threshold
    assert state.yawn_rate == 0.0


# ─────────────────────────── Alert levels ──────────────────────────────

def test_no_face_returns_no_alert_state():
    eng = FusionEngine()
    state = eng.update(_frame(0.0, face=False))
    assert state.alert_level == AlertLevel.NONE
    assert state.ai_confidence == 0.0


def test_alert_levels_escalate_with_perclos():
    """Sweep PERCLOS from 0 to 100 and confirm the engine produces a
    range of alert levels. We interleave closed/open frames so they
    *all* sit inside the PERCLOS window (otherwise early-window frames
    age out and we never see the intended PERCLOS)."""
    cfg = SessionConfig(perclos_threshold=30.0, sensitivity="balanced")
    levels_seen = set()

    for target_pct in (0, 30, 60, 90):
        eng = FusionEngine(session_config=cfg)
        # 50 frames spaced 0.5s apart → all inside the 30s PERCLOS window.
        # `target_pct` of them are CLOSED, distributed evenly.
        for i in range(50):
            es = EyeState.CLOSED if (i * 100 // 50) < target_pct else EyeState.OPEN
            ear = 0.10 if es == EyeState.CLOSED else 0.30
            state = eng.update(_frame(i * 0.5, es, ear=ear))
        levels_seen.add(int(state.alert_level))

    assert len(levels_seen) >= 3, \
        f"expected escalation across PERCLOS sweep, saw levels {levels_seen}"


def test_sensitivity_shifts_thresholds():
    """Conservative should fire earlier than relaxed for the same PERCLOS."""
    target_pct = 40  # mid-range — should be ambiguous between sensitivities
    levels = {}
    for sens in ("conservative", "balanced", "relaxed"):
        eng = FusionEngine(session_config=SessionConfig(
            sensitivity=sens, perclos_threshold=30.0,
        ))
        # Interleave so all 40 frames are within the 30s PERCLOS window
        for i in range(40):
            es = EyeState.CLOSED if (i * 100 // 40) < target_pct else EyeState.OPEN
            ear = 0.1 if es == EyeState.CLOSED else 0.30
            state = eng.update(_frame(i * 0.5, es, ear=ear))
        levels[sens] = int(state.alert_level)
    assert levels["conservative"] >= levels["balanced"] >= levels["relaxed"], \
        f"sensitivity ordering violated: {levels}"


# ─────────────────────────── Fatigue score ─────────────────────────────

def test_fatigue_score_in_valid_range():
    eng = FusionEngine()
    for i in range(60):
        state = eng.update(_frame(float(i), EyeState.OPEN))
    assert 0 <= state.fatigue_score <= 100


def test_fatigue_increases_with_perclos():
    eng_low = FusionEngine()
    for i in range(60):
        s_low = eng_low.update(_frame(float(i), EyeState.OPEN))
    eng_hi = FusionEngine()
    for i in range(60):
        s_hi = eng_hi.update(_frame(float(i), EyeState.CLOSED, ear=0.10))
    assert s_hi.fatigue_score > s_low.fatigue_score
