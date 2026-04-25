/**
 * Feature extractors.
 *
 * A "feature extractor" turns a camera frame (or some proxy for one)
 * into a FrameFeatures object that the backend's /analyze endpoint
 * can consume. We support multiple strategies:
 *
 *   - LocalFeatureExtractor  — runs landmarks on-device (MediaPipe
 *                              Tasks for JS). Best privacy, lowest
 *                              latency, requires the model assets.
 *   - ServerFeatureExtractor — uploads JPEG to /sessions/{id}/frame
 *                              and lets the server compute features.
 *                              Falls back when the on-device model
 *                              isn't loaded yet.
 *   - ScriptedFeatureExtractor — for tests + the demo simulator.
 *                                Returns pre-recorded FrameFeatures
 *                                from a sequence; no camera involved.
 *
 * The hook (useDetectionLoop) doesn't care which one it gets — it
 * just calls extract(frame) and forwards the result.
 *
 * Note on MediaPipe Tasks: at the time of writing, integrating
 * @mediapipe/tasks-vision in a React Native managed Expo project
 * requires either a custom dev client or running in a WebView. For
 * the project submission, we ship the ScriptedFeatureExtractor as
 * a working in-app demo and document the on-device path as a
 * production migration step.
 */

import type { FrameFeatures, EyeState, HeadPose } from '@/types';

/** Opaque "frame" — currently a path/URI to a captured JPEG. */
export interface CapturedFrame {
  uri: string;
  width: number;
  height: number;
  /** Wall-clock timestamp at capture time, in ms. */
  capturedAtMs: number;
}

export interface FeatureExtractor {
  /** Returns null if no face was found in the frame. */
  extract(frame: CapturedFrame): Promise<FrameFeatures | null>;
  /** Optional warmup — load model files, allocate buffers, etc. */
  warmup?(): Promise<void>;
}

// ─── Server-side extractor ──────────────────────────────────────────
//
// Uploads the captured frame to the backend's /sessions/{id}/frame
// endpoint. The backend runs MediaPipe and returns the FrameFeatures
// embedded in a TickResult — but our extractor contract is "give me
// FrameFeatures", so we have to deconstruct slightly.
//
// We expose this as a separate class (not a strategy of SaathiClient)
// because it needs the session ID and is hot-path, while SaathiClient
// is the slower, generic REST surface.

export class ServerFeatureExtractor implements FeatureExtractor {
  constructor(
    private readonly opts: {
      baseUrl: string;
      sessionId: string;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async extract(frame: CapturedFrame): Promise<FrameFeatures | null> {
    const fetchImpl = this.opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const form = new FormData();
    // RN FormData accepts the {uri, name, type} shape
    form.append('file', {
      uri: frame.uri,
      name: 'frame.jpg',
      type: 'image/jpeg',
    } as unknown as Blob);

    const response = await fetchImpl(
      `${this.opts.baseUrl}/sessions/${this.opts.sessionId}/frame`,
      { method: 'POST', body: form as unknown as BodyInit },
    );
    if (!response.ok) {
      throw new Error(`/frame returned ${response.status}`);
    }
    const data = await response.json();
    // The server returns a TickResult, not FrameFeatures. We have
    // to round-trip the implied features. Since the server already
    // ran fusion, this extractor is best paired with a "skip-fusion"
    // mode in the loop — see useDetectionLoop's `serverSideFusion` flag.
    if (!data.state) return null;
    return {
      timestamp: frame.capturedAtMs / 1000,
      ear: data.state.avg_ear,
      mar: 0, // server already consumed it
      head_pose: { pitch: 0, yaw: 0, roll: 0 },
      eye_state: data.state.eye_state,
      face_detected: data.state.ai_confidence > 0,
      landmark_confidence: data.state.ai_confidence / 100,
    };
  }
}

// ─── Scripted extractor (tests + demo) ───────────────────────────────
//
// Returns a deterministic sequence of FrameFeatures regardless of
// what actual frames come in. Uses the same simulated drive curve as
// backend/scripts/simulate_drive.py so the mobile demo behaves
// predictably for the project submission.

export interface ScriptedConfig {
  /** Total simulated session length in seconds. */
  durationS?: number;
  /** Frame rate for the simulation (matches the loop's interval). */
  fps?: number;
  /** Random seed (default 42 — same as backend smoke test). */
  seed?: number;
}

export class ScriptedFeatureExtractor implements FeatureExtractor {
  private tick = 0;
  private rng: () => number;
  private readonly fps: number;
  private readonly durationS: number;

  constructor(cfg: ScriptedConfig = {}) {
    this.fps = cfg.fps ?? 5;
    this.durationS = cfg.durationS ?? 180;
    this.rng = mulberry32(cfg.seed ?? 42);
  }

  async extract(frame: CapturedFrame): Promise<FrameFeatures | null> {
    const t = this.tick / this.fps;
    this.tick += 1;

    let eye: EyeState;
    let ear: number;
    let pose: HeadPose;

    if (t < this.durationS * 0.5) {
      // Alert phase
      const blinking = this.tick % (this.fps * 4) < 2;
      eye = blinking ? 'closed' : 'open';
      ear = blinking ? 0.10 : 0.30 + (this.rng() - 0.5) * 0.04;
      pose = {
        pitch: (this.rng() - 0.5) * 6,
        yaw: (this.rng() - 0.5) * 6,
        roll: 0,
      };
    } else if (t < this.durationS * 0.83) {
      // Drowsy phase: ~60% closed, head dropping
      const closed = this.rng() < 0.6;
      eye = closed ? 'closed' : 'open';
      ear = closed ? 0.10 : 0.22;
      pose = {
        pitch: 5 + this.rng() * 13,
        yaw: (this.rng() - 0.5) * 16,
        roll: 0,
      };
    } else {
      // Recovery
      const blinking = this.tick % (this.fps * 4) < 2;
      eye = blinking ? 'closed' : 'open';
      ear = blinking ? 0.10 : 0.30;
      pose = { pitch: 0, yaw: 0, roll: 0 };
    }

    return {
      timestamp: t,
      ear,
      mar: 0.1,
      head_pose: pose,
      eye_state: eye,
      face_detected: true,
      landmark_confidence: 0.95,
    };
  }
}

// Tiny seeded PRNG — predictable across platforms, no crypto dep.
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
