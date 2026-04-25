"""
Temporal fusion of per-frame features into PERCLOS, blink rate, yawn rate,
head instability, and a single fatigue score.

PERCLOS (Percentage of eye CLOSure over a time window) is the canonical
drowsiness metric. The standard window is 60 seconds; we use 30 s as the
default because the FE updates every second and a 60 s warm-up before
*any* alert can fire is too sluggish for a mobile UX. Both numbers are
parameters, not magic constants.

Design notes on testability:
  - All windows are explicit deque<(timestamp, value)> with a `now`
    parameter passed in from the caller. No `time.time()` lurking inside
    the math. This means tests are deterministic.
  - The fusion engine takes FrameFeatures in, returns FusionState out.
    No I/O, no global state.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Deque, List, Optional, Tuple
import math

from app.models.schemas import (
    FrameFeatures, FusionState, EyeState, AlertLevel, SessionConfig,
)
from app.detection.processor import EAR_CLOSED_THRESHOLD


@dataclass(frozen=True)
class FusionConfig:
    perclos_window_s: float = 30.0
    blink_window_s: float = 60.0
    yawn_window_s: float = 120.0
    head_window_s: float = 10.0

    # An EAR-low transition that lasts longer than this is a *closure*,
    # not a blink. ~400ms is the upper bound on natural blinks; anything
    # longer registers as drowsiness signal instead.
    blink_max_duration_s: float = 0.4

    # MAR above this for at least min_yawn_duration_s registers as a yawn.
    mar_yawn_threshold: float = 0.6
    min_yawn_duration_s: float = 1.5


class FusionEngine:
    """
    Owns rolling windows for one driver session. Call `update(features)`
    once per analyzed frame.
    """

    def __init__(
        self,
        session_config: Optional[SessionConfig] = None,
        fusion_config: Optional[FusionConfig] = None,
    ):
        self.session_config = session_config or SessionConfig()
        self.fusion_config = fusion_config or FusionConfig()

        # (timestamp, is_closed_bool)
        self._eye_window: Deque[Tuple[float, bool]] = deque()
        # (timestamp, ear)
        self._ear_window: Deque[Tuple[float, float]] = deque()
        # (timestamp,) per detected blink
        self._blink_events: Deque[float] = deque()
        # (timestamp,) per detected yawn
        self._yawn_events: Deque[float] = deque()
        # (timestamp, instability_deg)
        self._head_window: Deque[Tuple[float, float]] = deque()

        # Per-frame transition tracking
        self._eye_was_closed: bool = False
        self._eye_closed_since: Optional[float] = None
        self._mouth_open_since: Optional[float] = None
        self._last_blink_emitted_at: Optional[float] = None
        self._last_yawn_emitted_at: Optional[float] = None

        # Session start, for ramp-in: the alert policy can use this to
        # avoid firing on the very first second of data.
        self._session_start: Optional[float] = None

    # ─────────────────────────── Public API ────────────────────────────

    def update(self, features: FrameFeatures) -> FusionState:
        if self._session_start is None:
            self._session_start = features.timestamp

        if not features.face_detected:
            # Face lost — don't pollute the windows with garbage. Return
            # a "no signal" state. The alert policy is responsible for
            # deciding whether sustained face-loss itself is alert-worthy
            # (currently: it isn't, because the camera might just be
            # mounted poorly).
            return self._snapshot_no_face(features.timestamp)

        self._track_eye(features.timestamp, features.eye_state, features.ear)
        self._track_mouth(features.timestamp, features.mar)
        self._track_head(features.timestamp, features.head_pose.instability())
        self._track_ear(features.timestamp, features.ear)
        self._evict_old(features.timestamp)

        perclos = self._compute_perclos(features.timestamp)
        blink_rate = self._rate_per_min(
            self._blink_events, self.fusion_config.blink_window_s, features.timestamp
        )
        yawn_rate = self._rate_per_min(
            self._yawn_events, self.fusion_config.yawn_window_s, features.timestamp
        )
        avg_ear = self._mean_window(self._ear_window) or features.ear
        head_inst = self._mean_window(self._head_window) or 0.0

        fatigue = self._fatigue_score(
            perclos=perclos,
            blink_rate=blink_rate,
            yawn_rate=yawn_rate,
            head_instability=head_inst,
            elapsed_s=features.timestamp - self._session_start,
        )

        alert_level = self._alert_level_for(perclos, fatigue, features.eye_state)

        return FusionState(
            perclos=round(perclos, 2),
            blink_rate=round(blink_rate, 2),
            avg_ear=round(avg_ear, 3),
            yawn_rate=round(yawn_rate, 2),
            head_instability=round(head_inst, 2),
            fatigue_score=round(fatigue, 2),
            eye_state=features.eye_state,
            ai_confidence=round(features.landmark_confidence * 100, 2),
            alert_level=alert_level,
        )

    # ───────────────────────── Window updates ──────────────────────────

    def _track_eye(
        self, ts: float, eye_state: EyeState, ear: float
    ) -> None:
        is_closed = eye_state == EyeState.CLOSED
        self._eye_window.append((ts, is_closed))

        if is_closed and not self._eye_was_closed:
            # Eye just closed
            self._eye_closed_since = ts
        elif not is_closed and self._eye_was_closed:
            # Eye just opened — was that a blink or a closure?
            duration = ts - (self._eye_closed_since or ts)
            if 0 < duration <= self.fusion_config.blink_max_duration_s:
                # Debounce: don't double-count blinks within ~150ms.
                if (self._last_blink_emitted_at is None
                        or ts - self._last_blink_emitted_at > 0.15):
                    self._blink_events.append(ts)
                    self._last_blink_emitted_at = ts
            self._eye_closed_since = None

        self._eye_was_closed = is_closed

    def _track_mouth(self, ts: float, mar: float) -> None:
        if mar >= self.fusion_config.mar_yawn_threshold:
            if self._mouth_open_since is None:
                self._mouth_open_since = ts
            elif (
                ts - self._mouth_open_since >= self.fusion_config.min_yawn_duration_s
                and (self._last_yawn_emitted_at is None
                     or ts - self._last_yawn_emitted_at > 3.0)  # debounce 3s
            ):
                self._yawn_events.append(ts)
                self._last_yawn_emitted_at = ts
        else:
            self._mouth_open_since = None

    def _track_head(self, ts: float, instability: float) -> None:
        self._head_window.append((ts, instability))

    def _track_ear(self, ts: float, ear: float) -> None:
        self._ear_window.append((ts, ear))

    def _evict_old(self, now: float) -> None:
        cfg = self.fusion_config
        self._evict(self._eye_window, now, cfg.perclos_window_s)
        self._evict(self._ear_window, now, cfg.perclos_window_s)
        self._evict(self._head_window, now, cfg.head_window_s)
        self._evict_scalar(self._blink_events, now, cfg.blink_window_s)
        self._evict_scalar(self._yawn_events, now, cfg.yawn_window_s)

    @staticmethod
    def _evict(dq: Deque[Tuple[float, object]], now: float, window: float) -> None:
        while dq and (now - dq[0][0]) > window:
            dq.popleft()

    @staticmethod
    def _evict_scalar(dq: Deque[float], now: float, window: float) -> None:
        while dq and (now - dq[0]) > window:
            dq.popleft()

    # ────────────────────── Derived metrics ───────────────────────────

    def _compute_perclos(self, now: float) -> float:
        """
        PERCLOS = (sum of frames with eye-closed) / (total frames in window)
        expressed as a percentage 0..100.

        The window we *evict* is `perclos_window_s`, so this is implicitly
        a window calculation.
        """
        if not self._eye_window:
            return 0.0
        closed = sum(1 for _, c in self._eye_window if c)
        return (closed / len(self._eye_window)) * 100.0

    @staticmethod
    def _rate_per_min(events: Deque[float], window_s: float, now: float) -> float:
        if window_s <= 0:
            return 0.0
        # Use the *actual* covered span if shorter than the nominal window
        # (so a fresh session doesn't report 0 blinks/min for the first
        # 50 seconds of a 60 s window).
        if events:
            covered = max(now - events[0], 1.0)
            covered = min(covered, window_s)
        else:
            covered = window_s
        return (len(events) / covered) * 60.0

    @staticmethod
    def _mean_window(dq: Deque[Tuple[float, float]]) -> float:
        if not dq:
            return 0.0
        return sum(v for _, v in dq) / len(dq)

    def _fatigue_score(
        self,
        perclos: float,
        blink_rate: float,
        yawn_rate: float,
        head_instability: float,
        elapsed_s: float,
    ) -> float:
        """
        Composite 0..100 score. Weights chosen to match the FE's
        existing weighting (see hooks/useDrowsinessSimulation.ts):
            - PERCLOS: 40%  (primary signal)
            - blink-rate deviation from 17/min baseline: 20%
            - head instability: 20%
            - time-on-task: 20% (capped at 2 hours)
        """
        # Blink deviation: too few OR too many blinks both indicate fatigue.
        # Normal awake adult: ~15-20/min. 0 blinks/min == max deviation.
        baseline_blink = 17.0
        blink_dev = min(abs(blink_rate - baseline_blink) / baseline_blink, 1.0)

        # Head instability: 30 deg sum-of-abs is "very unstable"
        head_norm = min(head_instability / 30.0, 1.0)

        # Time on task: linear ramp 0→1 over 2 hours
        time_w = min(elapsed_s / 7200.0, 1.0)

        # Yawning: each yawn/min adds 5 points to the score
        yawn_bonus = min(yawn_rate * 5.0, 15.0)

        score = (
            (perclos / 100.0) * 40.0
            + blink_dev * 20.0
            + head_norm * 20.0
            + time_w * 20.0
            + yawn_bonus
        )
        return max(0.0, min(100.0, score))

    def _alert_level_for(
        self, perclos: float, fatigue: float, eye_state: EyeState
    ) -> AlertLevel:
        """
        Sensitivity-adjusted alert thresholds. Mirrors the FE's
        alert-band logic (see hooks/useDrowsinessSimulation.ts), but
        keyed off real PERCLOS instead of a sine wave.

        Bands relative to the user's target PERCLOS threshold (T):
          PERCLOS <= T          → no alert  (or NUDGE if very fatigued)
          T  <  PERCLOS <= T+15 → NUDGE
          T+15 < PERCLOS <= T+30 → WARN
          PERCLOS > T+30        → URGENT (or eyes-closed-while-fatigued)

        We deliberately DON'T trigger URGENT off PERCLOS alone unless it's
        really high — the goal is graded escalation. Eye-state shortcuts
        let urgent fire on long sustained closures even at moderate PERCLOS.
        """
        target = self.session_config.perclos_target()

        # Eye-closed + high fatigue is the strongest single-frame URGENT cue
        if eye_state == EyeState.CLOSED and fatigue > 70:
            return AlertLevel.URGENT
        if perclos > target + 30:
            return AlertLevel.URGENT
        if perclos > target + 15 or fatigue > 60:
            return AlertLevel.WARN
        if perclos > target or fatigue > 40:
            return AlertLevel.NUDGE
        return AlertLevel.NONE

    def _snapshot_no_face(self, ts: float) -> FusionState:
        return FusionState(
            perclos=0.0,
            blink_rate=0.0,
            avg_ear=0.0,
            yawn_rate=0.0,
            head_instability=0.0,
            fatigue_score=0.0,
            eye_state=EyeState.OPEN,
            ai_confidence=0.0,
            alert_level=AlertLevel.NONE,
        )

    # ───────────────────── Introspection (for tests) ───────────────────

    def debug_snapshot(self) -> dict:
        return {
            "eye_window_len": len(self._eye_window),
            "blink_events": len(self._blink_events),
            "yawn_events": len(self._yawn_events),
            "ear_window_len": len(self._ear_window),
            "head_window_len": len(self._head_window),
        }
