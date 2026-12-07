import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Actor } from '@cio/db/actor';
import type { AuthSession } from '@api/types/auth';

// Gecko-only (owner decision 8a): a tutor limited to ONE regular course by Manage courses (a SCOPED tutor_allocation
// link) is a course tutor, not the apprentice's tutor. They must not reach the apprenticeship (portfolio, evidence, OTJ,
// reviews) and must not get appr.* alerts; whole-learner (UNSCOPED) tutors and programme tutors still do, and with
// nothing scoped behaviour is identical to before. REAL guards + services; only the db reads are faked, with a small
// in-memory tutor_allocation table that implements the real `scoped` / `unscopedOnly` semantics.
//
// Denial = 404 "Learner portfolio not found" — the same answer an unrelated tutor gets (the apprenticeship convention:
// nothing a caller cannot see is ever confirmed to exist).

const links = vi.hoisted(
  () => [] as { tutorId: string; learnerId: string; organizationId: string; scoped: boolean; courseIds: string[] }[]
);
const SCOPE_OPTS = { unscopedOnly: true };

vi.mock('@cio/db/queries/allocation', () => ({
  isTutorAllocatedToLearner: vi.fn(
    async (tutorId: string, learnerId: string, courseIdOrOpts?: string | { unscopedOnly: true }) =>
      links.some(
        (l) =>
          l.tutorId === tutorId &&
          l.learnerId === learnerId &&
          (typeof courseIdOrOpts === 'string'
            ? !l.scoped || l.courseIds.includes(courseIdOrOpts)
            : courseIdOrOpts?.unscopedOnly
              ? !l.scoped
              : true)
      )
  ),
  listTutorsForLearner: vi.fn(async (learnerId: string, _courseId?: string, opts: { unscopedOnly?: boolean } = {}) =>
    links
      .filter((l) => l.learnerId === learnerId && (!opts.unscopedOnly || !l.scoped))
      .map((l) => ({ tutorId: l.tutorId, email: `${l.tutorId}@x.test` }))
  ),
  listTutorsForLearnerInOrg: vi.fn(
    async (learnerId: string, organizationId: string, opts: { unscopedOnly?: boolean } = {}) =>
      links
        .filter(
          (l) => l.learnerId === learnerId && l.organizationId === organizationId && (!opts.unscopedOnly || !l.scoped)
        )
        .map((l) => ({ tutorId: l.tutorId, email: `${l.tutorId}@x.test` }))
  ),
  listAllocatedLearnerIdsForCourse: vi.fn(async () => []),
  isCourseTutorForLearner: vi.fn(async () => false),
  isCourseTutor: vi.fn(async () => false),
  getOrgMemberRoleId: vi.fn(async () => 3)
}));
vi.mock('@cio/db/queries/apprenticeship', () => ({
  getLinkedEnrolment: vi.fn(async () => null),
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getApprEnrolment: vi.fn(),
  getApprSettings: vi.fn(async () => ({ concernGapPct: 15, otjFactor: 0.2, otjWeeklyCapHours: 30 })),
  getOtjLog: vi.fn(),
  lockOtjLog: vi.fn(),
  lockApprEnrolment: vi.fn(),
  listOtjLogs: vi.fn(async () => []),
  listOtjEvidenceRows: vi.fn(async () => []),
  listOtjLogQueue: vi.fn(async () => []),
  countOtjLogQueue: vi.fn(async () => 0),
  OTJ_QUEUE_CAP: 500,
  insertOtjLog: vi.fn(async (_tx: unknown, v: Record<string, unknown>) => ({ id: 'new', ...v })),
  updateOtjLog: vi.fn(),
  deleteOtjLog: vi.fn(async () => undefined),
  listTutorsForProgramme: vi.fn(async () => []),
  listOrgAdminIds: vi.fn(async () => []),
  releaseGatewayReady: vi.fn(async () => undefined)
}));
vi.mock('@cio/db/queries/comms', () => ({ markNotificationsReadForEntity: vi.fn(async () => 0) }));
vi.mock('@api/services/comms/notify', () => ({ emitNotification: vi.fn(async () => undefined) }));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@cio/db/drizzle', () => ({ runInTransaction: (fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('@api/services/apprenticeship/enrolment', async () => {
  const q = await import('@cio/db/queries/apprenticeship');
  return {
    resolveApprenticeship: async (id: string) => {
      const e = (await q.getApprEnrolment(id)) as { id: string; primaryEnrolmentId: string | null };
      const carrier = e.primaryEnrolmentId ? await q.getApprEnrolment(e.primaryEnrolmentId) : e;
      return { carrier, component: null };
    }
  };
});
vi.mock('@api/services/apprenticeship/progress', () => ({
  todayIso: () => '2026-06-01',
  recomputeEnrolment: vi.fn(async () => ({ gatewayReadyClaimed: false }))
}));

