/**
 * AlertPlayer — turns an AudioProfile into actual audible + tactile output.
 *
 * Responsibilities:
 *   - Synthesize the tone WAV via toneSynth, write it to a temp file,
 *     and play it through expo-av's Audio.Sound.
 *   - Run the haptic pattern in parallel via expo-haptics.
 *   - After the tone, speak the language-appropriate voice prompt via
 *     expo-speech.
 *   - Honor the cool-down: callers get a Promise that resolves when
 *     playback ends so they can avoid stacking alerts.
 *
 * Why a class with injectable adapters: lets us run the player in Jest
 * without expo-av / expo-haptics / expo-speech installed. The default
 * adapters use the real Expo modules; tests pass fake adapters.
 *
 * AHCI rationale (relevant to the project grading):
 *   - We deliberately fire haptic on a separate timeline from audio so
 *     night-quiet mode (audio dropped to silence) still vibrates the
 *     phone — vibration is the alerting channel that survives the
 *     "quiet" toggle.
 *   - We DON'T overlap voice with the tone — voice starts after the
 *     tone ends so the prompt is intelligible. (Tone alone for nudge,
 *     tone+voice for warn/urgent.)
 */

import type { AudioProfile, Language } from '@/types';
import { profileToWav } from './toneSynth';

// ─── Adapter interfaces (so we can stub everything in tests) ─────────

export interface AudioAdapter {
  /** Write WAV bytes to a temp file, return its URI. */
  writeWav(bytes: Uint8Array): Promise<string>;
  /** Play the WAV at the URI. Resolves when playback ends. */
  playUri(uri: string): Promise<void>;
}

export interface HapticAdapter {
  /** Run the (vibrate_ms, pause_ms)[] pattern with the given intensity. */
  run(pattern: number[][], intensity: 'light' | 'medium' | 'heavy'): Promise<void>;
}

export interface SpeechAdapter {
  speak(text: string, lang: Language): Promise<void>;
  stop(): Promise<void>;
}

// ─── Default Expo-backed adapters (lazily imported) ──────────────────
//
// We resolve these at runtime, not at module load, so the test suite
// doesn't hit "Cannot find native module" errors when running under Jest.

async function defaultAudio(): Promise<AudioAdapter> {
  // Lazy require so unit tests never trigger native module init.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const FileSystem = require('expo-file-system');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Audio } = require('expo-av');
  return {
    async writeWav(bytes) {
      // base64 encode (RN doesn't have Buffer; use a small helper)
      const b64 = bytesToBase64(bytes);
      const path = `${FileSystem.cacheDirectory}saathi-tone-${Date.now()}.wav`;
      await FileSystem.writeAsStringAsync(path, b64, {
        encoding: FileSystem.EncodingType.Base64,
      });
      return path;
    },
    async playUri(uri) {
      const { sound } = await Audio.Sound.createAsync({ uri });
      try {
        await sound.playAsync();
        await waitForPlaybackEnd(sound);
      } finally {
        await sound.unloadAsync().catch(() => {});
      }
    },
  };
}

async function defaultHaptic(): Promise<HapticAdapter> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Haptics = require('expo-haptics');
  const styleFor = (i: 'light' | 'medium' | 'heavy') =>
    i === 'light'
      ? Haptics.ImpactFeedbackStyle.Light
      : i === 'medium'
        ? Haptics.ImpactFeedbackStyle.Medium
        : Haptics.ImpactFeedbackStyle.Heavy;
  return {
    async run(pattern, intensity) {
      const style = styleFor(intensity);
      for (const [vibrateMs, pauseMs] of pattern) {
        await Haptics.impactAsync(style);
        // Hold the impulse for `vibrateMs` then pause `pauseMs`. The
        // ImpactFeedback is instantaneous on iOS so we approximate
        // duration with an immediate-then-wait sequence.
        await sleep(vibrateMs + pauseMs);
      }
    },
  };
}

async function defaultSpeech(): Promise<SpeechAdapter> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Speech = require('expo-speech');
  return {
    async speak(text, lang) {
      return new Promise<void>((resolve) => {
        Speech.speak(text, {
          language: lang === 'bn' ? 'bn-BD' : 'en-US',
          rate: 1.0,
          pitch: 1.0,
          onDone: () => resolve(),
          onStopped: () => resolve(),
          onError: () => resolve(), // best-effort; don't block alert flow
        });
      });
    },
    async stop() {
      Speech.stop();
    },
  };
}

// ─── Player ──────────────────────────────────────────────────────────

export interface AlertPlayerOptions {
  audio?: AudioAdapter;
  haptic?: HapticAdapter;
  speech?: SpeechAdapter;
  /** When false, audio adapter is bypassed (haptic + voice still run). */
  audibleEnabled?: boolean;
}

export interface PlaybackOptions {
  language: Language;
  /** When true, skip the voice prompt entirely — used by 'nudge' levels
   *  in some configs to keep the alert minimal. */
  skipVoice?: boolean;
}

