import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';
import { fake } from './_support/allocation-fake';

// Manage-courses — PER-COURSE tutor scope, the "views" half of the matrix (the guard/service half is
// allocation-course-scope.test.ts). Same fixture: learner L in c1 + c2; tutor A scoped {c1}, B scoped {c2},
// U unscoped, X no link (plus E = scoped to NOTHING). Surfaces: caseload queue + learner detail, pipeline
// programmes, progression list + detail, and the notification-centre name gate. DB is never touched.

vi.mock('@cio/db/queries/allocation', async () => (await import('./_support/allocation-fake')).makeAllocationModule());

const DATA = vi.hoisted(() => {
  const sub = (id: string, courseId: string, lessonId: string, submittedAt: string) => ({
    id,
    learnerId: 'u-L',
    courseId,
    courseTitle: `Course ${courseId}`,
    lessonId,
    unitTitle: `Unit ${lessonId}`,
    version: 1,
    files: [],
    feedbackFiles: [],
    assessmentKey: null,
    submissionType: 'final',
    status: 'submitted',
    submittedAt,
    result: null,
    resultKind: null,
    feedback: null
  });
  return {
    subs: [sub('s1', 'c1', 'lessonC1', '2026-08-01T09:00:00Z'), sub('s2', 'c2', 'lessonC2', '2026-08-02T09:00:00Z')],
    enrolments: [
      { learnerId: 'u-L', courseId: 'c1', title: 'Course c1', enrolledAt: '2026-01-01T00:00:00Z' },
      { learnerId: 'u-L', courseId: 'c2', title: 'Course c2', enrolledAt: '2026-02-01T00:00:00Z' }
    ]
  };
});

vi.mock('@cio/db/queries/coursework', () => ({
  getSubmissionsWithContextForLearners: vi.fn(async (ids: string[]) =>
    DATA.subs.filter((s) => ids.includes(s.learnerId))
  ),
  getSubmissionStatusRowsForLearners: vi.fn(async (ids: string[]) =>
    DATA.subs.filter((s) => ids.includes(s.learnerId))
  ),
  getAssessmentItemsByLesson: vi.fn(async () => new Map()),
  getSubmissionByFileKey: vi.fn(),
  getSubmissionByFeedbackFileKey: vi.fn()
}));
vi.mock('@cio/db/queries/caseload', () => ({
  // The UNSCOPED course read (what a tutor with no scoped link has always used).
  getCoursesForLearners: vi.fn(async (ids: string[]) =>
    ids.length === 0
      ? []
      : [
          { courseId: 'c2', title: 'Course c2', learners: 1 },
          { courseId: 'c1', title: 'Course c1', learners: 1 }
        ]
  ),
  getEnrolmentsForLearners: vi.fn(async (ids: string[]) => DATA.enrolments.filter((e) => ids.includes(e.learnerId))),
  getLessonIdsForCourses: vi.fn(async () => []),
  getProfileStatusForIds: vi.fn(async () => new Map()),
  getUnitTimeForLearners: vi.fn(async () => [])
}));
vi.mock('@cio/db/queries/analytics', () => ({ getLastSeenForUserIds: vi.fn(async () => new Map()) }));
vi.mock('@cio/db/queries/auth', () => ({
  getProfileById: vi.fn(async () => ({ id: 'u-L', fullname: 'Lea Learner', email: 'l@x.test' }))
}));
vi.mock('@cio/db/queries/comms', () => ({
  getProfileNamesByIds: vi.fn(async (ids: string[]) =>
    ids.map((id) => ({ id, name: id === 'u-L' ? 'Lea Learner' : id }))
  ),
  listNotificationsForUser: vi.fn(async () => []),
  countUnreadNotifications: vi.fn(async () => 0),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  getLessonLinkTargets: vi.fn(
    async () =>
      new Map([
        ['lessonC1', { courseId: 'c1', title: 'Unit one' }],
        ['lessonC2', { courseId: 'c2', title: 'Unit two' }]
      ])
  ),
  getThreadsByIds: vi.fn(async () => [])
}));
// progression
vi.mock('@cio/db/queries/dash', () => ({ listOrgLearners: vi.fn(async () => []) }));
vi.mock('@cio/db/queries/progress', () => ({
  computeLearnerCourseProgress: vi.fn(async () => ({ passed: 0, total: 0 }))
}));
vi.mock('@cio/db/queries/gating', () => ({ getOrderedUnitsForCourse: vi.fn(async () => []) }));
vi.mock('@cio/db/queries/reports', () => ({
  getCourseProgressReport: vi.fn(async () => ({ rows: [] })),
  getLatestMarkedResultsForCourse: vi.fn(async () => [])
}));

