"""
In-memory session manager.

Each driving session = one FusionEngine instance + one AlertPolicy
instance + a small accumulator for end-of-trip stats.

Why in-memory and not Redis/DB:
  - Per the FE's privacy posture ("100% on-device processing, no images
    leave your phone" — see Onboarding.tsx step 1), we deliberately
    avoid persisting frames or detections to durable storage.
  - The session manager *can* later be swapped for a Redis-backed one
    without touching the API layer (see SessionManager interface).
  - For multi-instance deployments, sticky-session routing on
    `session_id` is sufficient; nothing in the session state is
    cross-session shareable.
"""

from __future__ import annotations

import threading
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass
from typing import Dict, Optional, List

from app.fusion.engine import FusionEngine, FusionConfig
from app.alerts.policy import AlertPolicy, AlertPolicyConfig
from app.detection.processor import FrameProcessor
from app.models.schemas import (
    SessionConfig, FusionState, FrameFeatures, DrowsinessEvent,
    SessionSummary, TickResult, AlertLevel,
)


@dataclass
class _SessionBundle:
    session_id: str
    config: SessionConfig
    fusion: FusionEngine
    policy: AlertPolicy
    started_at: float
    ended_at: Optional[float] = None
    perclos_sum: float = 0.0
    perclos_samples: int = 0
    peak_fatigue: float = 0.0
    last_state: Optional[FusionState] = None


class SessionManager:
    """
    Thread-safe in-memory store of active sessions.

    The lock protects the dict only — per-session FusionEngine /
    AlertPolicy are NOT thread-safe by themselves, so callers must
    funnel each session's traffic through a single worker (we
    enforce this with `process_for_session` taking a per-session lock).
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._sessions: Dict[str, _SessionBundle] = {}
        self._session_locks: Dict[str, threading.Lock] = defaultdict(threading.Lock)

    # ─────────────────────────── Lifecycle ─────────────────────────────

    def start(self, config: Optional[SessionConfig] = None) -> str:
        cfg = config or SessionConfig()
        sid = f"sess-{uuid.uuid4().hex[:16]}"
        bundle = _SessionBundle(
            session_id=sid,
            config=cfg,
            fusion=FusionEngine(session_config=cfg, fusion_config=FusionConfig()),
            policy=AlertPolicy(session_config=cfg, policy_config=AlertPolicyConfig()),
            started_at=time.time(),
        )
        with self._lock:
            self._sessions[sid] = bundle
        return sid

    def end(self, session_id: str) -> Optional[SessionSummary]:
        with self._lock:
            bundle = self._sessions.get(session_id)
            if bundle is None:
                return None
            bundle.ended_at = time.time()
        return self._summarize(bundle)

    def discard(self, session_id: str) -> None:
        """
        Remove session and all its state from memory. Honors the FE's
        'delete data after trip' setting — caller decides when to invoke.
        """
        with self._lock:
            self._sessions.pop(session_id, None)
            self._session_locks.pop(session_id, None)

    def get_config(self, session_id: str) -> Optional[SessionConfig]:
        with self._lock:
            b = self._sessions.get(session_id)
        return b.config if b else None

    def update_config(
        self, session_id: str, config: SessionConfig
    ) -> Optional[SessionConfig]:
        with self._lock:
            b = self._sessions.get(session_id)
            if b is None:
                return None
            b.config = config
            b.fusion.session_config = config
            b.policy.session_config = config
        return config

    # ─────────────────────── Per-frame processing ──────────────────────

    def process_features(
        self, session_id: str, features: FrameFeatures
    ) -> Optional[TickResult]:
        """
        Hot path. Runs fusion + alert-policy under a per-session lock.
        """
        with self._lock:
            bundle = self._sessions.get(session_id)
            if bundle is None:
                return None
            sess_lock = self._session_locks[session_id]

        with sess_lock:
            state = bundle.fusion.update(features)
            event = bundle.policy.evaluate(state, now=features.timestamp)

            # Accumulate session-summary stats
            bundle.perclos_sum += state.perclos
            bundle.perclos_samples += 1
            bundle.peak_fatigue = max(bundle.peak_fatigue, state.fatigue_score)
            bundle.last_state = state

        return TickResult(state=state, event=event, debug=bundle.fusion.debug_snapshot())

    # ────────────────────────── Summaries ──────────────────────────────

    def summary(self, session_id: str) -> Optional[SessionSummary]:
        with self._lock:
            bundle = self._sessions.get(session_id)
        if bundle is None:
            return None
        return self._summarize(bundle)

    def _summarize(self, bundle: _SessionBundle) -> SessionSummary:
        events = bundle.policy.history()
        end = bundle.ended_at or time.time()
        avg_perclos = (
            bundle.perclos_sum / bundle.perclos_samples
            if bundle.perclos_samples > 0 else 0.0
        )
        by_level: Dict[int, int] = {1: 0, 2: 0, 3: 0}
        for e in events:
            by_level[int(e.alert_level)] = by_level.get(int(e.alert_level), 0) + 1
        return SessionSummary(
            session_id=bundle.session_id,
            started_at=bundle.started_at,
            ended_at=bundle.ended_at,
            duration_seconds=round(end - bundle.started_at, 2),
            total_events=len(events),
            events_by_level=by_level,
            average_perclos=round(avg_perclos, 2),
            peak_fatigue_score=round(bundle.peak_fatigue, 2),
            events=events,
        )


# Module-level singleton. The FastAPI app dependency-injects this so
# tests can replace it with a fresh manager per test.
_default_manager = SessionManager()


def get_session_manager() -> SessionManager:
    return _default_manager
