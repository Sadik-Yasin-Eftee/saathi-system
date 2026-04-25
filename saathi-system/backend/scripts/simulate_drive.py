"""
End-to-end smoke test.

Simulates a 3-minute drive: alert for the first 90s, drowsy for the next
60s (eyes mostly closed), then recovers. Prints the full event log and
session summary.

Run with:  python backend/scripts/simulate_drive.py
"""

from __future__ import annotations

import sys
import os
import math
import random

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.core.session_manager import SessionManager
from app.models.schemas import (
    SessionConfig, FrameFeatures, HeadPose, EyeState, AlertLevel,
)


def main() -> int:
    random.seed(42)
    mgr = SessionManager()
    sid = mgr.start(SessionConfig(
        sensitivity="balanced",
        perclos_threshold=30.0,
        night_quiet=False,
        sound_alerts=True,
        language="bn",
    ))

    print(f"Started session {sid}")
    print(f"{'t (s)':>7}  {'eye':<8}  {'EAR':>5}  {'PERCLOS':>8}  {'fatigue':>8}  {'level':<7}  event")
    print("-" * 90)

    fps = 5  # 5 Hz processing rate, realistic for a phone
    duration_s = 180

    for tick in range(duration_s * fps):
        t = tick / fps

        if t < 90:
            # Alert: open eyes, occasional natural blinks
            blink = (tick % (fps * 4)) < 2  # ~250ms blink every 4s
            eye = EyeState.CLOSED if blink else EyeState.OPEN
            ear = 0.10 if blink else 0.30 + random.uniform(-0.02, 0.02)
            pitch = random.uniform(-3, 3)
            yaw = random.uniform(-3, 3)
        elif t < 150:
            # Drowsy: eyes closed ~60% of frames, head dropping
            closed = random.random() < 0.6
            eye = EyeState.CLOSED if closed else EyeState.OPEN
            ear = 0.10 if closed else 0.22
            pitch = random.uniform(5, 18)  # head dropping forward
            yaw = random.uniform(-8, 8)
        else:
            # Recovery: alert again
            blink = (tick % (fps * 4)) < 2
            eye = EyeState.CLOSED if blink else EyeState.OPEN
            ear = 0.10 if blink else 0.30
            pitch = random.uniform(-3, 3)
            yaw = random.uniform(-3, 3)

        features = FrameFeatures(
            timestamp=t, ear=ear, mar=0.1,
            head_pose=HeadPose(pitch=pitch, yaw=yaw, roll=0),
            eye_state=eye,
            face_detected=True,
            landmark_confidence=0.95,
        )
        result = mgr.process_features(sid, features)
        if result is None:
            continue

        # Print every 5 seconds, or whenever an event fires
        is_print_tick = (tick % (fps * 5) == 0)
        if is_print_tick or result.event is not None:
            event_marker = ""
            if result.event is not None:
                event_marker = (
                    f"🚨 L{int(result.event.alert_level)}: "
                    f"{result.event.reason_en}"
                )
            print(
                f"{t:>7.1f}  {result.state.eye_state.value:<8}  "
                f"{features.ear:>5.2f}  {result.state.perclos:>7.1f}%  "
                f"{result.state.fatigue_score:>7.1f}   "
                f"L{int(result.state.alert_level)}      {event_marker}"
            )

    summary = mgr.end(sid)
    print()
    print("=" * 90)
    print(f"Session summary:")
    print(f"  duration:       {summary.duration_seconds:.1f}s")
    print(f"  total events:   {summary.total_events}")
    print(f"  by level:       {summary.events_by_level}")
    print(f"  avg PERCLOS:    {summary.average_perclos:.1f}%")
    print(f"  peak fatigue:   {summary.peak_fatigue_score:.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