import * as q from '@cio/db/queries/apprenticeship';
import { listTutorsForLearner, listTutorsForLearnerInOrg } from '@cio/db/queries/allocation';
import { emitNotification } from '@api/services/comms/notify';
import { canAccessLearner, getEnrolmentForActor } from '@api/services/apprenticeship/access';
import {
  notifyEvidenceSubmitted,
  notifyGatewayReady,
  notifyOtjSubmitted
} from '@api/services/apprenticeship/notifications';
import { apprenticeshipRouter } from '@api/routes/apprenticeship';

const ORG = 'org-1';
const PROG = '11111111-1111-4111-8111-111111111111';
const LRN = '22222222-2222-4222-8222-222222222222';
const CARRIER = '33333333-3333-4333-8333-333333333333';
const NAMED = 'u-named'; // unscoped (whole-learner) link = the named tutor
const COURSE_TUTOR = 'u-course'; // scoped to ONE regular course
const PROG_TUTOR = 'u-prog'; // programme tutor, no link at all
const OTHER = 'u-other';

const tutor = (userId: string): Actor => ({ authenticated: true, userId, role: 'TUTOR', status: 'ACTIVE', orgId: ORG });
const ACTORS: Record<string, Actor> = {
  admin: { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG },
  named: tutor(NAMED),
  course: tutor(COURSE_TUTOR),
  prog: tutor(PROG_TUTOR),
  other: tutor(OTHER)
};

const enrolment = {
  id: CARRIER,
  organizationId: ORG,
  learnerId: LRN,
  programmeId: PROG,
  primaryEnrolmentId: null,
  startDate: '2026-01-01',
  plannedEndDate: '2027-01-01',
  contractedHoursWeek: 30,
  otjTargetMinutesOverride: null,
  gatewayPassedAt: null
};

const app = new Hono<AuthSession>()
  .use('*', async (c, next) => {
    c.set('actor', ACTORS[c.req.header('x-test-actor') ?? 'admin']);
    await next();
  })
  .route('/apprenticeship', apprenticeshipRouter as unknown as Hono);
