/**
 * Bilingual string table.
 *
 * The frontend already commits to Bangla-first with English secondary
 * (see Onboarding.tsx, the FE store's `language: 'bn'` default). We
 * mirror that posture here. Strings are indexed by a stable key so
 * tests can assert on the key rather than the rendered text.
 */

import type { Language } from '@/types';

const STRINGS = {
  // ─── Splash / boot ───────────────────────────────────────────────
  app_name: { bn: 'সাথী', en: 'Saathi' },
  app_tagline: {
    bn: 'আপনার ড্রাইভিং সঙ্গী',
    en: 'Your driving companion',
  },

  // ─── Permissions screen ──────────────────────────────────────────
  perm_title: { bn: 'অনুমতি প্রয়োজন', en: 'Permissions needed' },
  perm_camera_label: { bn: 'ক্যামেরা', en: 'Camera' },
  perm_camera_why: {
    bn: 'আপনার চোখ ও মুখ দেখে ক্লান্তি শনাক্ত করতে সামনের ক্যামেরা প্রয়োজন।',
    en: 'Needed to watch your eyes and face for signs of drowsiness.',
  },
  perm_privacy_note: {
    bn: '১০০% আপনার ফোনে প্রক্রিয়াকরণ। কোনো ছবি বা ভিডিও আপলোড হয় না।',
    en: '100% on-device processing. No images or video are uploaded.',
  },
  perm_grant_button: { bn: 'অনুমতি দিন', en: 'Grant permission' },
  perm_open_settings: { bn: 'সেটিংস খুলুন', en: 'Open Settings' },
  perm_denied_title: { bn: 'অনুমতি প্রত্যাখ্যাত', en: 'Permission denied' },
  perm_denied_body: {
    bn: 'সাথী কাজ করতে ক্যামেরা প্রয়োজন। সেটিংস থেকে অনুমতি দিন।',
    en: 'Saathi needs the camera to work. Please grant permission in Settings.',
  },

  // ─── Drive screen ────────────────────────────────────────────────
  drive_status_alert: { bn: 'আপনি সতর্ক', en: 'You are alert' },
  drive_status_drowsy: { bn: 'আপনি ক্লান্ত', en: 'You seem tired' },
  drive_status_no_face: {
    bn: 'মুখ দেখা যাচ্ছে না',
    en: 'Face not visible',
  },
  drive_perclos_label: { bn: 'PERCLOS', en: 'PERCLOS' },
  drive_blink_rate_label: { bn: 'ব্লিংক রেট', en: 'Blink rate' },
  drive_fatigue_label: { bn: 'ক্লান্তি স্কোর', en: 'Fatigue score' },
  drive_per_min: { bn: '/মিনিট', en: '/min' },

  // ─── Alert overlay ───────────────────────────────────────────────
  alert_dismiss: { bn: 'বুঝেছি', en: 'Got it' },
  alert_false_alarm: {
    bn: 'এটা ভুল ছিল',
    en: 'That was wrong',
  },
  alert_pull_over_action: {
    bn: 'নিরাপদে গাড়ি থামান',
    en: 'Pull over safely',
  },

  // ─── Generic ─────────────────────────────────────────────────────
  next: { bn: 'পরবর্তী', en: 'Next' },
  start: { bn: 'শুরু করুন', en: 'Start' },
  retry: { bn: 'আবার চেষ্টা করুন', en: 'Retry' },
  cancel: { bn: 'বাতিল', en: 'Cancel' },
  loading: { bn: 'অপেক্ষা করুন...', en: 'Loading...' },
} as const;

export type StringKey = keyof typeof STRINGS;

export function t(key: StringKey, lang: Language): string {
  const entry = STRINGS[key];
  if (!entry) {
    // In dev, surface unknown keys instead of silently rendering empty.
    if (__DEV__) {
      console.warn(`[i18n] missing key: ${key}`);
    }
    return key;
  }
  return entry[lang] ?? entry.en;
}

/** Pure helper exposed for tests — returns both languages at once. */
export function tBoth(key: StringKey): { bn: string; en: string } {
  return STRINGS[key];
}
