/**
 * useAppStore unit tests.
 *
 * Runs against the real zustand store. We call `reset()` before each
 * test so state doesn't bleed between cases.
 */

import { useAppStore } from '@/store/useAppStore';
import type { DrowsinessEvent, FusionState, SessionSummary } from '@/types';

const sampleEvent = (overrides: Partial<DrowsinessEvent> = {}): DrowsinessEvent => ({
  id: 'evt-1',
  timestamp: 1000,
  perclos_at_trigger: 45,
  eye_closure_duration: 1.2,
  confidence: 92,
  alert_level: 2,
  reason_bn: 'চোখ বন্ধ হচ্ছে',
  reason_en: 'Eyes closing',
  dismissed: false,
  flagged_false_alarm: false,
  ...overrides,
});

beforeEach(() => {
  useAppStore.getState().reset();
});

describe('config setters', () => {
  it('updates language', () => {
    useAppStore.getState().setLanguage('en');
    expect(useAppStore.getState().language).toBe('en');
  });

  it('updates sensitivity', () => {
    useAppStore.getState().setSensitivity('conservative');
    expect(useAppStore.getState().sensitivity).toBe('conservative');
  });

  it('toggles night quiet', () => {
    useAppStore.getState().setNightQuiet(true);
    expect(useAppStore.getState().nightQuiet).toBe(true);
  });
});

describe('permission status', () => {
  it('starts as unknown', () => {
    expect(useAppStore.getState().cameraPermission).toBe('unknown');
  });

  it('transitions to granted', () => {
    useAppStore.getState().setCameraPermission('granted');
    expect(useAppStore.getState().cameraPermission).toBe('granted');
  });
});

describe('trip lifecycle', () => {
  it('startTrip clears previous events and starts the clock', () => {
    useAppStore.getState().pushEvent(sampleEvent());
    expect(useAppStore.getState().drowsinessEvents).toHaveLength(1);

    useAppStore.getState().startTrip();
    const s = useAppStore.getState();
    expect(s.drowsinessEvents).toEqual([]);
    expect(s.tripStartTime).toBeGreaterThan(0);
    expect(s.tripElapsedSeconds).toBe(0);
    expect(s.lastError).toBeNull();
  });

  it('endTrip stores summary and clears session id', () => {
    useAppStore.getState().setSessionId('sess-abc');
    useAppStore.getState().setIsStreaming(true);

    const summary: SessionSummary = {
      session_id: 'sess-abc',
      started_at: 0, ended_at: 100,
      duration_seconds: 100,
      total_events: 0,
      events_by_level: {},
      average_perclos: 12.5,
      peak_fatigue_score: 30,
      events: [],
    };
    useAppStore.getState().endTrip(summary);
    const s = useAppStore.getState();
    expect(s.sessionId).toBeNull();
    expect(s.isStreaming).toBe(false);
    expect(s.sessionSummary).toEqual(summary);
  });

  it('incrementTripTime adds 1 second per call', () => {
    useAppStore.getState().incrementTripTime();
    useAppStore.getState().incrementTripTime();
    expect(useAppStore.getState().tripElapsedSeconds).toBe(2);
  });
});

describe('applyTickState', () => {
  it('mirrors a FusionState into UI fields', () => {
    const tick: FusionState = {
      perclos: 42,
      blink_rate: 14.5,
      avg_ear: 0.27,
      yawn_rate: 0,
      head_instability: 5,
      fatigue_score: 38,
      eye_state: 'closing',
      ai_confidence: 95,
      alert_level: 1,
    };
    useAppStore.getState().applyTickState(tick);
    const s = useAppStore.getState();
    expect(s.perclosScore).toBe(42);
    expect(s.blinkRate).toBe(14.5);
    expect(s.eyeState).toBe('closing');
    expect(s.currentAlertLevel).toBe(1);
  });
});

describe('alert dismissal', () => {
  it('dismissAlert marks event as dismissed and hides modal', () => {
    const evt = sampleEvent();
    useAppStore.getState().pushEvent(evt);
    useAppStore.getState().setShowAlert(true, evt);
    useAppStore.getState().dismissAlert();

    const s = useAppStore.getState();
    expect(s.showAlert).toBe(false);
    expect(s.currentAlert).toBeNull();
    expect(s.drowsinessEvents[0].dismissed).toBe(true);
    expect(s.drowsinessEvents[0].flagged_false_alarm).toBe(false);
  });

  it('flagFalseAlarm sets both flags', () => {
    const evt = sampleEvent();
    useAppStore.getState().pushEvent(evt);
    useAppStore.getState().setShowAlert(true, evt);
    useAppStore.getState().flagFalseAlarm();

    const s = useAppStore.getState();
    expect(s.showAlert).toBe(false);
    expect(s.drowsinessEvents[0].dismissed).toBe(true);
    expect(s.drowsinessEvents[0].flagged_false_alarm).toBe(true);
  });

  it('dismiss with no current alert is a no-op (no crash)', () => {
    expect(() => useAppStore.getState().dismissAlert()).not.toThrow();
  });
});
