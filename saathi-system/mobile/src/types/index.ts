/**
 * Type contracts shared with the backend.
 *
 * These mirror backend/app/models/schemas.py exactly. Keep them in sync —
 * if the backend's TickResult shape changes, this file changes too.
 */

export type EyeState = 'open' | 'closing' | 'closed';
export type AlertLevel = 0 | 1 | 2 | 3;
export type Sensitivity = 'conservative' | 'balanced' | 'relaxed';
export type Language = 'bn' | 'en';
export type InterfaceMode = 'companion' | 'dashboard' | 'hud';

export interface HeadPose {
  pitch: number;
  yaw: number;
  roll: number;
}

export interface FrameFeatures {
  timestamp: number; // seconds
  ear: number;
  mar: number;
  head_pose: HeadPose;
  eye_state: EyeState;
  face_detected: boolean;
  landmark_confidence: number;
}

export interface FusionState {
  perclos: number;
  blink_rate: number;
  avg_ear: number;
  yawn_rate: number;
  head_instability: number;
  fatigue_score: number;
  eye_state: EyeState;
  ai_confidence: number;
  alert_level: AlertLevel;
}

export interface DrowsinessEvent {
  id: string;
  timestamp: number;
  perclos_at_trigger: number;
  eye_closure_duration: number;
  confidence: number;
  alert_level: AlertLevel;
  reason_bn: string;
  reason_en: string;
  dismissed: boolean;
  flagged_false_alarm: boolean;
}

export interface HapticPattern {
  pattern: number[][]; // [vibrate_ms, pause_ms][]
  intensity: 'light' | 'medium' | 'heavy';
}

export interface AudioProfile {
  profile_id: string;
  label: string;
  tone_frequencies_hz: number[];
  tone_durations_ms: number[];
  voice_prompt_bn: string | null;
  voice_prompt_en: string | null;
  repeat_count: number;
  inter_repeat_pause_ms: number;
  haptic: HapticPattern;
}

export interface TickResult {
  state: FusionState;
  event: DrowsinessEvent | null;
  audio_profile?: AudioProfile;
  debug?: Record<string, unknown>;
}

export interface SessionConfig {
  sensitivity: Sensitivity;
  perclos_threshold: number;
  night_quiet: boolean;
  sound_alerts: boolean;
  language: Language;
}

export interface SessionSummary {
  session_id: string;
  started_at: number;
  ended_at: number | null;
  duration_seconds: number;
  total_events: number;
  events_by_level: Record<number, number>;
  average_perclos: number;
  peak_fatigue_score: number;
  events: DrowsinessEvent[];
}
