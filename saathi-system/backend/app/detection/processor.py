"""
Per-frame processor: image bytes / numpy frame → FrameFeatures.

This is the thin orchestration layer that ties LandmarkDetector and the
pure-math `features` module together. The fusion layer never touches
MediaPipe or OpenCV — it only consumes FrameFeatures, which is what
makes the system swappable (e.g. swap MediaPipe for a TFLite model later
without touching fusion or alert policy).
"""

from __future__ import annotations

import time
from typing import Optional, Tuple
import numpy as np

from app.detection import features as feat
from app.detection.landmark_detector import LandmarkDetector
from app.models.schemas import FrameFeatures, HeadPose, EyeState

# Below this EAR ⇒ we treat the eye as closed for the per-frame label.
# The PERCLOS calculation in fusion.py uses the same threshold over a
# rolling window, so they must stay in sync — defined once here.
EAR_CLOSED_THRESHOLD = 0.21
EAR_CLOSING_THRESHOLD = 0.25


def classify_eye_state(ear: float) -> EyeState:
    """Map a raw EAR value to a coarse 3-state label."""
    if ear < EAR_CLOSED_THRESHOLD:
        return EyeState.CLOSED
    if ear < EAR_CLOSING_THRESHOLD:
        return EyeState.CLOSING
    return EyeState.OPEN


class FrameProcessor:
    """
    Stateless wrapper that runs landmark detection + feature math on a
    single frame and returns a FrameFeatures.

    Stateless from the caller's perspective: the only mutable state is
    the underlying MediaPipe FaceMesh graph, which itself maintains
    internal tracking continuity across calls.
    """

    def __init__(self, detector: Optional[LandmarkDetector] = None):
        self._detector = detector or LandmarkDetector()

    def process_frame(
        self, frame_rgb: np.ndarray, timestamp: Optional[float] = None
    ) -> FrameFeatures:
        ts = timestamp if timestamp is not None else time.time()
        h, w = frame_rgb.shape[:2]

        landmarks, confidence = self._detector.process_rgb_frame(frame_rgb)
        if landmarks is None:
            return FrameFeatures(
                timestamp=ts,
                ear=0.0, mar=0.0,
                head_pose=HeadPose(),
                eye_state=EyeState.OPEN,
                face_detected=False,
                landmark_confidence=0.0,
            )

        return self._features_from_landmarks(landmarks, (w, h), ts, confidence)

    def features_from_landmarks(
        self,
        landmarks: np.ndarray,
        image_size: Tuple[int, int],
        timestamp: Optional[float] = None,
        confidence: float = 1.0,
    ) -> FrameFeatures:
        """
        Public hook for the test suite — lets us drive the pipeline with
        synthetic landmarks without touching MediaPipe or any image data.
        """
        ts = timestamp if timestamp is not None else time.time()
        return self._features_from_landmarks(
            landmarks, image_size, ts, confidence
        )

    def _features_from_landmarks(
        self,
        landmarks: np.ndarray,
        image_size: Tuple[int, int],
        timestamp: float,
        confidence: float,
    ) -> FrameFeatures:
        left, right, mouth, pose_pts = feat.extract_eye_arrays(landmarks)
        ear = feat.average_ear(left, right)
        mar = feat.mouth_aspect_ratio(mouth)
        pitch, yaw, roll = feat.estimate_head_pose(pose_pts, image_size)
        return FrameFeatures(
            timestamp=timestamp,
            ear=ear,
            mar=mar,
            head_pose=HeadPose(pitch=pitch, yaw=yaw, roll=roll),
            eye_state=classify_eye_state(ear),
            face_detected=True,
            landmark_confidence=confidence,
        )

    def close(self) -> None:
        self._detector.close()
