"""
Schemas for the drowsiness-detection pipeline.

These dataclasses are the *contracts* between the detection layer (CV pipeline),
the fusion layer (multi-signal scoring), the alert-policy layer, and the API
layer. Keeping them in one place — and free of any framework dependency — is
what lets us unit-test the pipeline without spinning up FastAPI, MediaPipe, or
a camera.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from enum import Enum
from typing import Optional, Dict, Any, List
import time
import uuid


class EyeState(str, Enum):
    OPEN = "open"
    CLOSING = "closing"
    CLOSED = "closed"


class AlertLevel(int, Enum):
    """
    0 = no alert. 1/2/3 mirror the levels the existing FE already renders
    (see DrowsinessEvent.alertLevel in src/store/useAppStore.ts).
    """
    NONE = 0
    NUDGE = 1
    WARN = 2
    URGENT = 3


@dataclass
class HeadPose:
    pitch: float = 0.0  # degrees, +down / -up
    yaw: float = 0.0    # degrees, +right / -left
    roll: float = 0.0   # degrees, +CW / -CCW

    def instability(self) -> float:
        """Rough magnitude (deg) of head deviation from neutral."""
        return abs(self.pitch) + abs(self.yaw) + abs(self.roll)


@dataclass
class FrameFeatures:
    """
    Per-frame features extracted by the CV detector. This is the single
    object the fusion layer consumes — keeping it small and explicit makes
    it trivial to fake in tests.
    """
    timestamp: float                          # seconds, monotonic-ish
    ear: float                                # Eye Aspect Ratio (avg of L+R)
    mar: float                                # Mouth Aspect Ratio (yawn cue)
    head_pose: HeadPose
    eye_state: EyeState
    face_detected: bool                       # False ⇒ landmarks invalid
    landmark_confidence: float                # 0..1, MediaPipe presence score


@dataclass
class FusionState:
    """
    Output of the fusion layer for one tick. Mirrors the fields the FE
    store already exposes, so the API can map this to the on-screen widgets
    without translation.
    """
    perclos: float                            # 0..100, % eye-closed over window
    blink_rate: float                         # blinks/min
    avg_ear: float                            # window-averaged EAR
    yawn_rate: float                          # yawns/min
    head_instability: float                   # mean |pose|, deg
    fatigue_score: float                      # 0..100 composite
    eye_state: EyeState
    ai_confidence: float                      # 0..100
    alert_level: AlertLevel


@dataclass
class DrowsinessEvent:
    """
    Emitted whenever the alert policy fires. Mirrors the FE's
    DrowsinessEvent type so the mobile client can render it as-is.
    """
    id: str
    timestamp: float
    perclos_at_trigger: float
    eye_closure_duration: float               # seconds
    confidence: float                         # 0..100
    alert_level: AlertLevel
    reason_bn: str
    reason_en: str
    dismissed: bool = False
    flagged_false_alarm: bool = False

    @staticmethod
    def make(
        perclos: float,
        eye_closure_duration: float,
        confidence: float,
        alert_level: AlertLevel,
        reason_bn: str,
        reason_en: str,
    ) -> "DrowsinessEvent":
        return DrowsinessEvent(
            id=f"evt-{uuid.uuid4().hex[:12]}",
            timestamp=time.time(),
            perclos_at_trigger=round(perclos, 2),
            eye_closure_duration=round(eye_closure_duration, 2),
            confidence=round(confidence, 2),
            alert_level=alert_level,
            reason_bn=reason_bn,
            reason_en=reason_en,
        )


@dataclass
class TickResult:
    """API-facing payload returned for each analyzed frame."""
    state: FusionState
    event: Optional[DrowsinessEvent] = None
    debug: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        # Enums → primitives so the JSON encoder doesn't need a custom hook
        d["state"]["eye_state"] = self.state.eye_state.value
        d["state"]["alert_level"] = int(self.state.alert_level)
        if self.event is not None:
            d["event"]["alert_level"] = int(self.event.alert_level)
        return d


@dataclass
class SessionConfig:
    """
    Per-session knobs. Mirrors the user-tunable values from the FE
    onboarding & settings screens.
    """
    sensitivity: str = "balanced"             # 'conservative' | 'balanced' | 'relaxed'
    perclos_threshold: float = 30.0           # %, the FE 'perclosThreshold'
    night_quiet: bool = False
    sound_alerts: bool = True
    language: str = "bn"                      # 'bn' | 'en'

    def perclos_target(self) -> float:
        """
        Sensitivity shifts the trigger band. 'conservative' fires earlier,
        'relaxed' later. Matches the FE copy: 'Extra Careful', 'Balanced',
        'Relaxed'.
        """
        base = self.perclos_threshold
        return {
            "conservative": max(15.0, base - 10.0),
            "balanced":     base,
            "relaxed":      min(60.0, base + 10.0),
        }.get(self.sensitivity, base)


@dataclass
class SessionSummary:
    """End-of-trip stats. Used by /sessions/{id}/summary."""
    session_id: str
    started_at: float
    ended_at: Optional[float]
    duration_seconds: float
    total_events: int
    events_by_level: Dict[int, int]
    average_perclos: float
    peak_fatigue_score: float
    events: List[DrowsinessEvent] = field(default_factory=list)
