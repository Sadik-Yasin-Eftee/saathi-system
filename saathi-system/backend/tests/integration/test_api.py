"""
Integration tests for the FastAPI app.

Uses FastAPI's TestClient (httpx-based). No CV dependencies needed for
these tests — we use the /analyze endpoint with synthetic features rather
than the /frame endpoint which needs MediaPipe.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.main import app
from app.core.session_manager import SessionManager, get_session_manager


@pytest.fixture
def client():
    # Inject a fresh SessionManager per test so they don't bleed state
    fresh = SessionManager()
    app.dependency_overrides[get_session_manager] = lambda: fresh
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _features(ts: float, eye: str = "open", ear: float = 0.30) -> dict:
    return {
        "timestamp": ts,
        "ear": ear,
        "mar": 0.10,
        "head_pose": {"pitch": 0.0, "yaw": 0.0, "roll": 0.0},
        "eye_state": eye,
        "face_detected": True,
        "landmark_confidence": 0.95,
    }


# ───────────────────────────── Health ──────────────────────────────────

def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


# ─────────────────────── Session lifecycle ─────────────────────────────

def test_start_session_returns_id_and_default_config(client):
    r = client.post("/sessions")
    assert r.status_code == 201
    body = r.json()
    assert "session_id" in body
    assert body["config"]["sensitivity"] == "balanced"


def test_start_session_with_custom_config(client):
    r = client.post("/sessions", json={
        "sensitivity": "conservative",
        "perclos_threshold": 25.0,
        "night_quiet": True,
        "sound_alerts": True,
        "language": "bn",
    })
    assert r.status_code == 201
    cfg = r.json()["config"]
    assert cfg["sensitivity"] == "conservative"
    assert cfg["perclos_threshold"] == 25.0
    assert cfg["night_quiet"] is True


def test_start_session_rejects_invalid_sensitivity(client):
    r = client.post("/sessions", json={"sensitivity": "extreme"})
    assert r.status_code == 422


def test_get_session(client):
    sid = client.post("/sessions").json()["session_id"]
    r = client.get(f"/sessions/{sid}")
    assert r.status_code == 200
    assert r.json()["session_id"] == sid


def test_get_session_404(client):
    r = client.get("/sessions/does-not-exist")
    assert r.status_code == 404


def test_patch_session_updates_config(client):
    sid = client.post("/sessions").json()["session_id"]
    r = client.patch(f"/sessions/{sid}", json={
        "sensitivity": "relaxed",
        "perclos_threshold": 45.0,
        "night_quiet": False,
        "sound_alerts": False,
        "language": "en",
    })
    assert r.status_code == 200
    assert r.json()["config"]["sensitivity"] == "relaxed"
    assert r.json()["config"]["sound_alerts"] is False


def test_delete_session_returns_summary_and_discards(client):
    sid = client.post("/sessions").json()["session_id"]
    # send a few frames first
    for i in range(5):
        client.post(f"/sessions/{sid}/analyze", json=_features(float(i)))
    r = client.delete(f"/sessions/{sid}")
    assert r.status_code == 200
    body = r.json()
    assert "summary" in body
    assert body["summary"]["session_id"] == sid
    # Subsequent get should 404 because we discarded by default
    assert client.get(f"/sessions/{sid}").status_code == 404


# ───────────────────────── /analyze endpoint ───────────────────────────

def test_analyze_returns_state(client):
    sid = client.post("/sessions").json()["session_id"]
    r = client.post(f"/sessions/{sid}/analyze", json=_features(0.0))
    assert r.status_code == 200
    body = r.json()
    assert "state" in body
    assert "perclos" in body["state"]
    assert "alert_level" in body["state"]


def test_analyze_404_for_unknown_session(client):
    r = client.post(
        "/sessions/missing/analyze", json=_features(0.0),
    )
    assert r.status_code == 404


def test_analyze_validates_input(client):
    sid = client.post("/sessions").json()["session_id"]
    bad = {"timestamp": 0.0, "ear": 5.0}  # missing fields, ear out of range
    r = client.post(f"/sessions/{sid}/analyze", json=bad)
    assert r.status_code == 422


def test_analyze_emits_event_when_sustained_drowsy(client):
    """Drive PERCLOS up over enough frames to trigger an alert."""
    sid = client.post("/sessions", json={
        "sensitivity": "conservative",
        "perclos_threshold": 25.0,
        "night_quiet": False,
        "sound_alerts": True,
        "language": "en",
    }).json()["session_id"]

    saw_event = False
    saw_audio_profile = False
    for i in range(60):
        # Mostly closed
        eye = "closed" if i % 2 == 0 else "open"
        ear = 0.10 if eye == "closed" else 0.30
        body = client.post(
            f"/sessions/{sid}/analyze",
            json=_features(float(i), eye=eye, ear=ear),
        ).json()
        if body.get("event") is not None:
            saw_event = True
            if "audio_profile" in body:
                saw_audio_profile = True
    assert saw_event, "sustained closure should produce at least one event"
    assert saw_audio_profile, "events should carry an audio_profile"


# ─────────────────────────── Summary ───────────────────────────────────

def test_summary_after_frames(client):
    sid = client.post("/sessions").json()["session_id"]
    for i in range(20):
        client.post(f"/sessions/{sid}/analyze", json=_features(float(i)))
    r = client.get(f"/sessions/{sid}/summary")
    assert r.status_code == 200
    body = r.json()
    assert "duration_seconds" in body
    assert "average_perclos" in body
    assert "events" in body


def test_summary_404_for_unknown_session(client):
    r = client.get("/sessions/nope/summary")
    assert r.status_code == 404


# ───────────────────── Audio profiles endpoint ─────────────────────────

def test_alert_profiles_default(client):
    r = client.get("/alerts/profiles")
    assert r.status_code == 200
    profiles = r.json()["profiles"]
    assert set(map(int, profiles.keys())) == {1, 2, 3}
    for prof in profiles.values():
        assert "haptic" in prof
        assert "tone_frequencies_hz" in prof


def test_alert_profiles_for_session_respects_quiet_mode(client):
    sid = client.post("/sessions", json={
        "sensitivity": "balanced",
        "perclos_threshold": 30.0,
        "night_quiet": True,
        "sound_alerts": True,
        "language": "bn",
    }).json()["session_id"]
    r = client.get(f"/alerts/profiles?sid={sid}")
    body = r.json()["profiles"]
    # Quiet mode → profile_id should contain "quiet"
    for prof in body.values():
        assert "quiet" in prof["profile_id"], \
            f"night_quiet session should return quiet profiles, got {prof['profile_id']}"
