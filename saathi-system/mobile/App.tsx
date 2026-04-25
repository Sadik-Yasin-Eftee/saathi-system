/**
 * App root.
 *
 * Navigation is a simple finite-state machine, not a React Navigation
 * stack — only 3 screens, only one valid forward path:
 *   splash → permissions → drive
 *
 * Why not React Navigation: the FE app already uses a flat router and
 * the user's spec calls out a single permission-gating module at boot.
 * A 3-state local machine is honest about that simplicity. We can
 * upgrade to React Navigation when Analytics/Settings are ported.
 */

import 'react-native-gesture-handler';
import React, { useMemo, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Constants from 'expo-constants';

import { SplashScreen } from '@/screens/SplashScreen';
import { PermissionsScreen } from '@/screens/PermissionsScreen';
import { DriveScreen } from '@/screens/DriveScreen';
import { SaathiClient } from '@/services/saathiClient';

type NavState = 'splash' | 'permissions' | 'drive';

export default function App() {
  const [nav, setNav] = useState<NavState>('splash');

  const client = useMemo(() => {
    const url =
      (Constants.expoConfig?.extra as { saathiBackendUrl?: string } | undefined)
        ?.saathiBackendUrl ?? 'http://localhost:8000';
    return new SaathiClient({ baseUrl: url });
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {nav === 'splash' && (
        <SplashScreen onContinue={() => setNav('permissions')} />
      )}
      {nav === 'permissions' && (
        <PermissionsScreen onGranted={() => setNav('drive')} />
      )}
      {nav === 'drive' && <DriveScreen client={client} />}
    </SafeAreaProvider>
  );
}
