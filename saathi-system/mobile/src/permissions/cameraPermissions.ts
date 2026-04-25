/**
 * Camera permission state machine.
 *
 * Per the user's spec: "a permission request module should be shown
 * while starting the app". This file is the abstraction layer; the
 * UI lives in screens/PermissionsScreen.tsx.
 *
 * Why a separate module instead of calling expo-camera directly from
 * the screen:
 *   - Testability. The screen can render against an injected mock that
 *     reports any permission state without touching native APIs.
 *   - Two platforms behave differently — iOS distinguishes "denied"
 *     (re-prompt blocked, must go to Settings) from "undetermined"
 *     (can prompt). Android groups them. We normalize both into our
 *     PermissionStatus enum.
 *   - Future: when we add microphone for voice-trigger or location
 *     for the deferred map feature, they go through the same pattern.
 */

import { Linking, Platform } from 'react-native';
import { Camera } from 'expo-camera';

import type { PermissionStatus } from '@/store/useAppStore';

export interface PermissionsApi {
  check: () => Promise<PermissionStatus>;
  request: () => Promise<PermissionStatus>;
  openSettings: () => Promise<void>;
}

/**
 * Convert expo-camera's status string to our PermissionStatus enum.
 * Exported for unit tests.
 */
export function normalizeExpoStatus(
  status: string,
  canAskAgain: boolean,
): PermissionStatus {
  if (status === 'granted') return 'granted';
  if (status === 'undetermined') return 'unknown';
  // status === 'denied'
  return canAskAgain ? 'denied' : 'blocked';
}

/**
 * Production implementation backed by expo-camera.
 */
export const cameraPermissions: PermissionsApi = {
  async check() {
    const result = await Camera.getCameraPermissionsAsync();
    return normalizeExpoStatus(result.status, result.canAskAgain);
  },

  async request() {
    // If already blocked at the OS level, requestPermissionsAsync will
    // resolve immediately with the previous denial — caller should
    // fall back to openSettings(). We surface that as 'blocked'.
    const result = await Camera.requestCameraPermissionsAsync();
    return normalizeExpoStatus(result.status, result.canAskAgain);
  },

  async openSettings() {
    await Linking.openSettings();
  },
};

/**
 * Test factory — produce a deterministic PermissionsApi that walks
 * through a scripted sequence of states. Use in Jest to drive the UI
 * through every branch without touching native code.
 */
export function makeFakePermissions(
  scriptOrInitial:
    | PermissionStatus
    | { onCheck?: PermissionStatus; onRequest?: PermissionStatus[] },
): PermissionsApi & { settingsOpened: () => number } {
  let opened = 0;
  if (typeof scriptOrInitial === 'string') {
    return {
      check: async () => scriptOrInitial,
      request: async () => scriptOrInitial,
      openSettings: async () => {
        opened += 1;
      },
      settingsOpened: () => opened,
    };
  }
  const checkValue = scriptOrInitial.onCheck ?? 'unknown';
  const requestQueue = [...(scriptOrInitial.onRequest ?? ['granted'])];
  return {
    check: async () => checkValue,
    request: async () => requestQueue.shift() ?? 'granted',
    openSettings: async () => {
      opened += 1;
    },
    settingsOpened: () => opened,
  };
}

/** Just a stable label for analytics / logs. */
export const PERMISSIONS_PLATFORM_TAG = `camera/${Platform.OS}`;
