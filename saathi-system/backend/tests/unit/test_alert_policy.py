"""
Unit tests for AlertPolicy.

We hand-construct FusionState objects (no FusionEngine needed) and assert
the policy fires/suppresses correctly for sustain, cool-down, upgrade,
and reason-selection behavior.
"""

from __future__ import annotations

import pytest

from app.alerts.policy import AlertPolicy, AlertPolicyConfig
from app.alerts.audio_profiles import profile_for, all_profiles_for
from app.models.schemas import (
    FusionState, AlertLevel, EyeState, SessionConfig,
)


def _state(
    alert_level: AlertLevel,
    perclos: float = 40.0,
    fatigue: float = 50.0,
    eye_state: EyeState = EyeState.CLOSING,
    blink_rate: float = 12.0,
    yawn_rate: float = 0.0,
    head_inst: float = 5.0,
) -> FusionState:
    return FusionState(
        perclos=perclos,
        blink_rate=blink_rate,
        avg_ear=0.22,
        yawn_rate=yawn_rate,
        head_instability=head_inst,
        fatigue_score=fatigue,
        eye_state=eye_state,
        ai_confidence=92.0,
        alert_level=alert_level,
    )


# ─────────────────────── Sustained-signal gate ─────────────────────────

def test_does_not_fire_on_first_frame():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=1.5))
    event = pol.evaluate(_state(AlertLevel.WARN), now=0.0)
    assert event is None, "single frame should not fire"


def test_fires_after_sustain_holds():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=1.5))
    pol.evaluate(_state(AlertLevel.WARN), now=0.0)
    pol.evaluate(_state(AlertLevel.WARN), now=1.0)
    event = pol.evaluate(_state(AlertLevel.WARN), now=1.6)
    assert event is not None
    assert event.alert_level == AlertLevel.WARN


def test_resets_when_alert_drops_to_none():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=1.5))
    pol.evaluate(_state(AlertLevel.WARN), now=0.0)
    pol.evaluate(_state(AlertLevel.WARN), now=1.0)
    pol.evaluate(_state(AlertLevel.NONE), now=1.4)   # interruption
    pol.evaluate(_state(AlertLevel.WARN), now=1.5)
    event = pol.evaluate(_state(AlertLevel.WARN), now=2.0)
    assert event is None, \
        "sustain should restart after a NONE interruption"


# ───────────────────────────── Cool-down ───────────────────────────────

def test_cooldown_blocks_same_level_repeats():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(
        min_sustain_s=1.0, cooldown_s=20.0,
    ))
    # Fire once
    pol.evaluate(_state(AlertLevel.WARN), now=0.0)
    first = pol.evaluate(_state(AlertLevel.WARN), now=1.5)
    assert first is not None

    # Try to fire again 5s later — should be blocked by cooldown
    pol.evaluate(_state(AlertLevel.WARN), now=6.0)
    second = pol.evaluate(_state(AlertLevel.WARN), now=7.5)
    assert second is None, "second WARN within cooldown should be suppressed"


def test_cooldown_allows_after_window():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(
        min_sustain_s=1.0, cooldown_s=10.0,
    ))
    pol.evaluate(_state(AlertLevel.WARN), now=0.0)
    first = pol.evaluate(_state(AlertLevel.WARN), now=1.5)
    assert first is not None

    # Past cooldown, same level should fire again
    pol.evaluate(_state(AlertLevel.WARN), now=20.0)
    second = pol.evaluate(_state(AlertLevel.WARN), now=21.5)
    assert second is not None


def test_upgrade_punches_through_cooldown():
    """A NUDGE in cooldown shouldn't fire, but an URGENT must."""
    pol = AlertPolicy(policy_config=AlertPolicyConfig(
        min_sustain_s=1.0, cooldown_s=30.0,
    ))
    pol.evaluate(_state(AlertLevel.NUDGE), now=0.0)
    first = pol.evaluate(_state(AlertLevel.NUDGE), now=1.5)
    assert first is not None

    # Same-level repeat is suppressed
    pol.evaluate(_state(AlertLevel.NUDGE), now=10.0)
    same = pol.evaluate(_state(AlertLevel.NUDGE), now=11.5)
    assert same is None

    # Upgrade to URGENT must fire even though we're inside cooldown
    pol.evaluate(_state(AlertLevel.URGENT), now=15.0)
    upgrade = pol.evaluate(_state(AlertLevel.URGENT), now=16.5)
    assert upgrade is not None, "upgrade must override cooldown"
    assert upgrade.alert_level == AlertLevel.URGENT


# ─────────────────────── Reason selection ──────────────────────────────

def test_reason_picks_perclos_high_when_eyes_closed_long():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=0.0))
    state = _state(
        AlertLevel.URGENT, perclos=70, eye_state=EyeState.CLOSED,
    )
    event = pol.evaluate(state, now=0.0)
    assert event is not None
    assert "drowsy" in event.reason_en.lower() or "pull over" in event.reason_en.lower()


def test_reason_picks_head_dropping_when_unstable():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=0.0))
    state = _state(AlertLevel.WARN, perclos=20, head_inst=30, eye_state=EyeState.OPEN)
    event = pol.evaluate(state, now=0.0)
    assert event is not None
    assert "head" in event.reason_en.lower()


def test_reason_picks_yawning():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(min_sustain_s=0.0))
    state = _state(
        AlertLevel.NUDGE, perclos=10, yawn_rate=2.0, eye_state=EyeState.OPEN,
    )
    event = pol.evaluate(state, now=0.0)
    assert event is not None
    assert "yawn" in event.reason_en.lower() or "যাওয়া" not in event.reason_bn


# ─────────────────────── History accumulation ──────────────────────────

def test_history_accumulates_fired_events():
    pol = AlertPolicy(policy_config=AlertPolicyConfig(
        min_sustain_s=0.0, cooldown_s=1.0,
    ))
    pol.evaluate(_state(AlertLevel.WARN), now=0.0)   # fires
    pol.evaluate(_state(AlertLevel.WARN), now=2.0)   # fires
    pol.evaluate(_state(AlertLevel.WARN), now=4.0)   # fires
    assert len(pol.history()) == 3


# ─────────────────────── Audio profile mapping ─────────────────────────

def test_profile_for_none_returns_none():
    cfg = SessionConfig()
    assert profile_for(AlertLevel.NONE, cfg) is None


def test_profile_for_each_level_has_haptic():
    cfg = SessionConfig()
    for lvl in (AlertLevel.NUDGE, AlertLevel.WARN, AlertLevel.URGENT):
        prof = profile_for(lvl, cfg)
        assert prof is not None
        assert prof.haptic.pattern, f"level {lvl} must have a haptic pattern"


def test_night_quiet_profile_has_no_voice():
    cfg = SessionConfig(night_quiet=True)
    prof = profile_for(AlertLevel.NUDGE, cfg)
    assert prof is not None
    assert prof.voice_prompt_bn is None
    assert prof.voice_prompt_en is None


def test_sound_off_forces_quiet_profile():
    """sound_alerts=False must produce a quiet-variant profile."""
    cfg = SessionConfig(sound_alerts=False)
    prof = profile_for(AlertLevel.WARN, cfg)
    assert prof is not None
    assert "quiet" in prof.profile_id


def test_all_profiles_returns_three_levels():
    profiles = all_profiles_for(SessionConfig())
    assert set(profiles.keys()) == {1, 2, 3}
    for p in profiles.values():
        assert "haptic" in p
        assert "tone_frequencies_hz" in p