import { getCaseloadLearnerDetail, getTutorCaseload, getTutorPipeline } from '@api/services/caseload/caseload';
import { getProgression, getProgressionDetail } from '@api/services/progression/progression';
import { getNotificationCentre } from '@api/services/comms/notification-centre';
import { getCoursesForLearners, getEnrolmentsForLearners } from '@cio/db/queries/caseload';
import { getLessonLinkTargets, getThreadsByIds, listNotificationsForUser } from '@cio/db/queries/comms';

const ORG = 'org-1';
const mk = (userId: string, role: string): Actor =>
  ({ authenticated: true, userId, role, status: 'ACTIVE', orgId: ORG }) as Actor;
const tutorA = mk('u-A', 'TUTOR');
const tutorB = mk('u-B', 'TUTOR');
const tutorU = mk('u-U', 'TUTOR');
const tutorX = mk('u-X', 'TUTOR');
const tutorE = mk('u-E', 'TUTOR'); // scoped link with NO course
const admin = mk('u-admin', 'ADMIN');

async function code(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 0;
  } catch (e) {
    return (e as { statusCode?: number })?.statusCode ?? -1;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
  fake.enrol('u-L', 'c1', 'c2');
  fake.names.set('u-L', 'Lea Learner');
  fake.link('u-A', 'u-L', new Set(['c1']));
  fake.link('u-B', 'u-L', new Set(['c2']));
  fake.link('u-U', 'u-L', 'all');
  fake.link('u-E', 'u-L', new Set());
});

// ── Caseload ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe('caseload queue (getTutorCaseload)', () => {
  const courseIds = async (a: Actor) => {
    const cl = await getTutorCaseload(a);
    return {
      learners: cl.learners.map((l) => l.learnerId),
      courses: cl.learners.flatMap((l) => l.courses.map((c) => c.courseId)).sort(),
      awaiting: cl.awaiting.map((x) => x.courseId).sort()
    };
  };

  it('A sees only c1 work; B only c2; U both; X nothing', async () => {
    expect(await courseIds(tutorA)).toEqual({ learners: ['u-L'], courses: ['c1'], awaiting: ['c1'] });
    expect(await courseIds(tutorB)).toEqual({ learners: ['u-L'], courses: ['c2'], awaiting: ['c2'] });
    expect(await courseIds(tutorU)).toEqual({ learners: ['u-L'], courses: ['c1', 'c2'], awaiting: ['c1', 'c2'] });
    expect(await courseIds(tutorX)).toEqual({ learners: [], courses: [], awaiting: [] });
  });

  it('a link scoped to NO course drops the learner from the roster entirely (fails closed)', async () => {
    expect(await courseIds(tutorE)).toEqual({ learners: [], courses: [], awaiting: [] });
  });

  it("the awaiting-marking queue of A never contains B's course-2 submission", async () => {
    const cl = await getTutorCaseload(tutorA);
    expect(cl.awaiting.map((a) => a.submissionId)).toEqual(['s1']);
  });

  it('admin caseload is org-wide and not narrowed', async () => {
    const cl = await getTutorCaseload(admin);
    expect(cl.awaiting.map((a) => a.submissionId).sort()).toEqual(['s1', 's2']);
  });
});

