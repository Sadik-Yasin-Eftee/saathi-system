/**
 * AlertPlayer integration test (with stubbed adapters).
 *
 * Asserts that play() calls the right adapters in the right order with
 * the right inputs. We don't touch any native module — the AlertPlayer
 * exposes a constructor that accepts injected adapters precisely for
 * this test scenario.
 */

import { AlertPlayer, type AudioAdapter, type HapticAdapter, type SpeechAdapter } from '@/alerts/AlertPlayer';
import type { AudioProfile } from '@/types';

const profile = (overrides: Partial<AudioProfile> = {}): AudioProfile => ({
  profile_id: 'warn_v1',
  label: 'Warm two-tone',
  tone_frequencies_hz: [523, 784],
  tone_durations_ms: [200, 200],
  voice_prompt_bn: 'আপনি ক্লান্ত মনে হচ্ছে।',
  voice_prompt_en: 'You seem tired.',
  repeat_count: 1,
  inter_repeat_pause_ms: 0,
  haptic: { pattern: [[120, 80]], intensity: 'medium' },
  ...overrides,
});

const makeStubs = () => {
  const calls: string[] = [];
  const audio: AudioAdapter = {
    writeWav: jest.fn(async () => {
      calls.push('writeWav');
      return 'file:///tmp/x.wav';
    }),
    playUri: jest.fn(async () => {
      calls.push('playUri');
    }),
  };
  const haptic: HapticAdapter = {
    run: jest.fn(async () => {
      calls.push('haptic');
    }),
  };
  const speech: SpeechAdapter = {
    speak: jest.fn(async () => {
      calls.push('speak');
    }),
    stop: jest.fn(async () => {
      calls.push('stop');
    }),
  };
  return { audio, haptic, speech, calls };
};

describe('AlertPlayer', () => {
  it('plays tone, runs haptic, then speaks the prompt', async () => {
    const { audio, haptic, speech, calls } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });

    await player.play(profile(), 'en');

    expect(audio.writeWav).toHaveBeenCalledTimes(1);
    expect(audio.playUri).toHaveBeenCalledTimes(1);
    expect(haptic.run).toHaveBeenCalledTimes(1);
    expect(speech.speak).toHaveBeenCalledWith('You seem tired.', 'en');

    // Tone + haptic happen before voice
    const speakIdx = calls.indexOf('speak');
    expect(calls.indexOf('playUri')).toBeLessThan(speakIdx);
    expect(calls.indexOf('haptic')).toBeLessThan(speakIdx);
  });

  it('uses Bangla prompt when language=bn', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    await player.play(profile(), 'bn');
    expect(speech.speak).toHaveBeenCalledWith('আপনি ক্লান্ত মনে হচ্ছে।', 'bn');
  });

  it('skips voice when skipVoice option is set', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    await player.play(profile(), { language: 'en', skipVoice: true });
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it('skips audio when audibleEnabled=false but still runs haptic', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech, audibleEnabled: false });
    await player.play(profile(), 'en');
    expect(audio.writeWav).not.toHaveBeenCalled();
    expect(audio.playUri).not.toHaveBeenCalled();
    expect(haptic.run).toHaveBeenCalledTimes(1);
  });

  it('repeats the tone repeat_count times', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    await player.play(profile({ repeat_count: 3, inter_repeat_pause_ms: 0 }), 'en');
    expect(audio.playUri).toHaveBeenCalledTimes(3);
  });

  it('rejects concurrent play() calls', async () => {
    const { audio, haptic, speech } = makeStubs();
    // Make playUri hang so we have an in-flight play
    let resolveFirst!: () => void;
    audio.playUri = jest.fn(() => new Promise<void>((r) => { resolveFirst = r; }));

    const player = new AlertPlayer({ audio, haptic, speech });
    const first = player.play(profile(), 'en');
    await expect(player.play(profile(), 'en')).rejects.toThrow(/already playing/);
    resolveFirst();
    await first;
  });

  it('isPlaying() reports the right state', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    expect(player.isPlaying()).toBe(false);
    const promise = player.play(profile(), 'en');
    expect(player.isPlaying()).toBe(true);
    await promise;
    expect(player.isPlaying()).toBe(false);
  });

  it('stop() forwards to speech adapter', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    await player.stop();
    expect(speech.stop).toHaveBeenCalled();
  });

  it('handles a profile with no tones (haptic-only night-quiet)', async () => {
    const { audio, haptic, speech } = makeStubs();
    const player = new AlertPlayer({ audio, haptic, speech });
    const quietProfile = profile({
      tone_frequencies_hz: [],
      tone_durations_ms: [],
      voice_prompt_bn: null,
      voice_prompt_en: null,
    });
    await player.play(quietProfile, 'en');
    expect(audio.writeWav).not.toHaveBeenCalled();
    expect(haptic.run).toHaveBeenCalled();
    expect(speech.speak).not.toHaveBeenCalled();
  });
});
