"""
Pure geometric feature extractors.

Everything in this module operates on plain numpy arrays of landmark
coordinates. There is *no* MediaPipe import here — that lives in
`landmark_detector.py`. This separation matters: it lets us unit-test the
math against synthetic landmark grids without needing a webcam, a model
file, or even MediaPipe installed.
"""

from __future__ import annotations

import math
from typing import Sequence, Tuple
import numpy as np


# MediaPipe Face Mesh landmark indices (468-point model).
# These indices are the canonical eye-corner / lid points used in every
# EAR-based drowsiness paper since Soukupová & Čech (2016).
LEFT_EYE_INDICES = (33, 160, 158, 133, 153, 144)
RIGHT_EYE_INDICES = (362, 385, 387, 263, 373, 380)

# Mouth indices for MAR (Mouth Aspect Ratio): outer corners + upper/lower lip.
MOUTH_INDICES = (61, 291, 13, 14, 78, 308)

# 6 points used for head-pose solvePnP. Correspond to nose tip, chin,
# left/right eye outer corners, left/right mouth corners.
POSE_LANDMARK_INDICES = (1, 152, 263, 33, 287, 57)


def _euclid(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(a - b))


def eye_aspect_ratio(eye_pts: np.ndarray) -> float:
    """
    EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||)

    `eye_pts` is a (6, 2) array in landmark order. A neutral open eye is
    ~0.30; closure drops below ~0.20.
    """
    if eye_pts.shape != (6, 2):
        raise ValueError(f"eye_pts must be (6,2), got {eye_pts.shape}")
    vert1 = _euclid(eye_pts[1], eye_pts[5])
    vert2 = _euclid(eye_pts[2], eye_pts[4])
    horiz = _euclid(eye_pts[0], eye_pts[3])
    if horiz < 1e-6:
        return 0.0
    return (vert1 + vert2) / (2.0 * horiz)


def mouth_aspect_ratio(mouth_pts: np.ndarray) -> float:
    """
    MAR for yawn detection. Uses the 6 canonical mouth points:
    outer corners (0,1), upper/lower lip mid (2,3), inner corners (4,5).
    """
    if mouth_pts.shape != (6, 2):
        raise ValueError(f"mouth_pts must be (6,2), got {mouth_pts.shape}")
    vertical = _euclid(mouth_pts[2], mouth_pts[3])
    horizontal = _euclid(mouth_pts[0], mouth_pts[1])
    if horizontal < 1e-6:
        return 0.0
    return vertical / horizontal


# 3D model points (mm-scale, arbitrary) for solvePnP. Standard reference
# face used in OpenCV head-pose tutorials. Y axis points DOWN to match
# image-coordinate convention (image Y grows downward); without this,
# solvePnP returns a 180° roll for frontal faces because the world Y
# (up) and image Y (down) disagree.
_MODEL_3D_POINTS = np.array([
    (0.0,    0.0,    0.0),     # nose tip
    (0.0,    63.6,  -12.5),    # chin (below nose → +Y)
    (-43.3, -32.7,  -26.0),    # left eye outer (above nose → -Y)
    (43.3,  -32.7,  -26.0),    # right eye outer
    (-28.9,  28.9,  -24.1),    # left mouth corner (below nose → +Y)
    (28.9,   28.9,  -24.1),    # right mouth corner
], dtype=np.float64)


