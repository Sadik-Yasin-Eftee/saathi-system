/**
 * Tone synthesizer.
 *
 * The audio profile from the backend prescribes a *sequence* of
 * (frequency, duration) pairs. We synthesize a tiny WAV in JavaScript,
 * write it to a temp URI, and let expo-av play it back.
 *
 * Why synthesize instead of shipping pre-rendered WAVs:
 *   - Profile catalog can change without an app update.
 *   - Same code works on iOS + Android with no platform-specific
 *     audio file format drama.
 *   - Tests can run the synth in pure JS without needing the
 *     expo-av native module.
 *
 * Why a WAV (not WebAudio): React Native managed Expo doesn't ship
 * WebAudio. expo-av's Audio.Sound, however, plays any local file URI.
 * A 16-bit PCM WAV is trivial to assemble from a TypedArray.
 */

const SAMPLE_RATE = 22050; // 22.05 kHz — clear for tones, half the size of 44.1k

interface ToneSegment {
  frequencyHz: number;
  durationMs: number;
}

/**
 * Build the raw int16 sample buffer for a sequence of tones, with a
 * short cosine fade-in/out per segment to avoid clicks at boundaries.
 */
export function synthesizeSequence(segments: ToneSegment[]): Int16Array {
  let totalSamples = 0;
  for (const seg of segments) {
    totalSamples += Math.floor((seg.durationMs / 1000) * SAMPLE_RATE);
  }
  const out = new Int16Array(totalSamples);

  let cursor = 0;
  for (const seg of segments) {
    const n = Math.floor((seg.durationMs / 1000) * SAMPLE_RATE);
    const fadeSamples = Math.min(Math.floor(0.01 * SAMPLE_RATE), Math.floor(n / 2));
    for (let i = 0; i < n; i += 1) {
      // Sine wave at given frequency
      const t = i / SAMPLE_RATE;
      let amp = 0.6 * Math.sin(2 * Math.PI * seg.frequencyHz * t);
      // Cosine fade-in/out so concatenated segments don't click
      if (i < fadeSamples) {
        amp *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeSamples);
      } else if (i > n - fadeSamples) {
        const j = n - i;
        amp *= 0.5 - 0.5 * Math.cos((Math.PI * j) / fadeSamples);
      }
      out[cursor + i] = Math.round(amp * 32767);
    }
    cursor += n;
  }
  return out;
}

/**
 * Wrap an Int16Array of mono samples into a WAV file (Uint8Array
 * containing the bytes of a complete RIFF/WAVE file).
 */
export function int16ToWav(samples: Int16Array): Uint8Array {
  const dataLength = samples.byteLength;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);          // PCM chunk size
  view.setUint16(20, 1, true);           // format = PCM
  view.setUint16(22, 1, true);           // channels = 1
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate (mono * 2 bytes)
  view.setUint16(32, 2, true);           // block align
  view.setUint16(34, 16, true);          // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataLength, true);

  // Copy samples little-endian
  const out = new Uint8Array(buffer);
  out.set(new Uint8Array(samples.buffer), 44);
  return out;
}

/** Convenience: profile (frequencies + durations arrays) → WAV bytes. */
export function profileToWav(
  frequencies: number[],
  durations: number[],
): Uint8Array {
  if (frequencies.length !== durations.length) {
    throw new Error(
      `frequencies (${frequencies.length}) and durations (${durations.length}) must match`,
    );
  }
  const segments = frequencies.map<ToneSegment>((f, i) => ({
    frequencyHz: f,
    durationMs: durations[i],
  }));
  return int16ToWav(synthesizeSequence(segments));
}

/** Sample rate is exported so tests can assert WAV header math. */
export const TONE_SAMPLE_RATE = SAMPLE_RATE;