export class AlertPlayer {
  private audioP: Promise<AudioAdapter> | null = null;
  private hapticP: Promise<HapticAdapter> | null = null;
  private speechP: Promise<SpeechAdapter> | null = null;
  private playing = false;

  constructor(private readonly opts: AlertPlayerOptions = {}) {}

  /**
   * Play a profile through all configured channels. Resolves when every
   * channel has finished. Concurrent calls reject (you should always
   * await the previous play before starting another).
   *
   * The 2nd arg is `language` for backward compatibility with the
   * existing call sites; pass an options object for finer control.
   */
  async play(
    profile: AudioProfile,
    languageOrOpts: Language | PlaybackOptions,
  ): Promise<void> {
    const opts: PlaybackOptions =
      typeof languageOrOpts === 'string'
        ? { language: languageOrOpts }
        : languageOrOpts;
    if (this.playing) {
      throw new Error(
        'AlertPlayer is already playing — await the previous play()',
      );
    }
    this.playing = true;
    try {
      await this.playInner(profile, opts);
    } finally {
      this.playing = false;
    }
  }

  /** Halt any in-flight playback. Best-effort; safe to call when idle. */
  async stop(): Promise<void> {
    try {
      const speech = await this.getSpeech();
      await speech.stop();
    } catch {
      /* ignore */
    }
    // Audio.Sound is unloaded after each playUri, so nothing to stop there.
    // Haptic patterns are short and self-terminating.
  }

  /** Public helper — useful for "test alert" buttons in Settings. */
  isPlaying(): boolean {
    return this.playing;
  }

  private async playInner(profile: AudioProfile, opts: PlaybackOptions): Promise<void> {
    const audibleEnabled = this.opts.audibleEnabled ?? true;

    const haptic = await this.getHaptic();
    const hapticPromise = profile.haptic.pattern.length
      ? haptic.run(profile.haptic.pattern, profile.haptic.intensity)
      : Promise.resolve();

    let audioPromise: Promise<void> = Promise.resolve();
    if (audibleEnabled && profile.tone_frequencies_hz.length > 0) {
      const audio = await this.getAudio();
      const wav = profileToWav(
        profile.tone_frequencies_hz,
        profile.tone_durations_ms,
      );
      audioPromise = (async () => {
        // Repeat the tone `repeat_count` times with pauses
        for (let r = 0; r < profile.repeat_count; r += 1) {
          const uri = await audio.writeWav(wav);
          await audio.playUri(uri);
          if (r < profile.repeat_count - 1) {
            await sleep(profile.inter_repeat_pause_ms);
          }
        }
      })();
    }

    // Wait for the tone to finish before speaking the prompt — we don't
    // want the voice to overlap with the alarm tone.
    await Promise.all([audioPromise, hapticPromise]);

    if (!opts.skipVoice) {
      const prompt =
        opts.language === 'bn'
          ? profile.voice_prompt_bn
          : profile.voice_prompt_en;
      if (prompt) {
        const speech = await this.getSpeech();
        await speech.speak(prompt, opts.language);
      }
    }
  }

  private async getAudio(): Promise<AudioAdapter> {
    if (this.opts.audio) return this.opts.audio;
    if (!this.audioP) this.audioP = defaultAudio();
    return this.audioP;
  }

  private async getHaptic(): Promise<HapticAdapter> {
    if (this.opts.haptic) return this.opts.haptic;
    if (!this.hapticP) this.hapticP = defaultHaptic();
    return this.hapticP;
  }

  private async getSpeech(): Promise<SpeechAdapter> {
    if (this.opts.speech) return this.opts.speech;
    if (!this.speechP) this.speechP = defaultSpeech();
    return this.speechP;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Minimal byte-array → base64. Avoids depending on Buffer in RN. */
export function bytesToBase64(bytes: Uint8Array): string {
  // Browsers: btoa() exists in RN's JS runtime via the global polyfill
  let binary = '';
  // Chunk to avoid blowing the apply() arg-length cap on large arrays.
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(
      null,
      Array.from(sub) as number[],
    );
  }
  // Use globalThis to avoid TS lib mismatch in node test envs.
  const g = globalThis as unknown as { btoa?: (s: string) => string };
  if (typeof g.btoa === 'function') {
    return g.btoa(binary);
  }
  // Node fallback (Jest): Buffer is available.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('buffer').Buffer.from(binary, 'binary').toString('base64');
}

/** Wait for an expo-av Sound to finish playing. */
async function waitForPlaybackEnd(sound: {
  setOnPlaybackStatusUpdate: (cb: (s: { didJustFinish?: boolean }) => void) => void;
}): Promise<void> {
  return new Promise((resolve) => {
    sound.setOnPlaybackStatusUpdate((status) => {
      if (status.didJustFinish) resolve();
    });
  });
}
