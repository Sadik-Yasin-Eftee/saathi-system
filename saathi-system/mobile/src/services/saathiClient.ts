/**
 * Backend HTTP client.
 *
 * Thin wrapper around fetch(). Designed so the entire mobile app can
 * be unit-tested without a real backend: pass `{ fetch: mockFetch }`
 * to the constructor and assert on the request payloads.
 *
 * Errors:
 *   - Network failures → throws SaathiNetworkError. Caller (the
 *     useDetectionLoop hook) decides whether to retry.
 *   - HTTP 4xx/5xx → throws SaathiApiError with parsed body when JSON.
 *   - Schema validation: we trust the server but defensively narrow.
 */

import type {
  AudioProfile,
  FrameFeatures,
  SessionConfig,
  SessionSummary,
  TickResult,
} from '@/types';

export class SaathiNetworkError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'SaathiNetworkError';
  }
}

export class SaathiApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'SaathiApiError';
  }
}

export interface SaathiClientOptions {
  baseUrl: string;
  /** Defaults to global fetch; injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Per-request timeout in ms; default 5000. */
  timeoutMs?: number;
}

export class SaathiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: SaathiClientOptions) {
    // Strip trailing slash so URL building is unambiguous
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? 5000;
  }

  // ─── Session lifecycle ──────────────────────────────────────────

  async startSession(config?: Partial<SessionConfig>): Promise<{
    session_id: string;
    config: SessionConfig;
  }> {
    return this.req('POST', '/sessions', config ?? {});
  }

  async updateSessionConfig(
    sessionId: string,
    config: SessionConfig,
  ): Promise<{ session_id: string; config: SessionConfig }> {
    return this.req('PATCH', `/sessions/${sessionId}`, config);
  }

  async endSession(
    sessionId: string,
    discard = true,
  ): Promise<{ summary: SessionSummary; discarded?: boolean }> {
    return this.req('DELETE', `/sessions/${sessionId}?discard=${discard}`);
  }

  async getSummary(sessionId: string): Promise<SessionSummary> {
    return this.req('GET', `/sessions/${sessionId}/summary`);
  }

  // ─── Hot-path tick ──────────────────────────────────────────────

  async analyzeFeatures(
    sessionId: string,
    features: FrameFeatures,
  ): Promise<TickResult> {
    return this.req('POST', `/sessions/${sessionId}/analyze`, features);
  }

  // ─── Catalog ────────────────────────────────────────────────────

  async getAlertProfiles(
    sessionId?: string,
  ): Promise<Record<number, AudioProfile>> {
    const path = sessionId
      ? `/alerts/profiles?sid=${encodeURIComponent(sessionId)}`
      : '/alerts/profiles';
    const body = await this.req<{ profiles: Record<number, AudioProfile> }>(
      'GET',
      path,
    );
    return body.profiles;
  }

  async health(): Promise<{ status: string; version: string }> {
    return this.req('GET', '/health');
  }

  // ─── Internals ──────────────────────────────────────────────────

  private async req<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timeoutHandle = setTimeout(
      () => controller.abort(),
      this.timeoutMs,
    );

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers:
          body !== undefined
            ? { 'Content-Type': 'application/json' }
            : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      throw new SaathiNetworkError(
        `Request to ${method} ${path} failed`,
        err,
      );
    } finally {
      clearTimeout(timeoutHandle);
    }

    if (!response.ok) {
      let parsed: unknown = undefined;
      try {
        parsed = await response.json();
      } catch {
        /* ignore — non-JSON error body */
      }
      throw new SaathiApiError(
        response.status,
        `${method} ${path} returned ${response.status}`,
        parsed,
      );
    }

    if (response.status === 204) {
      return undefined as unknown as T;
    }
    return (await response.json()) as T;
  }
}
