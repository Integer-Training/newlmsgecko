import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Actor } from '@cio/db/actor';
import type { AuthSession } from '@api/types/auth';

// Gecko Apprenticeships — IQA is staff-only (decision 1a, locked in): a learner can never reach an IQA route or see IQA
// data; a tutor only reads the IQA record of evidence they assessed or can reach. Real router + services, DB mocked.

vi.mock('@cio/db/queries/apprenticeship', () => ({
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getApprEvidence: vi.fn(),
  getApprEnrolmentByProgrammeLearner: vi.fn(async () => ({ id: 'enr-1' })),
  getResource: vi.fn(async () => null),
  listEvidenceCriteriaDetail: vi.fn(async () => []),
  listEvidenceNotes: vi.fn(async () => []),
  listApprEvidenceTypes: vi.fn(async () => []),
  getIqaEvidenceContext: vi.fn(),
  getIqaSampleViewByEvidence: vi.fn(),
  listIqaSampleViews: vi.fn(async () => []),
  listIqaAssessorCoverage: vi.fn(async () => []),
  listIqaUnitCoverage: vi.fn(async () => []),
  getIqaTargetPct: vi.fn(async () => null),
  getIqaSample: vi.fn(),
  decideIqaSample: vi.fn(),
  acknowledgeIqaSample: vi.fn()
}));
vi.mock('@cio/db/queries/allocation', () => ({
  isTutorAllocatedToLearner: vi.fn(async () => false),
  isCourseTutorForLearner: vi.fn(async () => false),
  isCourseTutor: vi.fn(async () => false),
  listTutorsForLearnerInOrg: vi.fn(async () => [])
}));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@cio/db/drizzle', () => ({ runInTransaction: (fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('@api/services/comms/notify', () => ({ emitNotification: vi.fn(async () => undefined) }));
vi.mock('@api/services/organization/users', () => ({ createOrgUser: vi.fn() }));
vi.mock('@api/services/organization/allocation', () => ({
  createTutorAllocation: vi.fn(),
  ensureNamedTutorLinkUnscoped: vi.fn(async () => ({ widened: false }))
}));

import * as q from '@cio/db/queries/apprenticeship';
import { isTutorAllocatedToLearner } from '@cio/db/queries/allocation';
import { apprenticeshipRouter } from '@api/routes/apprenticeship';
import { getEvidenceIqa } from '@api/services/apprenticeship/iqa';
import { getEvidenceDetail } from '@api/services/apprenticeship/evidence';

const ORG = 'org-1';
const PROG = '11111111-1111-4111-8111-111111111111';
const LRN = '22222222-2222-4222-8222-222222222222';
const EV = '55555555-5555-4555-8555-555555555555';
const SAMPLE = '66666666-6666-4666-8666-666666666666';

const mk = (role: string, userId: string) =>
  ({ authenticated: true, userId, role, status: 'ACTIVE', orgId: ORG }) as Actor;
const ACTORS: Record<string, Actor> = {
  learner: mk('LEARNER', LRN),
  assessor: mk('TUTOR', 'u-assessor'),
  tutor: mk('TUTOR', 'u-other-tutor')
};
const app = new Hono<AuthSession>()
  .use('*', async (c, next) => {
    c.set('actor', ACTORS[c.req.header('x-test-actor') ?? 'learner']);
    await next();
  })
  .route('/apprenticeship', apprenticeshipRouter as unknown as Hono);

const call = (method: string, path: string, who: string, body?: unknown) =>
  app.request(`/apprenticeship${path}`, {
    method,
    headers: { 'x-test-actor': who, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

const ctx = {
  id: EV,
  organizationId: ORG,
  programmeId: PROG,
  learnerId: LRN,
  status: 'ACCEPTED',
  reviewedBy: 'u-assessor'
};
const evidenceRow = { ...ctx, title: 'Evidence', typeKey: 'WORK', resourceId: null, files: [] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(q.getIqaEvidenceContext).mockResolvedValue(ctx as never);
  vi.mocked(q.getIqaSampleViewByEvidence).mockResolvedValue(null);
  vi.mocked(q.getApprEvidence).mockResolvedValue(evidenceRow as never);
  vi.mocked(q.isProgrammeTutor).mockResolvedValue(false);
  vi.mocked(isTutorAllocatedToLearner).mockResolvedValue(false);
});

describe('learner has no IQA access', () => {
  it('is refused (403/404) on every IQA route and nothing is read or written', async () => {
    const routes: [string, string, unknown?][] = [
      ['GET', '/iqa/samples'],
      ['GET', '/iqa/coverage'],
      ['POST', `/iqa/samples/${SAMPLE}/decide`, { outcome: 'AGREE' }],
      ['POST', `/iqa/samples/${SAMPLE}/acknowledge`, {}],
      ['GET', `/evidence/${EV}/iqa`]
    ];
    for (const [method, path, body] of routes) {
      const res = await call(method, path, 'learner', body);
      expect([403, 404], `${method} ${path}`).toContain(res.status);
    }
    expect(q.getIqaSampleViewByEvidence).not.toHaveBeenCalled();
    expect(q.listIqaSampleViews).not.toHaveBeenCalled();
    expect(q.decideIqaSample).not.toHaveBeenCalled();
    expect(q.acknowledgeIqaSample).not.toHaveBeenCalled();
  });
});

describe('tutor visibility of a single evidence IQA record', () => {
  it('refuses a tutor who is not the assessor and cannot reach the learner', async () => {
    const res = await call('GET', `/evidence/${EV}/iqa`, 'tutor');
    expect(res.status).toBe(404);
  });

  it('refuses a non-assessing tutor even when an IQA sample exists for someone else', async () => {
    vi.mocked(q.getIqaSampleViewByEvidence).mockResolvedValue({ id: SAMPLE, assessorId: 'u-assessor' } as never);
    expect((await call('GET', `/evidence/${EV}/iqa`, 'tutor')).status).toBe(404);
  });

  it('lets the assessing tutor read it', async () => {
    vi.mocked(q.getIqaSampleViewByEvidence).mockResolvedValue({ id: SAMPLE, assessorId: 'u-assessor' } as never);
    const res = await call('GET', `/evidence/${EV}/iqa`, 'assessor');
    expect(res.status).toBe(200);
    expect((await res.json()).data.id).toBe(SAMPLE);
    await expect(getEvidenceIqa(ACTORS.assessor, EV)).resolves.toMatchObject({ id: SAMPLE });
  });
});

describe('learner-facing payloads carry no IQA data', () => {
  it('evidence detail for the learner has no iqa/sample fields and never queries IQA', async () => {
    vi.mocked(q.getIqaSampleViewByEvidence).mockResolvedValue({
      id: SAMPLE,
      outcome: 'DISAGREE',
      feedback: 'secret'
    } as never);
    const detail = await getEvidenceDetail(ACTORS.learner, EV);
    const json = JSON.stringify(detail);
    expect(json).not.toMatch(/iqa/i);
    expect(json).not.toContain('secret');
    expect(Object.keys(detail.evidence).some((k) => /iqa|sample/i.test(k))).toBe(false);
    expect(q.getIqaSampleViewByEvidence).not.toHaveBeenCalled();
  });
});
