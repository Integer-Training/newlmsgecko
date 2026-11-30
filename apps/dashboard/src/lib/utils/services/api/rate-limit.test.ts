import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMIT_MAX_TOTAL_WAIT_MS,
  RATE_LIMIT_MAX_WAIT_MS,
  createTimedSend,
  isAuthFailureStatus,
  retryAfterMs,
  sendWith429Retry
} from './rate-limit';

const res = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers });

describe('sendWith429Retry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('retries a GET on 429 after Retry-After and returns the success', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(res(429, { 'Retry-After': '2' }))
      .mockResolvedValueOnce(res(200));
    const p = sendWith429Retry(send, 'GET', sleep);
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await p).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('gives up after 2 retries and returns the 429', async () => {
    const send = vi.fn().mockImplementation(async () => res(429, { 'Retry-After': '1' }));
    const p = sendWith429Retry(send, 'GET', sleep);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await p).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('never retries a POST', async () => {
    const send = vi.fn().mockResolvedValue(res(429, { 'Retry-After': '1' }));
    expect((await sendWith429Retry(send, 'POST', sleep)).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('caps the wait at 15s and defaults to 3s', () => {
    expect(retryAfterMs(res(429, { 'Retry-After': '120' }), () => 0)).toBe(RATE_LIMIT_MAX_WAIT_MS);
    expect(retryAfterMs(res(429), () => 0)).toBe(3000);
  });
});

// D6-1: a 429 storm with Retry-After 60 must surface as a 429 (no fake 408) and must not log the user out.
describe('429 retry vs request timeout (Retry-After 60)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const TIMEOUT = 30_000; // DEFAULT_CONFIG.timeout

  // Mirrors ApiClient.makeRequest: per-send timeout + sendWith429Retry with the real (setTimeout) sleep.
  function client(fetchImpl: (signal?: AbortSignal) => Promise<Response>) {
    const timed = createTimedSend(fetchImpl, TIMEOUT);
    return { timed, run: (method: string) => sendWith429Retry(timed.send, method) };
  }

  const fetch429 = (signal?: AbortSignal) =>
    signal?.aborted
      ? Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      : Promise.resolve(res(429, { 'Retry-After': '60' }));

  it('GET is retried twice, total wait <= 20s, ends as 429 (not a timeout) and is not an auth failure', async () => {
    const f = vi.fn(fetch429);
    const { timed, run } = client(f);
    const p = run('GET');
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_MAX_TOTAL_WAIT_MS - 1);
    expect(f).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    const r = await p;
    expect(f).toHaveBeenCalledTimes(3);
    expect(r.status).toBe(429);
    expect(timed.timedOut()).toBe(false);
    for (const call of f.mock.calls) expect(call[0]?.aborted).toBe(false);
    expect(isAuthFailureStatus(r.status)).toBe(false); // → fetchAccountData backs off, no logout
  });

  it('POST is never retried', async () => {
    const f = vi.fn(fetch429);
    const r = await client(f).run('POST');
    expect(r.status).toBe(429);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a send that really hangs past the timeout is reported as timed out', async () => {
    const f = vi.fn(
      (signal?: AbortSignal) =>
        new Promise<Response>((_, reject) =>
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })))
        )
    );
    const { timed, run } = client(f);
    const p = run('GET').catch((e) => e);
    await vi.advanceTimersByTimeAsync(TIMEOUT);
    expect((await p).name).toBe('AbortError');
    expect(timed.timedOut()).toBe(true);
  });

  it('caller abort is not reported as our timeout', async () => {
    const outer = new AbortController();
    const timed = createTimedSend(
      (signal) =>
        new Promise<Response>((_, reject) =>
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })))
        ),
      TIMEOUT,
      outer.signal
    );
    const p = timed.send().catch((e) => e);
    outer.abort();
    expect((await p).name).toBe('AbortError');
    expect(timed.timedOut()).toBe(false);
  });

  it('caps the total wait budget even when each wait is 15s', async () => {
    const waits: number[] = [];
    const send = vi.fn().mockResolvedValue(res(429, { 'Retry-After': '60' }));
    await sendWith429Retry(send, 'GET', async (ms) => void waits.push(ms));
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(RATE_LIMIT_MAX_TOTAL_WAIT_MS);
    expect(send).toHaveBeenCalledTimes(3);
  });
});

describe('isAuthFailureStatus (fetchAccountData logout decision)', () => {
  it('only real 4xx client errors log out', () => {
    for (const s of [400, 401, 403, 404, 422]) expect(isAuthFailureStatus(s)).toBe(true);
    for (const s of [408, 429, 0, 500, 502, 503, undefined, null]) expect(isAuthFailureStatus(s)).toBe(false);
  });
});
