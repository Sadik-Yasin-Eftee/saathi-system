"""
MediaPipe Face Mesh landmark detector.

Why this is a separate module from features.py:
  - features.py is pure math on numpy arrays. We test it without ML deps.
  - This file owns the only MediaPipe import and the only camera-frame /
    image bytes plumbing in the detection layer.

If MediaPipe isn't installed (e.g. on a CI runner that only runs unit
tests), the class raises a clear error at construction time — it never
silently no-ops, because that would mask real failures in production.
"""

from __future__ import annotations

import logging
from typing import Optional, Tuple
import numpy as np

logger = logging.getLogger(__name__)


class LandmarkDetector:
    """
    Thin wrapper around MediaPipe Face Mesh. One instance per worker /
    session — the underlying graph is *not* thread-safe, so the API layer
    pools these per-session.
    """

    def __init__(
        self,
        max_num_faces: int = 1,
        min_detection_confidence: float = 0.5,
        min_tracking_confidence: float = 0.5,
        refine_landmarks: bool = False,
    ):
        try:
            import mediapipe as mp  # type: ignore
        except ImportError as e:
            raise RuntimeError(
                "mediapipe is required for LandmarkDetector. "
                "Install with `pip install mediapipe`."
            ) from e

        self._mp = mp
        self._face_mesh = mp.solutions.face_mesh.FaceMesh(
            max_num_faces=max_num_faces,
            min_detection_confidence=min_detection_confidence,
            min_tracking_confidence=min_tracking_confidence,
            refine_landmarks=refine_landmarks,
        )

    def process_rgb_frame(
        self, frame_rgb: np.ndarray
    ) -> Tuple[Optional[np.ndarray], float]:
        """
        Args:
            frame_rgb: (H, W, 3) uint8 RGB image.
        Returns:
            (landmarks_xy, confidence) where landmarks_xy is a (468, 2)
            float array of pixel coordinates, or (None, 0.0) if no face.
        """
        if frame_rgb.ndim != 3 or frame_rgb.shape[2] != 3:
            raise ValueError(
                f"Expected (H,W,3) RGB frame, got {frame_rgb.shape}"
            )
        h, w = frame_rgb.shape[:2]
        result = self._face_mesh.process(frame_rgb)
        if not result.multi_face_landmarks:
            return None, 0.0

        face = result.multi_face_landmarks[0]
        pts = np.array(
            [(lm.x * w, lm.y * h) for lm in face.landmark],
            dtype=np.float32,
        )
        # MediaPipe doesn't expose a per-frame confidence; we use the
        # min_tracking_confidence threshold + a "did we get >=468 pts"
        # check as a proxy. Good enough for the alert layer.
        confidence = 1.0 if pts.shape[0] >= 468 else 0.6
        return pts, confidence

    def close(self) -> None:
        try:
            self._face_mesh.close()
        except Exception as e:    # noqa: BLE001
            logger.warning("Error closing FaceMesh: %s", e)


def decode_image_bytes(data: bytes) -> np.ndarray:
    """
    Decode JPEG/PNG bytes → (H, W, 3) RGB uint8 numpy array.

    Kept as a separate function so the API layer doesn't pull OpenCV in
    transitively for non-image endpoints, and so we can stub it in tests.
    """
    try:
        import cv2  # type: ignore
    except ImportError as e:
        raise RuntimeError(
            "opencv-python is required to decode image bytes."
        ) from e
    arr = np.frombuffer(data, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError("Failed to decode image bytes")
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
