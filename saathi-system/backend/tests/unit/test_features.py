"""
Unit tests for the pure-math feature extractors.

These tests are intentionally self-contained: no MediaPipe, no OpenCV
required. We construct synthetic landmark grids and assert geometric
invariants. Run with:  pytest backend/tests/unit/test_features.py
"""

from __future__ import annotations

import math
import numpy as np
import pytest

from app.detection import features as feat


# ─────────────────────────── EAR ───────────────────────────────────────

def _open_eye_pts() -> np.ndarray:
    """Reference open eye: width 60, height 18 → EAR ≈ 0.3."""
    return np.array([
        (0,   0),     # p1 outer corner
        (15, -9),     # p2 upper-1
        (45, -9),     # p3 upper-2
        (60,  0),     # p4 inner corner
        (45,  9),     # p5 lower-2
        (15,  9),     # p6 lower-1
    ], dtype=np.float32)


def _closed_eye_pts() -> np.ndarray:
    """Closed eye: vertical distances ~0."""
    return np.array([
        (0,  0), (15, 0), (45, 0), (60, 0), (45, 0), (15, 0),
    ], dtype=np.float32)


def test_ear_open_eye_in_normal_range():
    ear = feat.eye_aspect_ratio(_open_eye_pts())
    assert 0.25 < ear < 0.35, f"EAR for open eye should be ~0.3, got {ear}"


def test_ear_closed_eye_near_zero():
    ear = feat.eye_aspect_ratio(_closed_eye_pts())
    assert ear < 0.05, f"EAR for closed eye should be near 0, got {ear}"


def test_ear_open_greater_than_closed():
    assert feat.eye_aspect_ratio(_open_eye_pts()) \
        > feat.eye_aspect_ratio(_closed_eye_pts())


def test_ear_invalid_shape_raises():
    with pytest.raises(ValueError):
        feat.eye_aspect_ratio(np.zeros((5, 2)))


def test_ear_zero_horizontal_returns_zero():
    """Degenerate eye where p1 == p4 → no horizontal span → safe 0."""
    pts = np.zeros((6, 2), dtype=np.float32)
    assert feat.eye_aspect_ratio(pts) == 0.0


def test_average_ear_handles_one_open_one_closed():
    avg = feat.average_ear(_open_eye_pts(), _closed_eye_pts())
    assert 0.10 < avg < 0.20, f"avg should be midpoint-ish, got {avg}"


# ─────────────────────────── MAR ───────────────────────────────────────

def test_mar_closed_mouth_low():
    pts = np.array([
        (0, 0),    # outer left
        (60, 0),   # outer right
        (30, -2),  # upper lip
        (30, 2),   # lower lip
        (10, 0),   # inner left
        (50, 0),   # inner right
    ], dtype=np.float32)
    mar = feat.mouth_aspect_ratio(pts)
    assert mar < 0.1


def test_mar_yawn_high():
    pts = np.array([
        (0, 0), (60, 0), (30, -25), (30, 25), (10, 0), (50, 0),
    ], dtype=np.float32)
    mar = feat.mouth_aspect_ratio(pts)
    assert mar > 0.6, f"yawning MAR should exceed 0.6, got {mar}"


def test_mar_invalid_shape_raises():
    with pytest.raises(ValueError):
        feat.mouth_aspect_ratio(np.zeros((4, 2)))


# ────────────────── Head pose (no-OpenCV fallback path) ────────────────

def _neutral_face_pose_pts() -> np.ndarray:
    """6 landmarks in pose-detector order, frontal pose."""
    return np.array([
        (320, 240),     # nose tip — centered
        (320, 320),     # chin
        (380, 220),     # right eye outer
        (260, 220),     # left eye outer
        (370, 280),     # right mouth corner
        (270, 280),     # left mouth corner
    ], dtype=np.float32)


def test_head_pose_neutral_returns_small_angles():
    pts = _neutral_face_pose_pts()
    pitch, yaw, roll = feat.estimate_head_pose(pts, (640, 480))
    # Whether OpenCV is present or not, a frontal-symmetric face must
    # produce small yaw/roll. (Pitch can be larger because nose-tip y
    # vs. chin y is not symmetric.)
    assert abs(yaw) < 30, f"frontal face yaw should be small, got {yaw}"
    assert abs(roll) < 30, f"frontal face roll should be small, got {roll}"


def test_head_pose_yaw_changes_when_nose_offset_horizontally():
    """
    The exact sign of yaw depends on whether the camera image is mirrored
    (selfie view) and on the right-handed coordinate convention solvePnP
    returns. We assert magnitude only — a horizontal nose offset must
    produce a *nonzero* yaw, and the sign must be opposite for opposite
    offsets. That's the invariant that actually matters for downstream
    fatigue scoring (which uses |yaw|).
    """
    base = _neutral_face_pose_pts()
    pts_right = base.copy(); pts_right[0, 0] += 80
    pts_left  = base.copy(); pts_left[0, 0]  -= 80
    _, yaw_r, _ = feat.estimate_head_pose(pts_right, (640, 480))
    _, yaw_l, _ = feat.estimate_head_pose(pts_left,  (640, 480))
    assert abs(yaw_r) > 5, f"shifted nose should produce nonzero yaw, got {yaw_r}"
    assert abs(yaw_l) > 5, f"shifted nose should produce nonzero yaw, got {yaw_l}"
    assert (yaw_r > 0) != (yaw_l > 0), \
        f"yaw sign must flip for opposite offsets, got {yaw_r} and {yaw_l}"


def test_head_pose_roll_when_eyeline_tilted():
    pts = _neutral_face_pose_pts().copy()
    pts[2, 1] -= 40   # right eye higher → eyeline tilted upward
    _, _, roll = feat.estimate_head_pose(pts, (640, 480))
    assert abs(roll) > 5, f"tilted eyeline should produce nonzero roll, got {roll}"


def test_head_pose_invalid_shape_raises():
    with pytest.raises(ValueError):
        feat.estimate_head_pose(np.zeros((5, 2)), (640, 480))


# ───────────────────── Landmark slicing ───────────────────────────────

def test_extract_eye_arrays_returns_correct_shapes():
    landmarks = np.zeros((468, 2), dtype=np.float32)
    left, right, mouth, pose = feat.extract_eye_arrays(landmarks)
    assert left.shape == (6, 2)
    assert right.shape == (6, 2)
    assert mouth.shape == (6, 2)
    assert pose.shape == (6, 2)


def test_extract_eye_arrays_too_few_landmarks_raises():
    with pytest.raises(ValueError):
        feat.extract_eye_arrays(np.zeros((100, 2)))
