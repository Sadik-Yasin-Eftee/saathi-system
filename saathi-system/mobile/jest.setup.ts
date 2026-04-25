/**
 * Jest setup. Loaded before each test file via jest-expo's preset.
 *
 * Strategy: mock the heaviest native modules (expo-camera, expo-av,
 * expo-haptics, expo-speech, expo-file-system) at the module level
 * so individual test files don't have to repeat the setup. Tests
 * that need a *specific* mock implementation override these in
 * their own jest.mock() calls.
 */

/* eslint-disable @typescript-eslint/no-empty-function */

jest.mock('expo-camera', () => ({
  Camera: {
    getCameraPermissionsAsync: jest.fn().mockResolvedValue({
      status: 'undetermined',
      canAskAgain: true,
      granted: false,
    }),
    requestCameraPermissionsAsync: jest.fn().mockResolvedValue({
      status: 'granted',
      canAskAgain: true,
      granted: true,
    }),
  },
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
}));

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(),
}));

jest.mock('expo-av', () => ({
  Audio: {
    setAudioModeAsync: jest.fn().mockResolvedValue(undefined),
    Sound: {
      createAsync: jest.fn().mockResolvedValue({
        sound: {
          playAsync: jest.fn().mockResolvedValue(undefined),
          unloadAsync: jest.fn().mockResolvedValue(undefined),
        },
      }),
    },
  },
}));

jest.mock('expo-file-system', () => ({
  cacheDirectory: '/tmp/saathi-cache/',
  EncodingType: { Base64: 'base64' },
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-status-bar', () => ({
  StatusBar: () => null,
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { extra: { saathiBackendUrl: 'http://test.local' } },
  },
}));

// Linking + react-native bits used by the permissions module
jest.mock('react-native/Libraries/Linking/Linking', () => ({
  openSettings: jest.fn().mockResolvedValue(undefined),
}));

// Silence noisy logs during tests
const origWarn = console.warn;
console.warn = (...args: unknown[]) => {
  const msg = String(args[0] ?? '');
  if (msg.includes('[i18n]')) return;
  origWarn(...args);
};
