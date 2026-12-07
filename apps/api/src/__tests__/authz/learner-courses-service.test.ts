import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';
import {
  ROLE_STUDENT,
  ROLE_WITHDRAWN,
  makeLearnerCoursesAllocationModule,
  runInTransaction as fakeRunInTransaction,
  state
} from './_support/learner-courses-fake';

// Manage-courses — the admin service (services/organization/learner-courses.ts), unit-tested against a stateful
// in-memory model of the db functions it composes (see _support/learner-courses-fake.ts, a mirror of
// packages/db/src/queries/allocation/allocation.ts). Proves, on the RESULTING STATE:
//   - admin-only, cross-org = 404, optimistic-concurrency 409, repeat = no-op;
//   - validation (tutor on the course team / active / org tutor, course published / in-org);
//   - remove = WITHDRAW (role 3 -> 5, row kept), re-add = re-enrol (same row);
//   - tutor-link scope rules (canonical save, narrowing, empty scoped link deleted + thread archived);
//   - audit events carry ids only; post-commit side effects can never fail the request; a mid-tx failure rolls back.
// The routes/role matrix is in learner-courses-authz.test.ts. DB is never touched.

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
vi.mock('@cio/db/queries/course', () => ({
  getCourseWithOrgData: vi.fn(async (courseId: string) => ({
    courseTitle: `Title ${courseId}`,
    orgId: 'org-1',
    orgName: 'Org',
    orgAvatarUrl: null,
    orgTheme: null,
    orgSiteName: 'org',
    orgCustomDomain: null,
    orgIsCustomDomainVerified: null,
    welcomeEmailMessage: null
  }))
}));
vi.mock('@cio/db/queries/comms', async () => ({
  archiveThreadForPair: vi.fn(async (tutorId: string, learnerId: string) => {
    const { state } = await import('./_support/learner-courses-fake');
    state.archived.push([tutorId, learnerId]);
  }),
  getProfileNamesByIds: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Name ${id}` }))),
  markTutorNotificationsReadForLearners: vi.fn(async () => undefined)
}));
vi.mock('@cio/core/config/dashboard-url', () => ({ getDashboardBaseUrl: vi.fn(() => 'http://dash') }));
vi.mock('@cio/email', () => ({ buildEmailBranding: vi.fn(() => ({})), buildEmailFromName: vi.fn((n: string) => n) }));
vi.mock('@api/services/jobs', () => ({ enqueueTransactionalEmail: vi.fn(async () => undefined) }));
vi.mock('@api/services/course/compliance', () => ({
  ensureComplianceEnrollmentRecordsForProfiles: vi.fn(async () => undefined)
}));
vi.mock('@api/services/course/join-recipients', () => ({
  getStudentJoinedRecipientEmails: vi.fn(async () => ['admin@org.test', 'tutor-of-course@org.test'])
}));
vi.mock('@api/services/course/session-invite', () => ({ getWelcomeSessionIcs: vi.fn(async () => undefined) }));

import {
  addTutorToCourseTeam,
  enrolNewLearner,
  getLearnerCourses,
  setLearnerCourses,
  validateNewLearnerEnrolments
} from '@api/services/organization/learner-courses';
import { recordAudit } from '@cio/db/audit';
import { archiveThreadForPair, markTutorNotificationsReadForLearners } from '@cio/db/queries/comms';
import { enqueueTransactionalEmail } from '@api/services/jobs';
import { ensureComplianceEnrollmentRecordsForProfiles } from '@api/services/course/compliance';
import { getStudentJoinedRecipientEmails } from '@api/services/course/join-recipients';

void makeLearnerCoursesAllocationModule;
void fakeRunInTransaction;

const ORG = 'org-1';
const mk = (userId: string, role: string): Actor =>
  ({ authenticated: true, userId, role, status: 'ACTIVE', orgId: ORG }) as Actor;
const admin = mk('u-admin', 'ADMIN');
const manager = mk('u-mgr', 'MANAGER');
const tutorActor = mk('u-tutor', 'TUTOR');
const learnerActor = mk('u-learner', 'LEARNER');
const anon: Actor = { authenticated: false, reason: 'anonymous' } as Actor;

const L = 'u-L';
const MEMBER = 10;
const A = 'tutor-A';
const B = 'tutor-B';
const OFF = 'tutor-off';
const NOTEAM = 'tutor-noteam';

async function code(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 0;
  } catch (e) {
    return (e as { statusCode?: number })?.statusCode ?? -1;
  }
}
async function err(p: Promise<unknown>): Promise<{ statusCode?: number; message?: string; code?: string }> {
  try {
    await p;
  } catch (e) {
    return e as never;
  }
  return {};
}

/** The learner's tutor-by-course picture as the admin sees it. */
const put = async (courses: { courseId: string; tutorId: string }[], version?: string) =>
  setLearnerCourses(admin, MEMBER, { version: version ?? (await getLearnerCourses(admin, MEMBER)).version, courses });
const auditActions = () => vi.mocked(recordAudit).mock.calls.map((c) => (c[0] as { action: string }).action);

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps implementations — put back the happy path for the mocks some tests make fail.
  vi.mocked(recordAudit).mockImplementation(async () => undefined);
  vi.mocked(markTutorNotificationsReadForLearners).mockImplementation(async () => undefined);
  vi.mocked(enqueueTransactionalEmail).mockImplementation(async () => undefined as never);
  vi.mocked(ensureComplianceEnrollmentRecordsForProfiles).mockImplementation(async () => undefined as never);
  state.reset();
  state.addCourse('c1', 'Course One');
  state.addCourse('c2', 'Course Two');
  state.addCourse('c3', 'Draft Course', { isPublished: false });
  state.addCourse('cX', 'Other Org Course', { orgId: 'org-2' });
  state.addTutor(A, 'Alice Tutor', { teams: ['c1', 'c2'] });
  state.addTutor(B, 'Bob Tutor', { teams: ['c1', 'c2'] });
  state.addTutor(OFF, 'Off Tutor', { status: 'DEACTIVATED', teams: ['c1', 'c2'] });
  state.addTutor(NOTEAM, 'Nova Tutor', { teams: [] });
  state.addLearner(L, MEMBER);
  state.addLearner('u-other-org', 99, 'org-2');
  state.orgMembers.set(11, { profileId: A, orgId: ORG }); // a TUTOR's member row
  // The common starting point: enrolled in c1, tutor A (unscoped = "all the learner's courses").
  state.enrol(L, 'c1');
  state.link(L, A, 'all');
});

// ── access ───────────────────────────────────────────────────────────────────────────────────────────────────────
describe('admin only; cross-org / non-learner member = 404', () => {
  it('GET / PUT / add-tutor: Manager, Tutor, Learner → 403; anonymous → 401', async () => {
    for (const a of [manager, tutorActor, learnerActor]) {
      expect(await code(getLearnerCourses(a, MEMBER))).toBe(403);
      expect(await code(setLearnerCourses(a, MEMBER, { version: 'x', courses: [] }))).toBe(403);
      expect(await code(addTutorToCourseTeam(a, 'c1', A))).toBe(403);
    }
    expect(await code(getLearnerCourses(anon, MEMBER))).toBe(401);
    expect(await code(setLearnerCourses(anon, MEMBER, { version: 'x', courses: [] }))).toBe(401);
    expect(await code(addTutorToCourseTeam(anon, 'c1', A))).toBe(401);
  });

  it('a refused caller changes nothing', async () => {
    const before = JSON.stringify(state.snapshot());
    await code(setLearnerCourses(manager, MEMBER, { version: 'x', courses: [{ courseId: 'c2', tutorId: B }] }));
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('a member of ANOTHER organisation → 404 (never reveals it exists)', async () => {
    expect(await code(getLearnerCourses(admin, 99))).toBe(404);
    expect(await code(setLearnerCourses(admin, 99, { version: 'x', courses: [] }))).toBe(404);
  });

  it('an unknown member id, or a member who is not a learner (a tutor) → 404', async () => {
    expect(await code(getLearnerCourses(admin, 12345))).toBe(404);
    expect(await code(getLearnerCourses(admin, 11))).toBe(404);
  });

  it('admin → 200-equivalent view: enrolled courses with their tutor, addable published courses with their team', async () => {
    const v = await getLearnerCourses(admin, MEMBER);
    expect(v.version).toEqual(expect.any(String));
    expect(v.courses).toHaveLength(1);
    expect(v.courses[0]).toMatchObject({ courseId: 'c1', status: 'enrolled' });
    expect(v.courses[0].tutors.map((t) => t.tutorId)).toEqual([A]);
    // c2 is addable (published); the draft c3 and the other org's cX are not.
    expect(v.assignable.map((c) => c.courseId)).toEqual(['c2']);
    expect(v.assignable[0].teamTutors.map((t) => t.tutorId).sort()).toEqual([A, B, OFF].sort());
  });
});

// ── validation ───────────────────────────────────────────────────────────────────────────────────────────────────
describe('validation → 400 / 404, with nothing changed', () => {
  const snap = () => JSON.stringify(state.snapshot());

  it("a tutor NOT on that course's team → 400", async () => {
    const before = snap();
    const e = await err(
      put([
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: NOTEAM }
      ])
    );
    expect(e.statusCode).toBe(400);
    expect(e.message).toMatch(/not on the team/i);
    expect(snap()).toBe(before);
  });

  it('an INACTIVE (deactivated) tutor → 400', async () => {
    const before = snap();
    const e = await err(
      put([
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: OFF }
      ])
    );
    expect(e.statusCode).toBe(400);
    expect(e.message).toMatch(/not active/i);
    expect(snap()).toBe(before);
  });

  it('a person who is not a tutor of this org (e.g. a learner id) → 400', async () => {
    expect(await code(put([{ courseId: 'c1', tutorId: L }]))).toBe(400);
  });

  it('a DRAFT course cannot be newly enrolled → 400', async () => {
    const before = snap();
    const e = await err(
      put([
        { courseId: 'c1', tutorId: A },
        { courseId: 'c3', tutorId: A }
      ])
    );
    expect(e.statusCode).toBe(400);
    expect(e.message).toMatch(/published/i);
    expect(snap()).toBe(before);
  });

  it('…but a draft course the learner is ALREADY in can stay (re-saving never breaks existing enrolments)', async () => {
    state.addTutor('tutor-c3', 'Dee Tutor', { teams: ['c3'] });
    state.enrol(L, 'c3');
    state.links.clear();
    state.link(L, A, ['c1']);
    state.link(L, 'tutor-c3', ['c3']);
    await expect(
      put([
        { courseId: 'c1', tutorId: A },
        { courseId: 'c3', tutorId: 'tutor-c3' }
      ])
    ).resolves.toBeDefined();
  });

  it('a course of ANOTHER organisation → 404', async () => {
    expect(
      await code(
        put([
          { courseId: 'c1', tutorId: A },
          { courseId: 'cX', tutorId: A }
        ])
      )
    ).toBe(404);
  });
});

// ── concurrency / idempotency ────────────────────────────────────────────────────────────────────────────────────
describe('optimistic concurrency (409) and idempotent repeats', () => {
  it('a stale version → 409 and NOTHING is written', async () => {
    const stale = (await getLearnerCourses(admin, MEMBER)).version;
    state.link(L, B, ['c1']); // someone else changed this learner meanwhile
    const before = JSON.stringify(state.snapshot());
    const e = await err(
      setLearnerCourses(admin, MEMBER, {
        version: stale,
        courses: [
          { courseId: 'c1', tutorId: A },
          { courseId: 'c2', tutorId: B }
        ]
      })
    );
    expect(e.statusCode).toBe(409);
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('the version is stable across reads and changes when the learner changes', async () => {
    const v1 = (await getLearnerCourses(admin, MEMBER)).version;
    expect((await getLearnerCourses(admin, MEMBER)).version).toBe(v1);
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    expect((await getLearnerCourses(admin, MEMBER)).version).not.toBe(v1);
  });

  it('an IDENTICAL repeat (fresh version) is a no-op: same state, no audit, no emails', async () => {
    const desired = [
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ];
    await put(desired);
    vi.clearAllMocks();
    const before = JSON.stringify(state.snapshot());
    await put(desired);
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(recordAudit).not.toHaveBeenCalled();
    expect(enqueueTransactionalEmail).not.toHaveBeenCalled();
    expect(ensureComplianceEnrollmentRecordsForProfiles).not.toHaveBeenCalled();
  });

  it('a DOUBLE CLICK (same body, the OLD version) → 200 no-op, not a 409, and no duplicate side effects', async () => {
    const stale = (await getLearnerCourses(admin, MEMBER)).version;
    const desired = [
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ];
    await setLearnerCourses(admin, MEMBER, { version: stale, courses: desired });
    const auditsAfterFirst = vi.mocked(recordAudit).mock.calls.length;
    const emailsAfterFirst = vi.mocked(enqueueTransactionalEmail).mock.calls.length;
    const before = JSON.stringify(state.snapshot());

    await expect(setLearnerCourses(admin, MEMBER, { version: stale, courses: desired })).resolves.toBeDefined();
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(vi.mocked(recordAudit).mock.calls.length).toBe(auditsAfterFirst);
    expect(vi.mocked(enqueueTransactionalEmail).mock.calls.length).toBe(emailsAfterFirst);
  });
});

// ── withdraw / re-enrol ──────────────────────────────────────────────────────────────────────────────────────────
describe('remove = WITHDRAW (role 5, row kept); re-add = re-enrol (same row, work returns)', () => {
  beforeEach(async () => {
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    vi.clearAllMocks();
  });

  it('removing a course flips the membership to WITHDRAWN and never deletes the row', async () => {
    const rowBefore = state.memberships.get(`${L}|c2`)!;
    const gm = rowBefore.groupMemberId;
    await put([{ courseId: 'c1', tutorId: A }]);
    const rowAfter = state.memberships.get(`${L}|c2`);
    expect(rowAfter).toBeDefined(); // not deleted → completion record / certificate / marks survive
    expect(rowAfter!.roleId).toBe(ROLE_WITHDRAWN);
    expect(rowAfter!.groupMemberId).toBe(gm);
    expect(state.roleOf(L, 'c1')).toBe(ROLE_STUDENT);
  });

  it('the view lists the withdrawn course last, flagged withdrawn, with no tutor; it is addable again', async () => {
    await put([{ courseId: 'c1', tutorId: A }]);
    const v = await getLearnerCourses(admin, MEMBER);
    expect(v.courses.map((c) => [c.courseId, c.status])).toEqual([
      ['c1', 'enrolled'],
      ['c2', 'withdrawn']
    ]);
    expect(v.courses[1].tutors).toEqual([]);
    expect(v.assignable.find((c) => c.courseId === 'c2')).toMatchObject({ previouslyEnrolled: true });
  });

  it('re-adding re-enrols the SAME row (role 5 → 3), re-creates the tutor link and writes compliance records', async () => {
    const gm = state.memberships.get(`${L}|c2`)!.groupMemberId;
    await put([{ courseId: 'c1', tutorId: A }]);
    vi.clearAllMocks();
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    expect(state.roleOf(L, 'c2')).toBe(ROLE_STUDENT);
    expect(state.memberships.get(`${L}|c2`)!.groupMemberId).toBe(gm);
    expect(state.scopes(L)).toEqual({ [A]: ['c1'], [B]: ['c2'] });
    expect(ensureComplianceEnrollmentRecordsForProfiles).toHaveBeenCalledWith(['c2'], [L]);
    expect(auditActions()).toContain('enrolment.added');
  });

  it('removing the LAST course is allowed (everything withdrawn, nothing deleted)', async () => {
    await put([]);
    expect(state.roleOf(L, 'c1')).toBe(ROLE_WITHDRAWN);
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN);
    expect(state.memberships.size).toBe(2);
    expect(auditActions().filter((a) => a === 'enrolment.withdrawn')).toHaveLength(2);
  });

  it('a withdrawn course whose membership is another role (e.g. a tutor row) cannot be turned into an enrolment → 400', async () => {
    state.enrol(L, 'c2', 2); // pretend the person holds the TUTOR role on c2
    state.memberships.get(`${L}|c2`)!.roleId = 2;
    const e = await err(
      put([
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: B }
      ])
    );
    expect(e.statusCode).toBe(400);
  });
});

// ── tutor-link scope rules ───────────────────────────────────────────────────────────────────────────────────────
describe('tutor-link scope rules (canonical save)', () => {
  it('SAME tutor on a second course → NO tutor-link change (still the one unscoped link)', async () => {
    const before = state.linksOf(L);
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: A }
    ]);
    expect(state.linksOf(L)).toEqual(before); // same allocation id, still unscoped
    expect(state.scopes(L)).toEqual({ [A]: 'all' });
    // The STORED link is untouched (asserted above). The audit trail still records A's EFFECTIVE coverage growing to
    // both courses (observation: allocation.scope_changed fires for coverage changes, not only stored-row changes).
    const scopeAudit = vi
      .mocked(recordAudit)
      .mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> })
      .filter((c) => c.action === 'allocation.scope_changed');
    expect(scopeAudit).toHaveLength(1);
    expect(scopeAudit[0].metadata).toEqual({
      learnerId: L,
      tutorId: A,
      courseIds: expect.arrayContaining(['c1', 'c2']),
      linkRemoved: false
    });
    expect(auditActions()).toContain('enrolment.added');
  });

  it('unscoped A + B on the NEW course 2 → A is scoped to the remaining course 1, B to course 2', async () => {
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    expect(state.scopes(L)).toEqual({ [A]: ['c1'], [B]: ['c2'] });
    expect(auditActions().sort()).toEqual(
      ['allocation.created', 'allocation.scope_changed', 'allocation.scope_changed', 'enrolment.added'].sort()
    );
  });

  it('handing an EXISTING course to another tutor: the old tutor loses it at once and their unread alerts are cleared', async () => {
    state.enrol(L, 'c2'); // already in both courses, A covers both (unscoped)
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    expect(state.scopes(L)).toEqual({ [A]: ['c1'], [B]: ['c2'] });
    expect(markTutorNotificationsReadForLearners).toHaveBeenCalledWith(A, [L]);
    expect(markTutorNotificationsReadForLearners).not.toHaveBeenCalledWith(B, expect.anything());
  });

  it('a scoped tutor left with NO courses → their link is DELETED and their thread ARCHIVED (read-only history)', async () => {
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    vi.clearAllMocks();
    await put([{ courseId: 'c1', tutorId: A }]); // course 2 removed → B has nothing left
    // B's link is gone. A stays SCOPED {c1}: the canonical form compares against EVERY course the learner is a member of
    // (enrolled + withdrawn), so A does not silently become 'all' and pick up withdrawn course 2 on re-enrolment.
    expect(state.scopes(L)).toEqual({ [A]: ['c1'] });
    expect(archiveThreadForPair).toHaveBeenCalledWith(B, L, expect.anything());
    expect(state.archived).toEqual([[B, L]]);
  });

  it('moving a course to the tutor that already holds the other one collapses back to ONE unscoped link', async () => {
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: B }
    ]);
    vi.clearAllMocks();
    await put([
      { courseId: 'c1', tutorId: A },
      { courseId: 'c2', tutorId: A }
    ]);
    expect(state.scopes(L)).toEqual({ [A]: 'all' });
    expect(archiveThreadForPair).toHaveBeenCalledWith(B, L, expect.anything()); // B now has nothing
  });

  it("a withdrawn course is dropped from OTHER tutors' scope but an unscoped tutor stays unscoped", async () => {
    state.enrol(L, 'c2');
    await put([{ courseId: 'c1', tutorId: A }]);
    expect(state.scopes(L)).toEqual({ [A]: 'all' });
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN);
  });

  it('an unchanged save never touches the links', async () => {
    const before = state.linksOf(L);
    await put([{ courseId: 'c1', tutorId: A }]);
    expect(state.linksOf(L)).toEqual(before);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

// ── audit + side effects ─────────────────────────────────────────────────────────────────────────────────────────
describe('audit events (ids only) and best-effort side effects', () => {
  const desired = [
    { courseId: 'c1', tutorId: A },
    { courseId: 'c2', tutorId: B }
  ];

  it('emits enrolment.added + allocation.scope_changed with ids only (no names, no emails)', async () => {
    await put(desired);
    const calls = vi
      .mocked(recordAudit)
      .mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> });
    expect(calls.map((c) => c.action)).toEqual(expect.arrayContaining(['enrolment.added', 'allocation.scope_changed']));
    const blob = JSON.stringify(calls.map((c) => c.metadata));
    expect(blob).not.toContain('@');
    expect(blob).not.toContain('Name ');
    expect(blob).not.toContain('Tutor');
    const added = calls.find((c) => c.action === 'enrolment.added')!;
    expect(added.metadata).toEqual({ learnerId: L, courseId: 'c2' });
    const scope = calls.filter((c) => c.action === 'allocation.scope_changed').find((c) => c.metadata.tutorId === B)!;
    expect(scope.metadata).toMatchObject({ learnerId: L, tutorId: B, courseIds: ['c2'], linkRemoved: false });
  });

  it('withdrawing emits enrolment.withdrawn; deleting an emptied link records linkRemoved', async () => {
    await put(desired);
    vi.clearAllMocks();
    await put([{ courseId: 'c1', tutorId: A }]);
    const calls = vi
      .mocked(recordAudit)
      .mock.calls.map((c) => c[0] as { action: string; metadata: Record<string, unknown> });
    expect(calls.find((c) => c.action === 'enrolment.withdrawn')!.metadata).toEqual({ learnerId: L, courseId: 'c2' });
    expect(
      calls.some(
        (c) => c.action === 'allocation.scope_changed' && c.metadata.tutorId === B && c.metadata.linkRemoved === true
      )
    ).toBe(true);
  });

  it("the new-course email goes to that course's recipients only (the learner welcome + admins + the course's tutor)", async () => {
    await put(desired);
    expect(getStudentJoinedRecipientEmails).toHaveBeenCalledWith('c2', L);
    expect(getStudentJoinedRecipientEmails).not.toHaveBeenCalledWith('c1', expect.anything());
    const sent = vi.mocked(enqueueTransactionalEmail).mock.calls.map((c) => [c[0], (c[1] as { to: unknown }).to]);
    expect(sent).toContainEqual(['studentCourseWelcome', `${L}@learners.test`]);
    expect(sent).toContainEqual(['teacherStudentJoined', ['admin@org.test', 'tutor-of-course@org.test']]);
  });

  it('every post-commit step FAILING does not fail the request, and the change is saved', async () => {
    vi.mocked(ensureComplianceEnrollmentRecordsForProfiles).mockRejectedValue(new Error('compliance down'));
    vi.mocked(recordAudit).mockRejectedValue(new Error('audit down'));
    vi.mocked(markTutorNotificationsReadForLearners).mockRejectedValue(new Error('notifications down'));
    vi.mocked(enqueueTransactionalEmail).mockRejectedValue(new Error('queue down'));
    state.enrol(L, 'c2'); // so tutor A "loses" c2 → the notification step runs too
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(put(desired)).resolves.toBeDefined();
    spy.mockRestore();
    expect(state.scopes(L)).toEqual({ [A]: ['c1'], [B]: ['c2'] });
  });

  it('a failure INSIDE the transaction rolls EVERYTHING back (enrolment + links) and surfaces the error', async () => {
    state.failOn = 'setTutorScopeForLearnerTx';
    const before = JSON.stringify(state.snapshot());
    await expect(put(desired)).rejects.toThrow(/boom/);
    expect(JSON.stringify(state.snapshot())).toBe(before);
    expect(state.roleOf(L, 'c2')).toBeNull(); // the half-done enrolment was rolled back
    expect(recordAudit).not.toHaveBeenCalled();
    expect(enqueueTransactionalEmail).not.toHaveBeenCalled();
  });
});

// ── course team ──────────────────────────────────────────────────────────────────────────────────────────────────
describe('addTutorToCourseTeam — idempotent, admin only, same-org', () => {
  it('adds an active org tutor, audits once; a repeat is a no-op (added:false, no second audit)', async () => {
    const first = await addTutorToCourseTeam(admin, 'c2', NOTEAM);
    expect(first.added).toBe(true);
    expect(first.teamTutors.map((t) => t.tutorId)).toContain(NOTEAM);
    expect(recordAudit).toHaveBeenCalledTimes(1);

    const again = await addTutorToCourseTeam(admin, 'c2', NOTEAM);
    expect(again.added).toBe(false);
    expect(recordAudit).toHaveBeenCalledTimes(1);
  });

  it('once added, that tutor passes the "on the team" check in Manage courses', async () => {
    expect(
      await code(
        put([
          { courseId: 'c1', tutorId: A },
          { courseId: 'c2', tutorId: NOTEAM }
        ])
      )
    ).toBe(400);
    await addTutorToCourseTeam(admin, 'c2', NOTEAM);
    expect(
      await code(
        put([
          { courseId: 'c1', tutorId: A },
          { courseId: 'c2', tutorId: NOTEAM }
        ])
      )
    ).toBe(0);
  });

  it("another org's course → 404; unknown course → 404; a non-tutor / inactive tutor → 400", async () => {
    expect(await code(addTutorToCourseTeam(admin, 'cX', A))).toBe(404);
    expect(await code(addTutorToCourseTeam(admin, 'nope', A))).toBe(404);
    expect(await code(addTutorToCourseTeam(admin, 'c2', L))).toBe(400);
    expect(await code(addTutorToCourseTeam(admin, 'c2', OFF))).toBe(400);
  });

  it('an audit failure does not fail the add (the team change is already saved)', async () => {
    vi.mocked(recordAudit).mockRejectedValue(new Error('audit down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(addTutorToCourseTeam(admin, 'c2', NOTEAM)).resolves.toMatchObject({ added: true });
    spy.mockRestore();
    expect(state.teams.get('c2')!.has(NOTEAM)).toBe(true);
  });
});

// ── create learner (multi-course) ────────────────────────────────────────────────────────────────────────────────
describe('create learner → the same service (enrolNewLearner / validateNewLearnerEnrolments)', () => {
  const N = 'u-new';
  beforeEach(() => state.addLearner(N, 20));

  it('two courses with two tutors → enrolled in both, A on c1 only, B on c2 only (first tutor = oldest link), NO emails', async () => {
    await enrolNewLearner(
      admin,
      N,
      'n@x.test',
      [
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: B }
      ],
      true
    );
    expect(state.roleOf(N, 'c1')).toBe(ROLE_STUDENT);
    expect(state.roleOf(N, 'c2')).toBe(ROLE_STUDENT);
    expect(state.scopes(N)).toEqual({ [A]: ['c1'], [B]: ['c2'] });
    expect(state.linksOf(N)[0].tutorId).toBe(A);
    expect(enqueueTransactionalEmail).not.toHaveBeenCalled();
    expect(ensureComplianceEnrollmentRecordsForProfiles).toHaveBeenCalledWith(['c1', 'c2'], [N]);
  });

  it('the same tutor on both courses → ONE unscoped link', async () => {
    await enrolNewLearner(
      admin,
      N,
      'n@x.test',
      [
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: A }
      ],
      true
    );
    expect(state.scopes(N)).toEqual({ [A]: 'all' });
    expect(state.linksOf(N)).toHaveLength(1);
  });

  it('the legacy single courseId + tutorId pair keeps its old rule: any active org tutor, team membership not required', async () => {
    await expect(
      validateNewLearnerEnrolments(admin, [{ courseId: 'c2', tutorId: NOTEAM }], false)
    ).resolves.toBeUndefined();
    await expect(
      validateNewLearnerEnrolments(admin, [{ courseId: 'c2', tutorId: NOTEAM }], true)
    ).rejects.toMatchObject({
      statusCode: 400
    });
  });

  it('pre-flight rejects bad input BEFORE any account exists: other-org course 404, draft 400, inactive tutor 400', async () => {
    expect(await code(validateNewLearnerEnrolments(admin, [{ courseId: 'cX', tutorId: A }], true))).toBe(404);
    expect(await code(validateNewLearnerEnrolments(admin, [{ courseId: 'c3', tutorId: A }], true))).toBe(400);
    expect(await code(validateNewLearnerEnrolments(admin, [{ courseId: 'c2', tutorId: OFF }], true))).toBe(400);
    expect(await code(validateNewLearnerEnrolments(manager, [{ courseId: 'c2', tutorId: A }], true))).toBe(403);
  });
});

// ── review-fix regressions ───────────────────────────────────────────────────────────────────────────────────────
describe('REGRESSION — canonical form counts withdrawn courses (a withdrawn course must not leak to another tutor)', () => {
  const X = A;
  const Y = B;
  beforeEach(() => {
    state.enrol(L, 'c2');
    state.links.clear();
    state.link(L, X, ['c1']); // X scoped {course A}
    state.link(L, Y, ['c2']); // Y scoped {course B}
  });

  it("remove course B → Y's link is deleted, X stays SCOPED {c1} (not flipped to unscoped)", async () => {
    await put([{ courseId: 'c1', tutorId: X }]);
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN);
    expect(state.scopes(L)).toEqual({ [X]: ['c1'] });
    expect(state.linksOf(L)[0].scoped).toBe(true);
    expect(state.archived).toEqual([[Y, L]]);
  });

  it('…so X cannot read / mark course B work, now or after course B is re-enrolled with another tutor', async () => {
    const { scopeCoversCourse } = await import('@api/services/caseload/tutor-scope');
    await put([{ courseId: 'c1', tutorId: X }]);
    expect(scopeCoversCourse(new Set(state.scopes(L)[X] as string[]), 'c2')).toBe(false);

    await put([
      { courseId: 'c1', tutorId: X },
      { courseId: 'c2', tutorId: Y }
    ]); // re-add course B, handled by Y
    expect(state.scopes(L)).toEqual({ [X]: ['c1'], [Y]: ['c2'] });
    expect(scopeCoversCourse(new Set(state.scopes(L)[X] as string[]), 'c2')).toBe(false);
    expect(scopeCoversCourse(new Set(state.scopes(L)[Y] as string[]), 'c2')).toBe(true);
  });
});

describe('REGRESSION — an UNCHANGED row never blocks saving (legacy / since-deactivated tutor)', () => {
  it('an unchanged row with an OFF-TEAM tutor passes while another course is added', async () => {
    state.links.clear();
    state.link(L, NOTEAM, 'all'); // legacy unscoped tutor who isn't on c1's team
    await expect(
      put([
        { courseId: 'c1', tutorId: NOTEAM },
        { courseId: 'c2', tutorId: A }
      ])
    ).resolves.toBeDefined();
    expect(state.scopes(L)).toEqual({ [NOTEAM]: ['c1'], [A]: ['c2'] });
  });

  it('an unchanged row with a DEACTIVATED tutor passes while another course is removed', async () => {
    state.enrol(L, 'c2');
    state.links.clear();
    state.link(L, OFF, ['c1']);
    state.link(L, A, ['c2']);
    await expect(put([{ courseId: 'c1', tutorId: OFF }])).resolves.toBeDefined();
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN);
    expect(state.scopes(L)[OFF]).toEqual(['c1']);
  });

  it('…and while another course is ADDED', async () => {
    state.links.clear();
    state.link(L, OFF, 'all');
    await expect(
      put([
        { courseId: 'c1', tutorId: OFF },
        { courseId: 'c2', tutorId: B }
      ])
    ).resolves.toBeDefined();
  });

  it('CHANGING a row to an off-team tutor → 400; to a deactivated tutor → 400 (validation still applies to changes)', async () => {
    const before = JSON.stringify(state.snapshot());
    expect(await code(put([{ courseId: 'c1', tutorId: NOTEAM }]))).toBe(400);
    expect(await code(put([{ courseId: 'c1', tutorId: OFF }]))).toBe(400);
    expect(JSON.stringify(state.snapshot())).toBe(before);
  });

  it('adding a NEW course with an off-team or deactivated tutor is still 400', async () => {
    expect(
      await code(
        put([
          { courseId: 'c1', tutorId: A },
          { courseId: 'c2', tutorId: NOTEAM }
        ])
      )
    ).toBe(400);
    expect(
      await code(
        put([
          { courseId: 'c1', tutorId: A },
          { courseId: 'c2', tutorId: OFF }
        ])
      )
    ).toBe(400);
  });
});

describe('REGRESSION — create learner applies ALL enrolments in ONE transaction', () => {
  const N = 'u-new2';
  beforeEach(() => state.addLearner(N, 21));

  it('the 2nd enrolment fails → NOTHING is applied (no memberships, no links), with a clear "account was created" error', async () => {
    const e = await err(
      enrolNewLearner(
        admin,
        N,
        'n@x.test',
        [
          { courseId: 'c1', tutorId: A },
          { courseId: 'c3', tutorId: A }
        ],
        true
      )
    );
    expect(e.statusCode).toBe(400);
    expect(e.message).toMatch(/account was created/i);
    expect(e.message).toMatch(/courses could not be applied/i);
    expect(e.message).toContain('Course One'); // titles of what was NOT applied
    expect(e.message).toContain('Draft Course');
    expect(e.message).toMatch(/Manage courses/);
    expect(state.roleOf(N, 'c1')).toBeNull(); // the first (valid) enrolment was rolled back with the rest
    expect(state.linksOf(N)).toEqual([]);
    expect(recordAudit).not.toHaveBeenCalled();
    expect(ensureComplianceEnrollmentRecordsForProfiles).not.toHaveBeenCalled();
  });

  it('a mid-transaction crash is also all-or-nothing and reported (500) with the same explanation', async () => {
    state.failOn = 'setTutorScopeForLearnerTx';
    const e = await err(enrolNewLearner(admin, N, 'n@x.test', [{ courseId: 'c1', tutorId: A }], true));
    expect(e.statusCode).toBe(500);
    expect(e.message).toMatch(/account was created/i);
    expect(state.roleOf(N, 'c1')).toBeNull();
  });

  it('success → one allocation.created audit per link created (ids only), first tutor holds the oldest link', async () => {
    await enrolNewLearner(
      admin,
      N,
      'n@x.test',
      [
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: B }
      ],
      true
    );
    const created = vi
      .mocked(recordAudit)
      .mock.calls.map((c) => c[0] as { action: string; entityId: string; metadata: Record<string, unknown> })
      .filter((c) => c.action === 'allocation.created');
    expect(created).toHaveLength(2);
    for (const c of created) expect(Object.keys(c.metadata).sort()).toEqual(['learnerId', 'tutorId']);
    expect(created.every((c) => state.links.has(c.entityId))).toBe(true);
    expect(state.linksOf(N)[0].tutorId).toBe(A);
  });

  it('a brand-new learner triggers no "tutor lost" notification clean-up', async () => {
    await enrolNewLearner(
      admin,
      N,
      'n@x.test',
      [
        { courseId: 'c1', tutorId: A },
        { courseId: 'c2', tutorId: B }
      ],
      true
    );
    expect(markTutorNotificationsReadForLearners).not.toHaveBeenCalled();
  });
});

describe('REGRESSION — a link narrowed down to only WITHDRAWN courses is deleted (and its thread archived)', () => {
  it('unscoped A; enrolled {c1} + withdrawn {c2}; c1 handed to B → A would keep only {c2} → A deleted, thread archived', async () => {
    state.enrol(L, 'c2', ROLE_WITHDRAWN);
    // A is the learner's unscoped tutor (beforeEach); the learner is enrolled in c1, withdrawn from c2.
    expect(state.scopes(L)).toEqual({ [A]: 'all' });
    await put([{ courseId: 'c1', tutorId: B }]);
    expect(state.scopes(L)).toEqual({ [B]: ['c1'] }); // B holds c1; A's link is gone (it covered nothing active)
    expect(state.links.size).toBe(1);
    expect(archiveThreadForPair).toHaveBeenCalledWith(A, L, expect.anything());
    expect(state.archived).toEqual([[A, L]]);
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN); // the withdrawn membership itself is untouched
  });

  it('plain case still holds: a tutor scoped {c2} loses the link when c2 is removed', async () => {
    state.enrol(L, 'c2');
    state.links.clear();
    state.link(L, A, ['c1']);
    state.link(L, B, ['c2']);
    await put([{ courseId: 'c1', tutorId: A }]);
    expect(state.roleOf(L, 'c2')).toBe(ROLE_WITHDRAWN);
    expect(state.scopes(L)).toEqual({ [A]: ['c1'] });
    expect(state.archived).toEqual([[B, L]]);
  });

  it('a tutor narrowed to {an ENROLLED course + a withdrawn one} keeps the link (it still covers something active)', async () => {
    state.enrol(L, 'c2', ROLE_WITHDRAWN);
    state.enrol(L, 'c3x');
    state.addCourse('c3x', 'Course Three');
    state.addTutor('tutor-C', 'Cy Tutor', { teams: ['c1', 'c3x'] });
    state.links.clear();
    state.link(L, A, 'all');
    await put([
      { courseId: 'c1', tutorId: 'tutor-C' },
      { courseId: 'c3x', tutorId: A }
    ]);
    expect(state.scopes(L)[A]).toEqual(expect.arrayContaining(['c3x']));
    expect(state.archived).toEqual([]);
  });
});
