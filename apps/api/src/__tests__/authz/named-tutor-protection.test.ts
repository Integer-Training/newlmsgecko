import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROLE_WITHDRAWN,
  makeLearnerCoursesAllocationModule,
  runInTransaction as fakeRunInTransaction,
  state
} from './_support/learner-courses-fake';

// Gecko-only (owner decisions 6a / 7a / 9a). In Gecko the tutor_allocation row is ALSO the apprentice's NAMED tutor, so
// Manage courses must never narrow, scope or delete that link, and `addNamedTutor` / apprenticeship enrolment must
// force the link to be whole-learner (unscoped). Same stateful model as learner-courses-service.test.ts; no database.

vi.mock('@cio/db/drizzle', async () => ({
  db: { __db: true },
  sql: (..._args: unknown[]) => ({ __sql: true }),
  runInTransaction: (await import('./_support/learner-courses-fake')).runInTransaction
}));
vi.mock('@cio/db/audit', async () => ({
  recordAudit: vi.fn(async () => undefined),
  AUDIT_ACTIONS: (await import('@cio/utils/auth')).AUDIT_ACTIONS
}));
vi.mock('@cio/db/queries/allocation', async () =>
  (await import('./_support/learner-courses-fake')).makeLearnerCoursesAllocationModule()
);
vi.mock('@cio/db/queries/coursework', () => ({ getSubmissionStatusRowsForLearners: vi.fn(async () => []) }));
vi.mock('@cio/db/queries/organization', async () => ({
  getOrganizationMemberByIdAndOrg: vi.fn(async (memberId: number, orgId: string) => {
    const { state } = await import('./_support/learner-courses-fake');
    const m = state.orgMembers.get(memberId);
    return m && m.orgId === orgId ? { id: memberId, profileId: m.profileId } : null;
  })
}));
vi.mock('@cio/db/queries/auth', () => ({
  getProfileById: vi.fn(async (id: string) => ({ id, email: `${id}@learners.test`, fullname: `Name ${id}` }))
}));
vi.mock('@cio/db/queries/onboarding', async () => ({
  getCourseEnrolmentTarget: vi.fn(async (courseId: string) => {
    const { state } = await import('./_support/learner-courses-fake');
    const c = state.courses.get(courseId);
    return c ? { orgId: c.orgId } : null;
  })
}));
vi.mock('@cio/db/queries/course', () => ({ getCourseWithOrgData: vi.fn(async () => null) }));
vi.mock('@cio/db/queries/comms', async () => ({
  archiveThreadForPair: vi.fn(async (tutorId: string, learnerId: string) => {
    const { state } = await import('./_support/learner-courses-fake');
    state.archived.push([tutorId, learnerId]);
  }),
  getProfileNamesByIds: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Name ${id}` }))),
  markTutorNotificationsReadForLearners: vi.fn(async () => undefined),
  markTutorApprNotificationsReadForLearners: vi.fn(async () => undefined)
}));
vi.mock('@cio/core/config/dashboard-url', () => ({ getDashboardBaseUrl: vi.fn(() => 'http://dash') }));
vi.mock('@cio/email', () => ({ buildEmailBranding: vi.fn(() => ({})), buildEmailFromName: vi.fn((n: string) => n) }));
vi.mock('@api/services/jobs', () => ({ enqueueTransactionalEmail: vi.fn(async () => undefined) }));
vi.mock('@api/services/course/compliance', () => ({
  ensureComplianceEnrollmentRecordsForProfiles: vi.fn(async () => undefined)
}));
vi.mock('@api/services/course/join-recipients', () => ({ getStudentJoinedRecipientEmails: vi.fn(async () => []) }));
vi.mock('@api/services/course/session-invite', () => ({ getWelcomeSessionIcs: vi.fn(async () => undefined) }));

import { getLearnerCourses, setLearnerCourses } from '@api/services/organization/learner-courses';
import { ensureNamedTutorLinkUnscoped } from '@api/services/organization/allocation';
import { recordAudit } from '@cio/db/audit';

void makeLearnerCoursesAllocationModule;
void fakeRunInTransaction;

const ORG = 'org-1';
const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;
const L = 'u-L';
const MEMBER = 10;
const X = 'tutor-X'; // the apprentice's named tutor
const Y = 'tutor-Y'; // a course tutor

const put = async (courses: { courseId: string; tutorId: string }[]) =>
  setLearnerCourses(admin, MEMBER, { version: (await getLearnerCourses(admin, MEMBER)).version, courses });

beforeEach(() => {
  vi.clearAllMocks();
  state.reset();
  state.addCourse('c1', 'Course One');
  state.addCourse('c2', 'Course Two');
  state.addTutor(X, 'Xavier Tutor', { teams: ['c1', 'c2'] });
  state.addTutor(Y, 'Yara Tutor', { teams: ['c1', 'c2'] });
  state.addLearner(L, MEMBER);
  state.enrol(L, 'c1');
  state.enrol(L, 'c2');
});

describe('Manage courses never scopes or deletes the apprentice named-tutor link (decision 6a)', () => {
  it('control: WITHOUT an apprenticeship the previous tutor is narrowed to the other course', async () => {
    state.link(L, X, 'all');
    await put([
      { courseId: 'c1', tutorId: X },
      { courseId: 'c2', tutorId: Y }
    ]);
    expect(state.scopes(L)).toEqual({ [X]: ['c1'], [Y]: ['c2'] });
  });

  it('WITH an active apprenticeship the named tutor stays whole-learner while the course tutor is scoped', async () => {
    state.link(L, X, 'all');
    state.makeApprentice(L);
    await put([
      { courseId: 'c1', tutorId: X },
      { courseId: 'c2', tutorId: Y }
    ]);
    expect(state.scopes(L)).toEqual({ [X]: 'all', [Y]: ['c2'] });
    // the named tutor keeps covering c2 alongside the chosen tutor
    const view = await getLearnerCourses(admin, MEMBER);
    const c2 = view.courses.find((c) => c.courseId === 'c2')!;
    expect(c2.tutors.map((t) => t.tutorId).sort()).toEqual([X, Y]);
    expect(view.namedTutorIds).toEqual([X]);
  });

  it('removing every course never deletes the named-tutor link or archives its thread', async () => {
    state.link(L, X, 'all');
    state.makeApprentice(L);
    await put([]);
    expect(state.scopes(L)).toEqual({ [X]: 'all' });
    expect(state.archived).toEqual([]);
    expect(state.roleOf(L, 'c1')).toBe(ROLE_WITHDRAWN);
  });

  it('a course tutor (scoped, not named) IS still deleted when its only course is removed', async () => {
    state.link(L, X, 'all');
    state.link(L, Y, ['c2']);
    state.makeApprentice(L);
    await put([{ courseId: 'c1', tutorId: X }]);
    expect(state.scopes(L)).toEqual({ [X]: 'all' });
    expect(state.archived).toEqual([[Y, L]]);
  });

  it('a withdrawn apprenticeship no longer protects: only ACTIVE apprenticeships have named tutors (control)', async () => {
    state.link(L, X, 'all'); // learner is NOT in state.apprentices (apprenticeship withdrawn / none)
    await put([
      { courseId: 'c1', tutorId: X },
      { courseId: 'c2', tutorId: Y }
    ]);
    expect(state.scopes(L)[X]).toEqual(['c1']);
  });

  it('with nothing scoped and no apprenticeship the PUT behaves exactly as before (same-tutor save is a no-op)', async () => {
    state.link(L, X, 'all');
    const before = JSON.stringify(state.linksOf(L));
    await put([
      { courseId: 'c1', tutorId: X },
      { courseId: 'c2', tutorId: X }
    ]);
    expect(JSON.stringify(state.linksOf(L))).toBe(before);
  });
});

describe('ensureNamedTutorLinkUnscoped (addNamedTutor / apprenticeship enrolment, decision 6a)', () => {
  it('a pre-existing COURSE-SCOPED link becomes whole-learner and the change is audited (ids only)', async () => {
    state.link(L, X, ['c1']);
    const res = await ensureNamedTutorLinkUnscoped(ORG, admin, { tutorId: X, learnerId: L });
    expect(res.widened).toBe(true);
    expect(state.scopes(L)).toEqual({ [X]: 'all' });
    const call = vi.mocked(recordAudit).mock.calls.find((c) => c[0].action === 'allocation.scope_changed');
    expect(call?.[0].metadata).toEqual({ learnerId: L, tutorId: X, scope: 'all', reason: 'named_tutor' });
  });

  it('an already whole-learner link is a no-op (no audit)', async () => {
    state.link(L, X, 'all');
    const res = await ensureNamedTutorLinkUnscoped(ORG, admin, { tutorId: X, learnerId: L });
    expect(res.widened).toBe(false);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('a freshly created link is not reported as widened and stays whole-learner', async () => {
    const res = await ensureNamedTutorLinkUnscoped(ORG, admin, { tutorId: X, learnerId: L });
    expect(res.widened).toBe(false);
    expect(state.scopes(L)).toEqual({ [X]: 'all' });
  });

  it('anonymous callers are refused', async () => {
    await expect(
      ensureNamedTutorLinkUnscoped(ORG, { authenticated: false, reason: 'anonymous' } as Actor, {
        tutorId: X,
        learnerId: L
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe('course withdrawal and apprenticeship withdrawal stay independent (decision 9a)', () => {
  const root = path.resolve(__dirname, '../../../../..');
  const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  const codeOnly = (src: string) =>
    src
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
      .join('\n');

  it('Manage courses never reads or writes appr_enrolment.withdrawn_at (only listProtectedNamedTutorIds reads it)', () => {
    const svc = codeOnly(read('apps/api/src/services/organization/learner-courses.ts'));
    expect(svc).not.toMatch(/withdrawnAt|withdrawn_at|apprEnrolment|appr_enrolment/);
  });

  it('apprenticeship withdrawal / reinstate never touches course membership (groupmember / role 5)', () => {
    for (const f of [
      'apps/api/src/services/apprenticeship/withdrawn.ts',
      'packages/db/src/queries/apprenticeship/withdrawn.ts'
    ]) {
      const src = codeOnly(read(f));
      expect(src, f).not.toMatch(/groupmember|ROLE\.WITHDRAWN|roleId/);
    }
  });

  it('the removal path carries the SEAM(appr-course-link) marker for the day apprenticeships enrol on courses (7a)', () => {
    expect(read('apps/api/src/services/organization/learner-courses.ts')).toContain('SEAM(appr-course-link)');
  });
});
