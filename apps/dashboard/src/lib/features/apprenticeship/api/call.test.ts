import { describe, expect, it } from 'vitest';
import { call, failureText, responseFailureText } from './call';
import { RATE_LIMIT_MESSAGE } from '$lib/utils/services/api/rate-limit';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('apprenticeship call()', () => {
  it('unwraps success', async () => {
    expect(await call(async () => json({ success: true, data: { a: 1 } }))).toEqual({ ok: true, data: { a: 1 } });
  });
  it('shows the API reason', async () => {
    const r = await call(async () => json({ success: false, error: 'Not allowed here' }, 403), 'fallback');
    expect(r).toEqual({ ok: false, error: 'Not allowed here' });
  });
  it('shows zod issues with a readable message', async () => {
    const r = await call(
      async () =>
        json(
          { success: false, error: { issues: [{ message: 'Feedback is too long (max 20,000)', path: ['feedback'] }] } },
          400
        ),
      'fallback'
    );
    expect(r).toEqual({ ok: false, error: 'Feedback is too long (max 20,000)' });
  });
  it('unwraps a JSON string thrown as an error message', async () => {
    const r = await call(async () => {
      throw new Error('{"success":false,"error":"Pair locked"}');
    });
    expect(r).toEqual({ ok: false, error: 'Pair locked' });
  });
  it('keeps Gecko 429 handling', async () => {
    expect(await call(async () => json({}, 429))).toEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
    const r = await call(async () => {
      throw Object.assign(new Error('x'), { status: 429 });
    });
    expect(r).toEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
  });
  it('falls back only when there is no reason', async () => {
    expect(failureText({}, 'fallback')).toBe('fallback');
    expect(await call(async () => json({ success: false }), 'fallback')).toEqual({ ok: false, error: 'fallback' });
  });
  it('responseFailureText reads a failed raw response', async () => {
    expect(await responseFailureText(json({ success: false, error: 'No access' }, 403), 'x')).toBe('No access');
    expect(await responseFailureText(new Response('<html>413</html>', { status: 413 }), 'Could not export')).toBe(
      'Could not export'
    );
    expect(await responseFailureText(json({}, 429), 'x')).toBe(RATE_LIMIT_MESSAGE);
  });
});