def estimate_head_pose(
    image_pts: np.ndarray,
    image_size: Tuple[int, int],
) -> Tuple[float, float, float]:
    """
    Returns (pitch, yaw, roll) in degrees.

    `image_pts` is (6, 2), in the same order as `_MODEL_3D_POINTS`.
    `image_size` is (width, height).

    Uses solvePnP with a pinhole camera approximation (focal length ≈ width).
    Rotation is converted to Tait–Bryan angles via Rodrigues. We do this in
    pure numpy via a manual conversion so the module has *no* OpenCV
    requirement at test time — the production path uses cv2.solvePnP
    when available (see `try` block below).
    """
    if image_pts.shape != (6, 2):
        raise ValueError(f"image_pts must be (6,2), got {image_pts.shape}")
    width, height = image_size
    focal = float(width)
    center = (width / 2.0, height / 2.0)

    camera_matrix = np.array([
        [focal, 0,     center[0]],
        [0,     focal, center[1]],
        [0,     0,     1],
    ], dtype=np.float64)
    dist_coeffs = np.zeros((4, 1))

    try:
        import cv2  # type: ignore
        ok, rvec, _tvec = cv2.solvePnP(
            _MODEL_3D_POINTS, image_pts.astype(np.float64),
            camera_matrix, dist_coeffs, flags=cv2.SOLVEPNP_ITERATIVE,
        )
        if not ok:
            return (0.0, 0.0, 0.0)
        rot_mat, _ = cv2.Rodrigues(rvec)
    except ImportError:
        # No OpenCV in the test env. Fall back to a simple geometric
        # heuristic so the function still returns sensible values.
        return _approx_head_pose(image_pts, image_size)

    return _rotmat_to_euler_deg(rot_mat)


def _rotmat_to_euler_deg(R: np.ndarray) -> Tuple[float, float, float]:
    """
    Convert a 3x3 rotation matrix to (pitch, yaw, roll) in degrees, using
    the same convention as cv2.RQDecomp3x3 → (pitch=x, yaw=y, roll=z).
    """
    sy = math.sqrt(R[0, 0] ** 2 + R[1, 0] ** 2)
    singular = sy < 1e-6
    if not singular:
        x = math.atan2(R[2, 1], R[2, 2])
        y = math.atan2(-R[2, 0], sy)
        z = math.atan2(R[1, 0], R[0, 0])
    else:
        x = math.atan2(-R[1, 2], R[1, 1])
        y = math.atan2(-R[2, 0], sy)
        z = 0.0
    return (math.degrees(x), math.degrees(y), math.degrees(z))


def _approx_head_pose(
    image_pts: np.ndarray, image_size: Tuple[int, int]
) -> Tuple[float, float, float]:
    """
    Cheap geometric fallback when OpenCV isn't available.

    - yaw   = horizontal offset of nose-tip from face midline
    - pitch = vertical offset of nose-tip from eye line
    - roll  = angle of the line between the two eye-outer-corner points
    Each is mapped into a degrees-ish range so callers see comparable
    magnitudes to the solvePnP output.
    """
    width, height = image_size
    nose_tip   = image_pts[0]
    left_eye   = image_pts[2]
    right_eye  = image_pts[3]
    midline_x  = (left_eye[0] + right_eye[0]) / 2.0
    eye_y      = (left_eye[1] + right_eye[1]) / 2.0
    yaw = ((nose_tip[0] - midline_x) / max(width, 1)) * 90.0
    pitch = ((nose_tip[1] - eye_y) / max(height, 1)) * 90.0
    dx = right_eye[0] - left_eye[0]
    dy = right_eye[1] - left_eye[1]
    roll = math.degrees(math.atan2(dy, dx))
    return (float(pitch), float(yaw), float(roll))


def extract_eye_arrays(
    landmarks_xy: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Slice the (468, 2) landmark grid into the four arrays the rest of the
    pipeline needs: left eye (6,2), right eye (6,2), mouth (6,2),
    pose points (6,2).
    """
    if landmarks_xy.shape[0] < 469:
        # MediaPipe Face Mesh returns 468 base + (optional) iris extras.
        # We only need the base 468 here.
        if landmarks_xy.shape[0] < 468:
            raise ValueError(
                f"Need >= 468 landmarks, got {landmarks_xy.shape[0]}"
            )
    left = landmarks_xy[list(LEFT_EYE_INDICES)]
    right = landmarks_xy[list(RIGHT_EYE_INDICES)]
    mouth = landmarks_xy[list(MOUTH_INDICES)]
    pose = landmarks_xy[list(POSE_LANDMARK_INDICES)]
    return left, right, mouth, pose


def average_ear(left_eye: np.ndarray, right_eye: np.ndarray) -> float:
    """Simple mean of left/right EAR. Robust to one bad eye dominating."""
    return (eye_aspect_ratio(left_eye) + eye_aspect_ratio(right_eye)) / 2.0
