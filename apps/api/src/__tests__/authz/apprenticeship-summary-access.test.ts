import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Actor } from '@cio/db/actor';
import type { AuthSession } from '@api/types/auth';

// Gecko Apprenticeships — GET /apprenticeship/summary/to-mark-count (the To mark badge): staff only (ADMIN / TUTOR),
// the response envelope {success, data: {count}}, and that it does not collide with /summary. The real summary router
// is mounted; the services are mocked (their scoping + cache are covered by apprenticeship-summary.test.ts).

vi.mock('@api/services/apprenticeship/summary', () => ({
  getSummary: vi.fn(async () => ({ toMark: 7 })),
  getToMarkCount: vi.fn(async () => ({ count: 7 }))
}));
vi.mock('@api/services/apprenticeship/report', () => ({ getPortfolioReport: vi.fn() }));

import { getSummary, getToMarkCount } from '@api/services/apprenticeship/summary';
import { summaryRouter } from '@api/routes/apprenticeship/summary';

const ORG = 'org-1';
const ACTORS: Record<string, Actor> = {
  anon: { authenticated: false, reason: 'anonymous' },
  learner: { authenticated: true, userId: 'u-learner', role: 'LEARNER', status: 'ACTIVE', orgId: ORG },
  manager: { authenticated: true, userId: 'u-manager', role: 'MANAGER', status: 'ACTIVE', orgId: ORG },
  tutor: { authenticated: true, userId: 'u-tutor', role: 'TUTOR', status: 'ACTIVE', orgId: ORG },
  admin: { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG }
} as Record<string, Actor>;

const app = new Hono<AuthSession>()
  .use('*', async (c, next) => {
    c.set('actor', ACTORS[c.req.header('x-test-actor') ?? 'anon'] ?? ACTORS.anon);
    await next();
  })
  .route('/apprenticeship', summaryRouter as unknown as Hono);

const get = (path: string, as: string) => app.request(path, { headers: { 'x-test-actor': as } });

beforeEach(() => vi.clearAllMocks());

describe('GET /apprenticeship/summary/to-mark-count', () => {
  it('admin and tutor get {success, data: {count}} for their own actor', async () => {
    for (const as of ['admin', 'tutor']) {
      const res = await get('/apprenticeship/summary/to-mark-count', as);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, data: { count: 7 } });
    }
    expect(vi.mocked(getToMarkCount).mock.calls.map((c) => (c[0] as { userId: string }).userId)).toEqual([
      'u-admin',
      'u-tutor'
    ]);
    expect(getSummary).not.toHaveBeenCalled();
  });

  it('learner / manager 403, anonymous 401 (the service is never reached)', async () => {
    expect((await get('/apprenticeship/summary/to-mark-count', 'learner')).status).toBe(403);
    expect((await get('/apprenticeship/summary/to-mark-count', 'manager')).status).toBe(403);
    expect((await get('/apprenticeship/summary/to-mark-count', 'anon')).status).toBe(401);
    expect(getToMarkCount).not.toHaveBeenCalled();
  });

  it('/summary itself is unchanged', async () => {
    const res = await get('/apprenticeship/summary', 'admin');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { toMark: 7 } });
    expect(getToMarkCount).not.toHaveBeenCalled();
  });
});
