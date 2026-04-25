"""
Unit tests for SessionManager.

Verify session isolation, lifecycle, config updates, and summary correctness.
"""

from __future__ import annotations

import pytest

from app.core.session_manager import SessionManager
from app.models.schemas import (
    SessionConfig, FrameFeatures, HeadPose, EyeState, AlertLevel,
)


def _f(ts: float, eye: EyeState = EyeState.OPEN, ear: float = 0.30) -> FrameFeatures:
    return FrameFeatures(
        timestamp=ts, ear=ear, mar=0.1,
        head_pose=HeadPose(), eye_state=eye,
        face_detected=True, landmark_confidence=0.95,
    )


def test_start_creates_unique_session_ids():
    mgr = SessionManager()
    a = mgr.start()
    b = mgr.start()
    assert a != b
    assert mgr.get_config(a) is not None
    assert mgr.get_config(b) is not None


def test_sessions_are_isolated():
    mgr = SessionManager()
    a = mgr.start()
    b = mgr.start()
    # Drive PERCLOS up in `a`, leave `b` clean
    for i in range(40):
        mgr.process_features(a, _f(float(i), EyeState.CLOSED, ear=0.10))
    for i in range(40):
        mgr.process_features(b, _f(float(i), EyeState.OPEN))
    sa = mgr.summary(a)
    sb = mgr.summary(b)
    assert sa.average_perclos > 50
    assert sb.average_perclos < 5


def test_process_unknown_session_returns_none():
    mgr = SessionManager()
    result = mgr.process_features("does-not-exist", _f(0.0))
    assert result is None


def test_end_returns_summary_with_correct_duration():
    mgr = SessionManager()
    sid = mgr.start()
    for i in range(10):
        mgr.process_features(sid, _f(float(i)))
    summary = mgr.end(sid)
    assert summary is not None
    assert summary.session_id == sid
    assert summary.ended_at is not None
    assert summary.duration_seconds >= 0


def test_end_unknown_session_returns_none():
    mgr = SessionManager()
    assert mgr.end("nope") is None


def test_discard_removes_session():
    mgr = SessionManager()
    sid = mgr.start()
    assert mgr.get_config(sid) is not None
    mgr.discard(sid)
    assert mgr.get_config(sid) is None


def test_update_config_changes_sensitivity():
    mgr = SessionManager()
    sid = mgr.start(SessionConfig(sensitivity="balanced"))
    new = SessionConfig(sensitivity="conservative", perclos_threshold=20.0)
    updated = mgr.update_config(sid, new)
    assert updated is not None
    assert updated.sensitivity == "conservative"
    # And that it's reflected in the config getter
    fresh = mgr.get_config(sid)
    assert fresh.sensitivity == "conservative"
    assert fresh.perclos_threshold == 20.0


def test_summary_counts_events_by_level():
    mgr = SessionManager()
    # Force everything to fire by making the policy permissive via
    # a permissive config — relaxed sensitivity raises threshold,
    # which is what we want here for events to actually accumulate.
    sid = mgr.start(SessionConfig(sensitivity="conservative", perclos_threshold=20.0))
    # Drive a long sustained closure
    for i in range(200):
        eye = EyeState.CLOSED if 50 < i < 180 else EyeState.OPEN
        ear = 0.10 if eye == EyeState.CLOSED else 0.30
        mgr.process_features(sid, _f(float(i), eye, ear=ear))
    summary = mgr.summary(sid)
    assert summary is not None
    assert summary.total_events >= 1, \
        f"sustained closure should fire ≥1 event, got {summary.total_events}"
    by_level = summary.events_by_level
    assert sum(by_level.values()) == summary.total_events


def test_face_loss_does_not_corrupt_perclos():
    """Frames with face_detected=False shouldn't push PERCLOS up."""
    mgr = SessionManager()
    sid = mgr.start()
    no_face = FrameFeatures(
        timestamp=0.0, ear=0.0, mar=0.0,
        head_pose=HeadPose(), eye_state=EyeState.OPEN,
        face_detected=False, landmark_confidence=0.0,
    )
    for i in range(30):
        no_face.timestamp = float(i)
        mgr.process_features(sid, no_face)
    summary = mgr.summary(sid)
    assert summary is not None
    assert summary.average_perclos == 0.0, \
        f"face-loss must not inflate PERCLOS, got {summary.average_perclos}"
