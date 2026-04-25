/**
 * useDetectionLoop — the main runtime loop on the Drive screen.
 *
 * Flow per tick (default 5 Hz):
 *   1. Ask the FeatureExtractor for a FrameFeatures (it owns the
 *      camera or the scripted source).
 *   2. POST to backend /analyze.
 *   3. Apply the returned FusionState to the store so the UI re-renders.
 *   4. If an event fired, push it onto the events list, fire the
 *      alert overlay, and play the alert audio profile.
 *
 * The loop is *backpressure-aware*: if a tick's request is still in
 * flight when the next tick interval elapses, we skip that tick rather
 * than queue it. This keeps the UI smooth even on flaky networks.
 *
 * Lifecycle:
 *   - start()  — creates a session via the client, starts the timer.
 *   - stop()   — clears the timer, ends the session, fetches summary.
 *   - on unmount, stop() runs automatically.
 *
 * Testability: every dependency (client, extractor, alert player) is
 * injected. The hook itself is a thin orchestrator that we can drive
 * from a test by passing fake adapters.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  selectSessionConfig,
  useAppStore,
} from '@/store/useAppStore';
import {
  SaathiApiError,
  SaathiClient,
  SaathiNetworkError,
} from '@/services/saathiClient';
import {
  ScriptedFeatureExtractor,
  type CapturedFrame,
  type FeatureExtractor,
} from '@/services/featureExtractor';
import { AlertPlayer } from '@/alerts/AlertPlayer';

export interface DetectionLoopOptions {
  client: SaathiClient;
  extractor?: FeatureExtractor;
  alertPlayer?: AlertPlayer;
  /** Tick interval in ms; default 200 (5 FPS). */
  intervalMs?: number;
  /** Provider that returns the current frame to analyze. */
  captureFrame?: () => Promise<CapturedFrame>;
}

export interface DetectionLoopApi {
  isRunning: boolean;
  lastError: string | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * For the project submission, when no real captureFrame is provided
 * we fall back to a synthetic frame (the scripted extractor doesn't
 * actually need it). This keeps the loop runnable in Expo Go without
 * a custom dev client.
 */
function syntheticFrame(): CapturedFrame {
  return {
    uri: 'synthetic://frame',
    width: 640,
    height: 480,
    capturedAtMs: Date.now(),
  };
}

export function useDetectionLoop(opts: DetectionLoopOptions): DetectionLoopApi {
  const { client, intervalMs = 200 } = opts;
  const extractor = opts.extractor ?? new ScriptedFeatureExtractor();
  const alertPlayer = opts.alertPlayer ?? new AlertPlayer();
  const captureFrame = opts.captureFrame ?? (async () => syntheticFrame());

  const [isRunning, setIsRunning] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const sessionIdRef = useRef<string | null>(null);

  const cfg = useAppStore(selectSessionConfig);
  const language = useAppStore((s) => s.language);
  const setSessionId = useAppStore((s) => s.setSessionId);
  const setIsStreaming = useAppStore((s) => s.setIsStreaming);
  const startTrip = useAppStore((s) => s.startTrip);
  const endTrip = useAppStore((s) => s.endTrip);
  const incrementTripTime = useAppStore((s) => s.incrementTripTime);
  const applyTickState = useAppStore((s) => s.applyTickState);
  const pushEvent = useAppStore((s) => s.pushEvent);
  const setShowAlert = useAppStore((s) => s.setShowAlert);
  const setStoreError = useAppStore((s) => s.setError);

  const tick = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (inFlightRef.current) return; // backpressure: skip this tick

    inFlightRef.current = true;
    try {
      const frame = await captureFrame();
      const features = await extractor.extract(frame);
      if (!features) {
        // No face detected — apply a "no signal" state but don't error.
        applyTickState({
          perclos: 0,
          blink_rate: 0,
          avg_ear: 0,
          yawn_rate: 0,
          head_instability: 0,
          fatigue_score: 0,
          eye_state: 'open',
          ai_confidence: 0,
          alert_level: 0,
        });
        return;
      }
      const result = await client.analyzeFeatures(sid, features);
      applyTickState(result.state);
      if (result.event) {
        pushEvent(result.event);
        setShowAlert(true, result.event);
        if (result.audio_profile) {
          // Don't await — alert audio should never block the loop
          alertPlayer.play(result.audio_profile, language).catch((err) => {
            console.warn('[useDetectionLoop] alert play failed:', err);
          });
        }
      }
    } catch (err) {
      const msg =
        err instanceof SaathiApiError
          ? `API ${err.status}: ${err.message}`
          : err instanceof SaathiNetworkError
            ? `Network error: ${err.message}`
            : err instanceof Error
              ? err.message
              : 'Unknown error';
      setLastError(msg);
      setStoreError(msg);
    } finally {
      inFlightRef.current = false;
    }
  }, [
    captureFrame,
    extractor,
    client,
    alertPlayer,
    language,
    applyTickState,
    pushEvent,
    setShowAlert,
    setStoreError,
  ]);

  const start = useCallback(async () => {
    if (isRunning) return;
    setLastError(null);
    setStoreError(null);
    try {
      const { session_id } = await client.startSession(cfg);
      sessionIdRef.current = session_id;
      setSessionId(session_id);
      startTrip();
      setIsStreaming(true);
      setIsRunning(true);
      // 1Hz wall-clock incrementer so the FE's elapsed-time UI keeps ticking
      // independently of the detection FPS
      const wallClockTimer = setInterval(() => incrementTripTime(), 1000);
      timerRef.current = setInterval(() => {
        void tick();
      }, intervalMs);
      // store the wall-clock timer alongside the tick timer for cleanup
      (timerRef as { _wall?: ReturnType<typeof setInterval> })._wall = wallClockTimer;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start session';
      setLastError(msg);
      setStoreError(msg);
      throw err;
    }
  }, [
    isRunning,
    client,
    cfg,
    setSessionId,
    startTrip,
    setIsStreaming,
    incrementTripTime,
    tick,
    intervalMs,
    setStoreError,
  ]);

  const stop = useCallback(async () => {
    if (!isRunning) return;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      const wall = (timerRef as { _wall?: ReturnType<typeof setInterval> })._wall;
      if (wall) clearInterval(wall);
      timerRef.current = null;
    }
    setIsRunning(false);
    setIsStreaming(false);

    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      try {
        const { summary } = await client.endSession(sid, /* discard */ true);
        endTrip(summary);
      } catch (err) {
        // Even if end fails, we still tear down locally
        console.warn('[useDetectionLoop] endSession failed:', err);
        endTrip(null);
      }
    } else {
      endTrip(null);
    }
    await alertPlayer.stop();
  }, [isRunning, client, endTrip, setIsStreaming, alertPlayer]);

  // Cleanup on unmount
  useEffect(
    () => () => {
      if (timerRef.current) clearInterval(timerRef.current);
      const wall = (timerRef as { _wall?: ReturnType<typeof setInterval> })._wall;
      if (wall) clearInterval(wall);
    },
    [],
  );

  return { isRunning, lastError, start, stop };
}
