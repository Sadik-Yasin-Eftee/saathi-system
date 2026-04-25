"""
FastAPI HTTP + WebSocket surface for the Saathi backend.

Endpoints:
  POST   /sessions                       → start session, returns session_id
  GET    /sessions/{sid}                 → current config + last state
  PATCH  /sessions/{sid}                 → update config (sensitivity, etc.)
  DELETE /sessions/{sid}                 → end session, returns summary, deletes
  POST   /sessions/{sid}/frame           → multipart frame upload (jpeg)
  POST   /sessions/{sid}/analyze         → JSON: pre-computed features (mobile path)
  GET    /sessions/{sid}/summary         → end-of-trip summary
  GET    /alerts/profiles                → audio profile catalog
  WS     /sessions/{sid}/stream          → continuous JSON features ⇒ ticks

Two ingestion modes:
  - /frame    : server-side CV. Mobile sends JPEG, server runs MediaPipe.
                Higher BW, but works on devices without on-device ML.
  - /analyze  : client-side CV. Mobile already extracted FrameFeatures
                (e.g. via Vision Camera + MediaPipe Tasks on-device).
                This path matches the privacy promise from the FE
                onboarding ("100% on-device processing").

The mobile app in this project uses /analyze as the primary path. /frame
exists for the dashboard-mode demo and for thin clients.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Optional, Dict, Any

from fastapi import (
    FastAPI, HTTPException, UploadFile, File, Depends, status,
    WebSocket, WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.core.session_manager import SessionManager, get_session_manager
from app.models.schemas import (
    SessionConfig, FrameFeatures, HeadPose, EyeState, AlertLevel,
)
from app.alerts.audio_profiles import all_profiles_for, profile_for
from app.detection.processor import FrameProcessor

logger = logging.getLogger(__name__)


# ─────────────────────────── Pydantic DTOs ─────────────────────────────

class SessionConfigDTO(BaseModel):
    sensitivity: str = Field("balanced", pattern="^(conservative|balanced|relaxed)$")
    perclos_threshold: float = Field(30.0, ge=10.0, le=70.0)
    night_quiet: bool = False
    sound_alerts: bool = True
    language: str = Field("bn", pattern="^(bn|en)$")

    def to_domain(self) -> SessionConfig:
        return SessionConfig(**self.model_dump())


class HeadPoseDTO(BaseModel):
    pitch: float = 0.0
    yaw: float = 0.0
    roll: float = 0.0


class FrameFeaturesDTO(BaseModel):
    """
    Mobile clients that run their own face-mesh send this directly.
    Saves uploading every frame as JPEG.
    """
    timestamp: float
    ear: float = Field(ge=0.0, le=1.0)
    mar: float = Field(ge=0.0, le=2.0)
    head_pose: HeadPoseDTO
    eye_state: str = Field(pattern="^(open|closing|closed)$")
    face_detected: bool = True
    landmark_confidence: float = Field(0.95, ge=0.0, le=1.0)

    def to_domain(self) -> FrameFeatures:
        return FrameFeatures(
            timestamp=self.timestamp,
            ear=self.ear,
            mar=self.mar,
            head_pose=HeadPose(**self.head_pose.model_dump()),
            eye_state=EyeState(self.eye_state),
            face_detected=self.face_detected,
            landmark_confidence=self.landmark_confidence,
        )


class StartSessionResponse(BaseModel):
    session_id: str
    config: SessionConfigDTO


# ───────────────────────────── App setup ───────────────────────────────

# Lazy-init the FrameProcessor so test environments without MediaPipe
# don't crash on import. /frame endpoint will return 503 if unavailable.
_frame_processor: Optional[FrameProcessor] = None


def _get_frame_processor() -> Optional[FrameProcessor]:
    global _frame_processor
    if _frame_processor is None:
        try:
            _frame_processor = FrameProcessor()
        except Exception as e:    # noqa: BLE001
            logger.warning("FrameProcessor unavailable: %s", e)
            return None
    return _frame_processor


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    fp = _frame_processor
    if fp is not None:
        fp.close()


app = FastAPI(
    title="Saathi Drowsiness Detection API",
    version="1.0.0",
    description="Backend for Saathi (সাথী) — driver drowsiness detection.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=False,
)


# ───────────────────────────── Routes ──────────────────────────────────

@app.get("/health")
def health() -> Dict[str, Any]:
    return {"status": "ok", "version": app.version}


@app.post(
    "/sessions",
    response_model=StartSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def start_session(
    config: Optional[SessionConfigDTO] = None,
    mgr: SessionManager = Depends(get_session_manager),
) -> StartSessionResponse:
    cfg = (config or SessionConfigDTO()).to_domain()
    sid = mgr.start(cfg)
    return StartSessionResponse(
        session_id=sid,
        config=SessionConfigDTO(**cfg.__dict__),
    )


@app.get("/sessions/{sid}")
def get_session(
    sid: str, mgr: SessionManager = Depends(get_session_manager)
) -> Dict[str, Any]:
    cfg = mgr.get_config(sid)
    if cfg is None:
        raise HTTPException(404, "session not found")
    summary = mgr.summary(sid)
    return {
        "session_id": sid,
        "config": cfg.__dict__,
        "summary": summary.__dict__ if summary else None,
    }


@app.patch("/sessions/{sid}")
def patch_session(
    sid: str,
    config: SessionConfigDTO,
    mgr: SessionManager = Depends(get_session_manager),
) -> Dict[str, Any]:
    updated = mgr.update_config(sid, config.to_domain())
    if updated is None:
        raise HTTPException(404, "session not found")
    return {"session_id": sid, "config": updated.__dict__}


@app.delete("/sessions/{sid}")
def end_session(
    sid: str,
    discard: bool = True,
    mgr: SessionManager = Depends(get_session_manager),
) -> Dict[str, Any]:
    summary = mgr.end(sid)
    if summary is None:
        raise HTTPException(404, "session not found")
    out = {"summary": _summary_to_dict(summary)}
    if discard:
        mgr.discard(sid)
        out["discarded"] = True
    return out


@app.post("/sessions/{sid}/analyze")
def analyze_features(
    sid: str,
    features: FrameFeaturesDTO,
    mgr: SessionManager = Depends(get_session_manager),
) -> Dict[str, Any]:
    """
    Primary mobile ingestion path: client extracts features on-device,
    server runs fusion + alert policy.
    """
    result = mgr.process_features(sid, features.to_domain())
    if result is None:
        raise HTTPException(404, "session not found")
    payload = result.to_dict()
    if result.event is not None:
        cfg = mgr.get_config(sid)
        prof = profile_for(result.event.alert_level, cfg) if cfg else None
        if prof:
            payload["audio_profile"] = prof.to_dict()
    return payload


@app.post("/sessions/{sid}/frame")
def upload_frame(
    sid: str,
    file: UploadFile = File(...),
    mgr: SessionManager = Depends(get_session_manager),
) -> Dict[str, Any]:
    """
    Server-side CV path. Decodes JPEG, runs MediaPipe, then fusion.
    Returns 503 if MediaPipe isn't installed in this deployment.
    """
    fp = _get_frame_processor()
    if fp is None:
        raise HTTPException(503, "frame processor unavailable")
    if mgr.get_config(sid) is None:
        raise HTTPException(404, "session not found")
    data = file.file.read()
    if not data:
        raise HTTPException(400, "empty upload")
    try:
        from app.detection.landmark_detector import decode_image_bytes
        rgb = decode_image_bytes(data)
        features = fp.process_frame(rgb)
    except Exception as e:    # noqa: BLE001
        raise HTTPException(400, f"failed to process frame: {e}")
    result = mgr.process_features(sid, features)
    if result is None:
        raise HTTPException(404, "session not found")
    payload = result.to_dict()
    if result.event is not None:
        cfg = mgr.get_config(sid)
        prof = profile_for(result.event.alert_level, cfg) if cfg else None
        if prof:
            payload["audio_profile"] = prof.to_dict()
    return payload


@app.get("/sessions/{sid}/summary")
def session_summary(
    sid: str, mgr: SessionManager = Depends(get_session_manager)
) -> Dict[str, Any]:
    summary = mgr.summary(sid)
    if summary is None:
        raise HTTPException(404, "session not found")
    return _summary_to_dict(summary)


@app.get("/alerts/profiles")
def alert_profiles(
    sid: Optional[str] = None,
    mgr: SessionManager = Depends(get_session_manager),
) -> Dict[str, Any]:
    cfg = mgr.get_config(sid) if sid else None
    if cfg is None:
        cfg = SessionConfig()
    return {"profiles": all_profiles_for(cfg)}


@app.websocket("/sessions/{sid}/stream")
async def session_stream(websocket: WebSocket, sid: str) -> None:
    """
    Continuous mode: mobile streams FrameFeatures JSON, server replies
    with TickResult JSON for each one. Lower per-tick overhead than
    POST /analyze for high-FPS clients.
    """
    await websocket.accept()
    mgr = get_session_manager()
    if mgr.get_config(sid) is None:
        await websocket.close(code=4404, reason="session not found")
        return
    try:
        while True:
            payload = await websocket.receive_json()
            try:
                dto = FrameFeaturesDTO(**payload)
            except Exception as e:    # noqa: BLE001
                await websocket.send_json({"error": f"invalid frame: {e}"})
                continue
            result = mgr.process_features(sid, dto.to_domain())
            if result is None:
                await websocket.send_json({"error": "session ended"})
                break
            out = result.to_dict()
            if result.event is not None:
                cfg = mgr.get_config(sid)
                prof = profile_for(result.event.alert_level, cfg) if cfg else None
                if prof:
                    out["audio_profile"] = prof.to_dict()
            await websocket.send_json(out)
    except WebSocketDisconnect:
        return


# ───────────────────────────── Helpers ─────────────────────────────────

def _summary_to_dict(summary) -> Dict[str, Any]:
    d = summary.__dict__.copy()
    d["events"] = [
        {**e.__dict__, "alert_level": int(e.alert_level)}
        for e in summary.events
    ]
    return d


# Catch-all 422 → JSON for nicer mobile-side error handling
@app.exception_handler(HTTPException)
def _http_exc(_req, exc: HTTPException):    # type: ignore[no-redef]
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.detail, "status": exc.status_code},
    )