describe('caseload learner detail (getCaseloadLearnerDetail)', () => {
  const detailCourses = async (a: Actor) =>
    (await getCaseloadLearnerDetail(a, 'u-L')).courses.map((c) => c.courseId).sort();

  it('A → c1 only; B → c2 only; U → both; admin → both', async () => {
    expect(await detailCourses(tutorA)).toEqual(['c1']);
    expect(await detailCourses(tutorB)).toEqual(['c2']);
    expect(await detailCourses(tutorU)).toEqual(['c1', 'c2']);
    expect(await detailCourses(admin)).toEqual(['c1', 'c2']);
  });

  it('X (no link) → 403; E (scoped to no course) → 403 — the same refusal, no hint that the learner exists', async () => {
    expect(await code(getCaseloadLearnerDetail(tutorX, 'u-L'))).toBe(403);
    expect(await code(getCaseloadLearnerDetail(tutorE, 'u-L'))).toBe(403);
  });

  it('a tutor cannot read a learner they are not linked to (URL tamper)', async () => {
    expect(await code(getCaseloadLearnerDetail(tutorA, 'u-someone-else'))).toBe(403);
  });
});

describe('pipeline programmes (getTutorPipeline)', () => {
  const programmes = async (a: Actor) => (await getTutorPipeline(a)).programmes.map((p) => p.courseId).sort();

  it('A → [c1]; B → [c2]; X → []', async () => {
    expect(await programmes(tutorA)).toEqual(['c1']);
    expect(await programmes(tutorB)).toEqual(['c2']);
    expect(await programmes(tutorX)).toEqual([]);
  });

  it('the stats only count in-scope work', async () => {
    expect((await getTutorPipeline(tutorA)).stats.awaitingMarking).toBe(1);
    expect((await getTutorPipeline(tutorU)).stats.awaitingMarking).toBe(2);
  });

  it('PARITY: an unscoped tutor uses the original course read (getCoursesForLearners) and its exact output', async () => {
    const p = await getTutorPipeline(tutorU);
    expect(vi.mocked(getCoursesForLearners)).toHaveBeenCalledWith(['u-L']);
    expect(vi.mocked(getEnrolmentsForLearners)).not.toHaveBeenCalled(); // the scoped path was never taken
    expect(p.programmes.map((x) => x.courseId)).toEqual(['c2', 'c1']); // order exactly as the unscoped read returned
  });
});

// ── Progression ──────────────────────────────────────────────────────────────────────────────────────────────────
describe('progression list (getProgression)', () => {
  it('A → dropdown [c1], start date = the c1 enrolment; B → [c2], start date = the c2 enrolment', async () => {
    const a = await getProgression(tutorA);
    expect(a.courses.map((c) => c.courseId)).toEqual(['c1']);
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0].startDate).toBe('2026-01-01T00:00:00Z');

    const b = await getProgression(tutorB);
    expect(b.courses.map((c) => c.courseId)).toEqual(['c2']);
    expect(b.rows[0].startDate).toBe('2026-02-01T00:00:00Z');
  });

  it('filtering by a course outside the tutor scope yields no rows', async () => {
    expect((await getProgression(tutorA, 'c2')).rows).toEqual([]);
    expect((await getProgression(tutorB, 'c1')).rows).toEqual([]);
    expect((await getProgression(tutorA, 'c1')).rows).toHaveLength(1);
  });

  it('U sees both courses and the earliest start; X and E see no learners', async () => {
    const u = await getProgression(tutorU);
    expect(u.courses.map((c) => c.courseId).sort()).toEqual(['c1', 'c2']);
    expect(u.rows[0].startDate).toBe('2026-01-01T00:00:00Z');
    expect((await getProgression(tutorX)).rows).toEqual([]);
    expect((await getProgression(tutorE)).rows).toEqual([]);
  });

  it('PARITY: an unscoped tutor gets the unscoped course list verbatim', async () => {
    const u = await getProgression(tutorU);
    expect(vi.mocked(getCoursesForLearners)).toHaveBeenCalled();
    expect(u.courses.map((c) => c.courseId)).toEqual(['c2', 'c1']);
  });
});

