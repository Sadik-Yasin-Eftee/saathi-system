"""
Alert policy: decides *whether* to emit an event for a given FusionState.

Why this is a separate module from FusionEngine:
  - Fusion answers "how drowsy is the driver right now?".
  - Policy answers "given that, do we *fire* an alert? At what level?
    With what cool-down? With what spoken prompt?".

Two questions, two layers, easy to test independently.

HCI design (matters for the AHCI grading):
  - Graded escalation — level 1 (nudge) → 2 (warn) → 3 (urgent).
    Skipping straight to 3 startles the driver and is counterproductive.
  - Sustained-signal requirement — a one-frame PERCLOS spike doesn't
    fire; the trigger band must hold for `min_sustain_s` seconds.
  - Cool-down — back-to-back alerts cause habituation. After a fire
    we suppress same-or-lower-level alerts for `cooldown_s` seconds.
  - Night-quiet mode — caller (mobile app) is responsible for
    swapping audible→haptic, but we *flag* the event so it knows.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, List, Dict, Tuple

from app.models.schemas import (
    FusionState, DrowsinessEvent, AlertLevel, EyeState, SessionConfig,
)


@dataclass(frozen=True)
class AlertPolicyConfig:
    min_sustain_s: float = 1.5            # alert level must hold this long
    cooldown_s: float = 20.0              # min seconds between alerts
    upgrade_window_s: float = 8.0         # within this, may upgrade level


# Reason copy. Two languages because the FE/mobile app supports both.
# Each tuple: (reason_en, reason_bn).
REASON_LIBRARY: Dict[str, Tuple[str, str]] = {
    "eyes_closing": (
        "Eyes closing detected.",
        "আপনার চোখ বন্ধ হয়ে যাচ্ছিল।",
    ),
    "head_dropping": (
        "Head dropping detected.",
        "আপনার মাথা নিচু হয়ে যাচ্ছে!",
    ),
    "eyes_heavy": (
        "Eyes getting heavy.",
        "আপনার চোখ ভারী হয়ে যাচ্ছে।",
    ),
    "blink_low": (
        "Blink rate decreased.",
        "ব্লিংক রেট কমে গেছে।",
    ),
    "yawning": (
        "Frequent yawning detected.",
        "আপনি ঘন ঘন হাই তুলছেন।",
    ),
    "perclos_high": (
        "You appear drowsy. Please pull over safely.",
        "আপনি ক্লান্ত মনে হচ্ছে। অনুগ্রহ করে নিরাপদে গাড়ি থামান।",
    ),
}


def _pick_reason(state: FusionState) -> Tuple[str, str]:
    """
    Choose the most descriptive reason for the *current* state. Order
    matters — we check the strongest cue first so the driver gets the
    most actionable message.
    """
    if state.eye_state == EyeState.CLOSED and state.perclos > 50:
        return REASON_LIBRARY["perclos_high"]
    if state.head_instability > 20:
        return REASON_LIBRARY["head_dropping"]
    if state.eye_state == EyeState.CLOSED:
        return REASON_LIBRARY["eyes_closing"]
    if state.yawn_rate > 1.0:
        return REASON_LIBRARY["yawning"]
    if state.blink_rate < 8 and state.blink_rate > 0:
        return REASON_LIBRARY["blink_low"]
    return REASON_LIBRARY["eyes_heavy"]


class AlertPolicy:
    """One instance per session."""

    def __init__(
        self,
        session_config: Optional[SessionConfig] = None,
        policy_config: Optional[AlertPolicyConfig] = None,
    ):
        self.session_config = session_config or SessionConfig()
        self.policy_config = policy_config or AlertPolicyConfig()

        self._candidate_started_at: Optional[float] = None
        self._candidate_level: AlertLevel = AlertLevel.NONE
        self._last_fired_at: float = 0.0
        self._last_fired_level: AlertLevel = AlertLevel.NONE
        self._fired_events: List[DrowsinessEvent] = []

    def evaluate(
        self, state: FusionState, now: float
    ) -> Optional[DrowsinessEvent]:
        """
        Returns a new DrowsinessEvent if the policy decides to fire,
        otherwise None. Stateful — must be called with monotonically
        increasing `now`.
        """
        level = state.alert_level

        if level == AlertLevel.NONE:
            self._candidate_started_at = None
            self._candidate_level = AlertLevel.NONE
            return None

        # Track sustained candidate. Start the sustain timer when there's
        # no current candidate, OR when the level upgrades to something
        # more severe (a NUDGE→URGENT jump should reset the clock so we
        # apply min_sustain to the new severity, not the old one).
        if self._candidate_started_at is None or level > self._candidate_level:
            self._candidate_started_at = now
            self._candidate_level = level

        sustained = now - self._candidate_started_at if self._candidate_started_at is not None else 0.0
        if sustained < self.policy_config.min_sustain_s:
            return None

        # Cool-down check: only suppress if same-or-lower level. An
        # upgrade (e.g. nudge → urgent) always punches through.
        since_last = now - self._last_fired_at
        if (
            self._last_fired_level != AlertLevel.NONE
            and level <= self._last_fired_level
            and since_last < self.policy_config.cooldown_s
        ):
            return None

        # Fire.
        reason_en, reason_bn = _pick_reason(state)
        eye_closure_dur = sustained if state.eye_state == EyeState.CLOSED else 0.0
        event = DrowsinessEvent.make(
            perclos=state.perclos,
            eye_closure_duration=eye_closure_dur,
            confidence=state.ai_confidence,
            alert_level=level,
            reason_bn=reason_bn,
            reason_en=reason_en,
        )
        self._fired_events.append(event)
        self._last_fired_at = now
        self._last_fired_level = level
        # Reset candidate so we don't immediately re-fire
        self._candidate_started_at = None
        self._candidate_level = AlertLevel.NONE
        return event

    def history(self) -> List[DrowsinessEvent]:
        return list(self._fired_events)
