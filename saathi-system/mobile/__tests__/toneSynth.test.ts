/**
 * Unit tests for the tone synthesizer + WAV builder.
 *
 * Pure math, no native deps — these can run in vanilla node.
 */

import {
  synthesizeSequence as ss,
  int16ToWav as i2w,
  profileToWav as p2w,
  TONE_SAMPLE_RATE as RATE,
} from '@/alerts/toneSynth';
import { bytesToBase64 } from '@/alerts/AlertPlayer';

describe('synthesizeSequence', () => {
  it('produces the right sample count for a single tone', () => {
    const buf = ss([{ frequencyHz: 440, durationMs: 100 }]);
    const expected = Math.floor((100 / 1000) * RATE);
    expect(buf.length).toBe(expected);
  });

  it('concatenates two tones in order', () => {
    const buf = ss([
      { frequencyHz: 440, durationMs: 50 },
      { frequencyHz: 880, durationMs: 50 },
    ]);
    const each = Math.floor((50 / 1000) * RATE);
    expect(buf.length).toBe(each * 2);
  });

  it('produces samples in the int16 range', () => {
    const buf = ss([{ frequencyHz: 660, durationMs: 200 }]);
    let max = 0;
    let min = 0;
    for (const v of buf) {
      if (v > max) max = v;
      if (v < min) min = v;
    }
    expect(max).toBeLessThanOrEqual(32767);
    expect(min).toBeGreaterThanOrEqual(-32768);
    // Should actually produce non-zero samples (not silence)
    expect(max).toBeGreaterThan(1000);
  });

  it('fades-in to avoid a click at the start', () => {
    const buf = ss([{ frequencyHz: 660, durationMs: 200 }]);
    // First sample must be near zero because of cosine fade-in
    expect(Math.abs(buf[0])).toBeLessThan(500);
  });
});

describe('int16ToWav', () => {
  it('writes a valid RIFF/WAVE header', () => {
    const samples = ss([{ frequencyHz: 660, durationMs: 100 }]);
    const wav = i2w(samples);

    // RIFF magic
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(String.fromCharCode(wav[12], wav[13], wav[14], wav[15])).toBe('fmt ');
    expect(String.fromCharCode(wav[36], wav[37], wav[38], wav[39])).toBe('data');

    // Sample rate (offset 24, little-endian uint32)
    const sr =
      wav[24] | (wav[25] << 8) | (wav[26] << 16) | (wav[27] << 24);
    expect(sr).toBe(RATE);

    // Total file size = 44-byte header + data
    expect(wav.length).toBe(44 + samples.byteLength);
  });
});

describe('profileToWav', () => {
  it('throws if frequency / duration arrays mismatch', () => {
    expect(() => p2w([440, 880], [100])).toThrow();
  });

  it('round-trips through synth + WAV', () => {
    const wav = p2w([660, 880, 660], [100, 100, 100]);
    expect(wav[0]).toBe('R'.charCodeAt(0));
    expect(wav.length).toBeGreaterThan(44);
  });
});

describe('bytesToBase64', () => {
  it('encodes empty buffer to empty string', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('');
  });

  it('encodes ASCII bytes correctly', () => {
    // 'M' = 0x4D, 'a' = 0x61, 'n' = 0x6E ⇒ "Man" → "TWFu"
    const result = bytesToBase64(new Uint8Array([0x4d, 0x61, 0x6e]));
    expect(result).toBe('TWFu');
  });

  it('round-trips through base64 decode', () => {
    const input = new Uint8Array([1, 2, 3, 250, 100, 0, 255]);
    const b64 = bytesToBase64(input);
    const decoded = Buffer.from(b64, 'base64');
    expect(Array.from(decoded)).toEqual(Array.from(input));
  });
});