const call = (method: string, path: string, actor: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'x-test-actor': actor, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

beforeEach(() => {
  vi.clearAllMocks();
  links.length = 0;
  links.push(
    { tutorId: NAMED, learnerId: LRN, organizationId: ORG, scoped: false, courseIds: [] },
    { tutorId: COURSE_TUTOR, learnerId: LRN, organizationId: ORG, scoped: true, courseIds: ['course-1'] }
  );
  vi.mocked(q.isProgrammeTutor).mockImplementation(
    (async (_p: string, tutorId: string) => tutorId === PROG_TUTOR) as never
  );
  vi.mocked(q.isProgrammeTutorOfLinked).mockResolvedValue(false);
  vi.mocked(q.getApprEnrolment).mockImplementation((async (id: string) =>
    id === CARRIER ? enrolment : null) as never);
  vi.mocked(q.lockApprEnrolment).mockImplementation((async () => enrolment) as never);
  vi.mocked(q.listTutorsForProgramme).mockResolvedValue([{ id: PROG_TUTOR, name: 'Programme Tutor' }] as never);
});

describe('canAccessLearner — who reaches the apprenticeship', () => {
  const can = (actor: string) => canAccessLearner(ACTORS[actor], ORG, LRN, PROG);

  it('a tutor scoped to ONE regular course does not; the whole-learner tutor, a programme tutor and admin do', async () => {
    expect(await can('course')).toBe(false);
    expect(await can('named')).toBe(true);
    expect(await can('prog')).toBe(true);
    expect(await can('admin')).toBe(true);
    expect(await can('other')).toBe(false);
  });

  it('a programme tutor keeps their access even when ALSO holding a scoped link (the programme branch is separate)', async () => {
    links.push({ tutorId: PROG_TUTOR, learnerId: LRN, organizationId: ORG, scoped: true, courseIds: ['course-1'] });
    expect(await can('prog')).toBe(true);
  });

  it('identical behaviour when nothing is scoped: every allocated tutor reaches the apprenticeship', async () => {
    links.length = 0;
    links.push(
      { tutorId: NAMED, learnerId: LRN, organizationId: ORG, scoped: false, courseIds: [] },
      { tutorId: COURSE_TUTOR, learnerId: LRN, organizationId: ORG, scoped: false, courseIds: [] }
    );
    expect(await can('named')).toBe(true);
    expect(await can('course')).toBe(true);
    expect(await can('other')).toBe(false);
  });

  it('a link that is widened to whole-learner (e.g. by addNamedTutor) gives the tutor the apprenticeship', async () => {
    expect(await can('course')).toBe(false);
    links.find((l) => l.tutorId === COURSE_TUTOR)!.scoped = false;
    expect(await can('course')).toBe(true);
  });

  it('the portfolio loader answers a scoped tutor with 404, exactly like a tutor with no link', async () => {
    await expect(getEnrolmentForActor(ACTORS.course, CARRIER)).rejects.toMatchObject({
      statusCode: 404,
      message: 'Learner portfolio not found'
    });
    await expect(getEnrolmentForActor(ACTORS.other, CARRIER)).rejects.toMatchObject({ statusCode: 404 });
    await expect(getEnrolmentForActor(ACTORS.named, CARRIER)).resolves.toMatchObject({ id: CARRIER });
    await expect(getEnrolmentForActor(ACTORS.prog, CARRIER)).resolves.toMatchObject({ id: CARRIER });
  });
});

describe('OTJ log routes (real router + guards)', () => {
  const NEW_LOG = { title: 'Workshop', logDate: '2026-05-01', minutes: 90 };

  it('GET: scoped course tutor → 404 and nothing is read; whole-learner, programme tutor, admin → 200', async () => {
    expect((await call('GET', `/apprenticeship/enrolments/${CARRIER}/otj`, 'course')).status).toBe(404);
    expect(q.listOtjLogs).not.toHaveBeenCalled();
    for (const actor of ['named', 'prog', 'admin']) {
      expect((await call('GET', `/apprenticeship/enrolments/${CARRIER}/otj`, actor)).status, actor).toBe(200);
    }
  });

  it('POST: a scoped course tutor cannot add a log (404, nothing written); the named tutor can', async () => {
    const path = `/apprenticeship/enrolments/${CARRIER}/otj-logs`;
    expect((await call('POST', path, 'course', NEW_LOG)).status).toBe(404);
    expect(q.insertOtjLog).not.toHaveBeenCalled();
    expect((await call('POST', path, 'named', NEW_LOG)).status).toBe(201);
    expect(q.insertOtjLog).toHaveBeenCalledTimes(1);
  });
});

describe('appr.* notifications never reach a course-scoped tutor', () => {
  it('evidence submitted → whole-learner tutor only (+ programme tutors of a pair), never the scoped tutor', async () => {
    await notifyEvidenceSubmitted({ evidenceId: 'ev-1', learnerId: LRN });
    expect(listTutorsForLearner).toHaveBeenCalledWith(LRN, undefined, SCOPE_OPTS);
    expect(vi.mocked(emitNotification).mock.calls[0][0].recipients).toEqual([{ userId: NAMED }]);
  });

  it('OTJ submitted → whole-learner tutor + programme tutors, never the scoped tutor', async () => {
    await notifyOtjSubmitted({ carrierEnrolmentId: CARRIER, learnerId: LRN });
    const recipients = vi.mocked(emitNotification).mock.calls[0][0].recipients.map((r) => r.userId);
    expect(recipients).toContain(NAMED);
    expect(recipients).not.toContain(COURSE_TUTOR);
  });

  it('gateway ready → whole-learner tutor + admins only', async () => {
    vi.mocked(q.listOrgAdminIds).mockResolvedValue(['u-admin']);
    await notifyGatewayReady({ enrolmentId: CARRIER, learnerId: LRN, organizationId: ORG });
    expect(listTutorsForLearnerInOrg).toHaveBeenCalledWith(LRN, ORG, SCOPE_OPTS);
    expect(
      vi
        .mocked(emitNotification)
        .mock.calls[0][0].recipients.map((r) => r.userId)
        .sort()
    ).toEqual([NAMED, 'u-admin'].sort());
  });

  it('with nothing scoped every allocated tutor is alerted, as before', async () => {
    links.find((l) => l.tutorId === COURSE_TUTOR)!.scoped = false;
    await notifyEvidenceSubmitted({ evidenceId: 'ev-1', learnerId: LRN });
    expect(
      vi
        .mocked(emitNotification)
        .mock.calls[0][0].recipients.map((r) => r.userId)
        .sort()
    ).toEqual([COURSE_TUTOR, NAMED].sort());
  });
});

describe('the other apprenticeship call sites pass unscopedOnly (decision 8a source guard)', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(__dirname, '../../../../..');
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

  it('onboarding-complete and every maintenance scan alert only whole-learner tutors', () => {
    expect(read('apps/api/src/services/apprenticeship/onboarding.ts')).toMatch(
      /listTutorsForLearnerInOrg\(enrolment\.learnerId, enrolment\.organizationId, \{ unscopedOnly: true \}\)/
    );
    const maint = read('packages/core/src/services/apprenticeship/maintenance.ts');
    expect(maint.match(/listTutorsForLearnerInOrg\([^)]*\{ unscopedOnly: true \}\)/g)?.length).toBe(3);
  });

  it('every raw tutor_allocation read in the apprenticeship queries is limited to whole-learner links', () => {
    for (const f of [
      'packages/db/src/queries/apprenticeship/tutors.ts',
      'packages/db/src/queries/apprenticeship/summary.ts',
      'packages/db/src/queries/apprenticeship/enrolment.ts'
    ]) {
      const src = read(f);
      const reads = src.match(/from tutor_allocation (ta|nta)\b[^`]*/g) ?? [];
      expect(reads.length, f).toBeGreaterThan(0);
      for (const r of reads) expect(r, `${f}: ${r.slice(0, 60)}`).toMatch(/scoped = false/);
    }
  });
});
