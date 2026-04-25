/**
 * App-wide state.
 *
 * Mirrors the existing FE store (src/store/useAppStore.ts) so the same
 * UI components transfer with minimal change, but adds:
 *   - sessionId    : server session correlator
 *   - permissions  : camera-permission state machine
 *   - isStreaming  : whether the frame loop is active
 *
 * No persistence layer. Per the FE's privacy posture ("delete data
 * after trip" is the default), we keep everything in memory and let
 * the OS reclaim it on app kill.
 */

import { create } from 'zustand';
import type {
  AlertLevel,
  DrowsinessEvent,
  EyeState,
  FusionState,
  HeadPose,
  InterfaceMode,
  Language,
  Sensitivity,
  SessionConfig,
  SessionSummary,
} from '@/types';

export type PermissionStatus =
  | 'unknown' // not yet asked this session
  | 'granted'
  | 'denied'  // can re-prompt
  | 'blocked'; // user must go to Settings

export interface AppState {
  // ─── Persisted-ish (in-memory only for now) config ────────────────
  language: Language;
  interfaceMode: InterfaceMode;
  sensitivity: Sensitivity;
  perclosThreshold: number;
  soundAlerts: boolean;
  nightQuiet: boolean;
  onboardingComplete: boolean;
  cameraPermission: PermissionStatus;

  // ─── Session state ────────────────────────────────────────────────
  sessionId: string | null;
  isStreaming: boolean;
  tripStartTime: number | null;
  tripElapsedSeconds: number;
  lastError: string | null;

  // ─── Detection state (mirrored from server's TickResult.state) ────
  perclosScore: number;
  blinkRate: number;
  eyeAspectRatio: number;
  fatigueScore: number;
  aiConfidence: number;
  eyeState: EyeState;
  headPose: HeadPose;
  currentAlertLevel: AlertLevel;

  // ─── Events / alerts ──────────────────────────────────────────────
  drowsinessEvents: DrowsinessEvent[];
  showAlert: boolean;
  currentAlert: DrowsinessEvent | null;
  sessionSummary: SessionSummary | null;

  // ─── Actions ──────────────────────────────────────────────────────
  setLanguage: (l: Language) => void;
  setInterfaceMode: (m: InterfaceMode) => void;
  setSensitivity: (s: Sensitivity) => void;
  setPerclosThreshold: (n: number) => void;
  setSoundAlerts: (v: boolean) => void;
  setNightQuiet: (v: boolean) => void;
  setOnboardingComplete: () => void;
  setCameraPermission: (p: PermissionStatus) => void;

  setSessionId: (id: string | null) => void;
  setIsStreaming: (v: boolean) => void;
  startTrip: () => void;
  endTrip: (summary: SessionSummary | null) => void;
  incrementTripTime: () => void;
  setError: (msg: string | null) => void;

  applyTickState: (s: FusionState) => void;
  pushEvent: (e: DrowsinessEvent) => void;
  setShowAlert: (show: boolean, event?: DrowsinessEvent | null) => void;
  dismissAlert: () => void;
  flagFalseAlarm: () => void;

  /** Helper for tests / settings: full reset back to defaults. */
  reset: () => void;
}

const initialState = {
  language: 'bn' as Language,
  interfaceMode: 'companion' as InterfaceMode,
  sensitivity: 'balanced' as Sensitivity,
  perclosThreshold: 30,
  soundAlerts: true,
  nightQuiet: false,
  onboardingComplete: false,
  cameraPermission: 'unknown' as PermissionStatus,

  sessionId: null,
  isStreaming: false,
  tripStartTime: null,
  tripElapsedSeconds: 0,
  lastError: null,

  perclosScore: 0,
  blinkRate: 0,
  eyeAspectRatio: 0.30,
  fatigueScore: 0,
  aiConfidence: 0,
  eyeState: 'open' as EyeState,
  headPose: { pitch: 0, yaw: 0, roll: 0 },
  currentAlertLevel: 0 as AlertLevel,

  drowsinessEvents: [],
  showAlert: false,
  currentAlert: null,
  sessionSummary: null,
};

export const useAppStore = create<AppState>((set, get) => ({
  ...initialState,

  setLanguage: (l) => set({ language: l }),
  setInterfaceMode: (m) => set({ interfaceMode: m }),
  setSensitivity: (s) => set({ sensitivity: s }),
  setPerclosThreshold: (n) => set({ perclosThreshold: n }),
  setSoundAlerts: (v) => set({ soundAlerts: v }),
  setNightQuiet: (v) => set({ nightQuiet: v }),
  setOnboardingComplete: () => set({ onboardingComplete: true }),
  setCameraPermission: (p) => set({ cameraPermission: p }),

  setSessionId: (id) => set({ sessionId: id }),
  setIsStreaming: (v) => set({ isStreaming: v }),

  startTrip: () =>
    set({
      tripStartTime: Date.now(),
      tripElapsedSeconds: 0,
      drowsinessEvents: [],
      sessionSummary: null,
      lastError: null,
    }),
  endTrip: (summary) =>
    set({
      tripStartTime: null,
      tripElapsedSeconds: 0,
      isStreaming: false,
      sessionSummary: summary,
      sessionId: null,
    }),
  incrementTripTime: () =>
    set((s) => ({ tripElapsedSeconds: s.tripElapsedSeconds + 1 })),
  setError: (msg) => set({ lastError: msg }),

  applyTickState: (state) =>
    set({
      perclosScore: state.perclos,
      blinkRate: state.blink_rate,
      eyeAspectRatio: state.avg_ear,
      fatigueScore: state.fatigue_score,
      aiConfidence: state.ai_confidence,
      eyeState: state.eye_state,
      currentAlertLevel: state.alert_level,
    }),

  pushEvent: (e) =>
    set((s) => ({ drowsinessEvents: [...s.drowsinessEvents, e] })),

  setShowAlert: (show, event = null) =>
    set({ showAlert: show, currentAlert: show ? event ?? get().currentAlert : null }),

  dismissAlert: () =>
    set((s) => {
      if (!s.currentAlert) return { showAlert: false };
      const updated = { ...s.currentAlert, dismissed: true };
      return {
        showAlert: false,
        currentAlert: null,
        drowsinessEvents: s.drowsinessEvents.map((e) =>
          e.id === updated.id ? updated : e,
        ),
      };
    }),

  flagFalseAlarm: () =>
    set((s) => {
      if (!s.currentAlert) return { showAlert: false };
      const updated = {
        ...s.currentAlert,
        flagged_false_alarm: true,
        dismissed: true,
      };
      return {
        showAlert: false,
        currentAlert: null,
        drowsinessEvents: s.drowsinessEvents.map((e) =>
          e.id === updated.id ? updated : e,
        ),
      };
    }),

  reset: () => set({ ...initialState }),
}));

/** Selector helpers — keep components from re-rendering on every key. */
export const selectDetection = (s: AppState) => ({
  perclosScore: s.perclosScore,
  blinkRate: s.blinkRate,
  eyeAspectRatio: s.eyeAspectRatio,
  fatigueScore: s.fatigueScore,
  aiConfidence: s.aiConfidence,
  eyeState: s.eyeState,
  currentAlertLevel: s.currentAlertLevel,
});

export const selectSessionConfig = (s: AppState): SessionConfig => ({
  sensitivity: s.sensitivity,
  perclos_threshold: s.perclosThreshold,
  night_quiet: s.nightQuiet,
  sound_alerts: s.soundAlerts,
  language: s.language,
});