describe('progression detail (getProgressionDetail)', () => {
  const courses = async (a: Actor) => (await getProgressionDetail(a, 'u-L')).courses.map((c) => c.courseId).sort();

  it('A → c1; B → c2; U → both; admin → both', async () => {
    expect(await courses(tutorA)).toEqual(['c1']);
    expect(await courses(tutorB)).toEqual(['c2']);
    expect(await courses(tutorU)).toEqual(['c1', 'c2']);
    expect(await courses(admin)).toEqual(['c1', 'c2']);
  });

  it('X → 403 (not in caseload); E (scoped to nothing) → 403', async () => {
    expect(await code(getProgressionDetail(tutorX, 'u-L'))).toBe(403);
    expect(await code(getProgressionDetail(tutorE, 'u-L'))).toBe(403);
  });
});

// ── Notification centre name gate ────────────────────────────────────────────────────────────────────────────────
describe('notification centre — a submission notification names the learner only when its COURSE is in scope', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'n1',
    userId: 'u-A',
    type: 'submission.created',
    entityType: 'lesson',
    entityId: 'lessonC1',
    actorId: 'u-L',
    variant: 'final',
    createdAt: '2026-08-18T10:00:00Z',
    readAt: null,
    ...over
  });
  const first = async (actor: Actor, over: Record<string, unknown>) => {
    vi.mocked(listNotificationsForUser).mockResolvedValue([
      row({ userId: actor.authenticated ? actor.userId : '', ...over })
    ] as never);
    return (await getNotificationCentre(actor)).items[0];
  };

  it('A: course-1 submission → named + deep-linked; course-2 submission → generic text, no name, no learner link', async () => {
    const named = await first(tutorA, { entityId: 'lessonC1' });
    expect(named.subject).toBe('Lea Learner submitted Unit one (Final)');
    expect(named.link).toBe('/caseload/u-L#unit-lessonC1');

    const hidden = await first(tutorA, { entityId: 'lessonC2' });
    expect(hidden.subject).toBe('New coursework submitted — Unit two');
    expect(hidden.link).toBe('/caseload');
    expect(JSON.stringify(hidden)).not.toContain('Lea');
  });

  it('B is the mirror image; U (unscoped) is named on both courses', async () => {
    expect((await first(tutorB, { entityId: 'lessonC2' })).subject).toContain('Lea Learner');
    expect((await first(tutorB, { entityId: 'lessonC1' })).subject).not.toContain('Lea');
    expect((await first(tutorU, { entityId: 'lessonC1' })).subject).toContain('Lea Learner');
    expect((await first(tutorU, { entityId: 'lessonC2' })).subject).toContain('Lea Learner');
  });

  it('a link scoped to nothing is never named; admin is always named', async () => {
    expect((await first(tutorE, { entityId: 'lessonC1' })).subject).not.toContain('Lea');
    expect((await first(admin, { entityId: 'lessonC2' })).subject).toContain('Lea Learner');
  });

  it('a dangling lesson (no course known) fails closed for a scoped tutor', async () => {
    vi.mocked(getLessonLinkTargets).mockResolvedValue(new Map());
    expect((await first(tutorA, { entityId: 'gone' })).subject).not.toContain('Lea');
  });

  it('MESSAGE notifications ignore course scope (messaging stays any-link): A is told who wrote, even about c2', async () => {
    vi.mocked(getThreadsByIds).mockResolvedValue([{ id: 'th1', tutorId: 'u-A', learnerId: 'u-L' }] as never);
    const msg = await first(tutorA, {
      type: 'message.received',
      entityType: 'message_thread',
      entityId: 'th1',
      actorId: null
    });
    expect(msg.subject).toBe('New message from Lea Learner');
    expect(msg.link).toBe('/messages/th1');
  });

  it('a message from a learner the tutor has NO link with is still anonymised (any-link gate unchanged)', async () => {
    vi.mocked(getThreadsByIds).mockResolvedValue([{ id: 'th9', tutorId: 'u-X', learnerId: 'u-L' }] as never);
    const msg = await first(tutorX, {
      type: 'message.received',
      entityType: 'message_thread',
      entityId: 'th9',
      actorId: null
    });
    expect(msg.subject).toBe('New message');
  });
});
