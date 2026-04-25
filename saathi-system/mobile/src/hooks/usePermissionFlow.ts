/**
 * usePermissionFlow — orchestrates the full camera-permission lifecycle.
 *
 * The shape: caller calls `flow.requestNow()`. The hook handles the
 * platform branching ("undetermined" → request, "blocked" → openSettings,
 * "granted" → noop) and writes the resulting status into the store. The
 * UI just renders based on `status` and dispatches button taps to
 * `requestNow` / `openSettings`.
 */

import { useCallback, useEffect, useState } from 'react';
import { useAppStore, type PermissionStatus } from '@/store/useAppStore';
import {
  cameraPermissions as defaultApi,
  type PermissionsApi,
} from '@/permissions/cameraPermissions';

export interface PermissionFlow {
  status: PermissionStatus;
  isChecking: boolean;
  requestNow: () => Promise<PermissionStatus>;
  openSettings: () => Promise<void>;
}

export function usePermissionFlow(api: PermissionsApi = defaultApi): PermissionFlow {
  const status = useAppStore((s) => s.cameraPermission);
  const setStatus = useAppStore((s) => s.setCameraPermission);
  const [isChecking, setChecking] = useState(true);

  // Initial check on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const s = await api.check();
        if (!cancelled) setStatus(s);
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, setStatus]);

  const requestNow = useCallback(async (): Promise<PermissionStatus> => {
    setChecking(true);
    try {
      const next = await api.request();
      setStatus(next);
      return next;
    } finally {
      setChecking(false);
    }
  }, [api, setStatus]);

  const openSettings = useCallback(async () => {
    await api.openSettings();
    // After returning from Settings, the user may have flipped the
    // permission. Re-check on next foreground via the screen's focus
    // listener; we deliberately don't call check() here because the
    // OS hasn't necessarily updated the permission state yet.
  }, [api]);

  return { status, isChecking, requestNow, openSettings };
}
