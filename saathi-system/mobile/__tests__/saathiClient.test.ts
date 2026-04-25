/**
 * SaathiClient tests.
 *
 * We inject a fake fetch and assert on the URL, method, body, and the
 * way the client surfaces errors.
 */

import {
  SaathiClient,
  SaathiApiError,
  SaathiNetworkError,
} from '@/services/saathiClient';
import type { FrameFeatures } from '@/types';

const okJson = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response);

const sampleFrame = (): FrameFeatures => ({
  timestamp: 1.0,
  ear: 0.30,
  mar: 0.10,
  head_pose: { pitch: 0, yaw: 0, roll: 0 },
  eye_state: 'open',
  face_detected: true,
  landmark_confidence: 0.95,
});

describe('SaathiClient', () => {
  it('strips trailing slash from baseUrl', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson({ status: 'ok', version: '1' }));
    const client = new SaathiClient({ baseUrl: 'http://x.test/', fetchImpl: fetchMock });
    await client.health();
    expect(fetchMock).toHaveBeenCalledWith('http://x.test/health', expect.any(Object));
  });

  it('startSession POSTs JSON body', async () => {
    const body = { session_id: 'sess-1', config: {} };
    const fetchMock = jest.fn().mockResolvedValue(okJson(body, 201));
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    const result = await client.startSession({ sensitivity: 'balanced' });

    expect(result.session_id).toBe('sess-1');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ sensitivity: 'balanced' });
  });

  it('analyzeFeatures hits the right URL with the right payload', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      okJson({ state: { perclos: 10 }, event: null }),
    );
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    await client.analyzeFeatures('sess-9', sampleFrame());

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://x.test/sessions/sess-9/analyze');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body).ear).toBe(0.30);
  });

  it('endSession encodes the discard query param', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson({ summary: {} }));
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    await client.endSession('sess-3', false);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://x.test/sessions/sess-3?discard=false',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('throws SaathiApiError on a 4xx response with parsed body', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson({ error: 'not found' }, 404));
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    await expect(client.analyzeFeatures('missing', sampleFrame())).rejects.toMatchObject({
      name: 'SaathiApiError',
      status: 404,
      body: { error: 'not found' },
    });
  });

  it('throws SaathiNetworkError when fetch rejects', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new TypeError('network down'));
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    await expect(client.health()).rejects.toBeInstanceOf(SaathiNetworkError);
  });

  it('returns parsed audio_profile when backend includes one', async () => {
    const profile = {
      profile_id: 'warn_v1',
      label: 'Warn',
      tone_frequencies_hz: [660],
      tone_durations_ms: [200],
      voice_prompt_bn: 'সতর্ক',
      voice_prompt_en: 'Stay alert',
      repeat_count: 1,
      inter_repeat_pause_ms: 0,
      haptic: { pattern: [[100, 0]], intensity: 'medium' },
    };
    const fetchMock = jest.fn().mockResolvedValue(
      okJson({
        state: { perclos: 50, alert_level: 2 },
        event: { id: 'e1', alert_level: 2 },
        audio_profile: profile,
      }),
    );
    const client = new SaathiClient({ baseUrl: 'http://x.test', fetchImpl: fetchMock });
    const tick = await client.analyzeFeatures('sess', sampleFrame());
    expect(tick.audio_profile).toEqual(profile);
  });
});
