import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Actor } from '@cio/db/actor';
import type { AuthSession } from '@api/types/auth';
import { fake } from './_support/allocation-fake';

// Manage-courses — PER-COURSE tutor scope (docs/ACCESS.md §8). One learner (L) is enrolled in TWO courses (c1, c2):
//   tutor A  — link SCOPED to {c1}        tutor B — link SCOPED to {c2}
//   tutor U  — link UNSCOPED ('all')      tutor X — NO link at all
// For every course-specific surface the REAL guard/service code runs against an in-memory allocation fake that
// implements the documented rule, and each tutor must reach exactly their own course(s):
//   A: c1 only · B: c2 only · U: both · X: neither.
// Messaging / identity stays "any link" (A, B, U yes; X no). The "views" surfaces (caseload, progression,
// notification centre) are in allocation-course-scope-views.test.ts. DB is never touched (all queries mocked).

vi.mock('@cio/db/queries/allocation', async () => (await import('./_support/allocation-fake')).makeAllocationModule());

// ── coursework data: one submission per course ───────────────────────────────────────────────────────────────────
const SUBS = vi.hoisted(() => {
  const mk = (id: string, courseId: string) => ({
    id,
    learnerId: 'u-L',
    courseId,
    lessonId: 'l1',
    assessmentKey: 'wb1',
    version: 1,
    files: [{ key: `coursework/${courseId}/u-L/l1/1/n-a.docx`, name: 'a.docx' }],
    status: 'submitted',
    submittedAt: '2026-08-17T09:00:00Z'
  });
  return { S1: mk('S1', 'c1'), S2: mk('S2', 'c2') };
});
const FEEDBACK_KEY = {
  c1: 'coursework-feedback/c1/u-L/l1/wb1/1/n-f.docx',
  c2: 'coursework-feedback/c2/u-L/l1/wb1/1/n-f.docx'
};

vi.mock('@cio/db/queries/coursework', () => ({
  getSubmissionById: vi.fn(async (id: string) => (SUBS as Record<string, unknown>)[id] ?? null),
  getSubmissionByFileKey: vi.fn(
    async (key: string) => Object.values(SUBS).find((s) => s.files.some((f) => f.key === key)) ?? null
  ),
  getSubmissionByFeedbackFileKey: vi.fn(async (key: string) =>
    key === FEEDBACK_KEY.c1 ? SUBS.S1 : key === FEEDBACK_KEY.c2 ? SUBS.S2 : null
  ),
  getResultForSubmission: vi.fn(async () => null),
  getLatestSubmissionResultState: vi.fn(async () => ({ version: 1, result: null })),
  recordCourseworkResult: vi.fn(async () => ({ id: 'r1', result: 'PASS' }))
}));
vi.mock('@cio/db/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cio/db/audit')>()),
  recordAudit: vi.fn()
}));
vi.mock('@cio/db/drizzle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cio/db/drizzle')>()),
  runInTransaction: (fn: (tx: unknown) => unknown) => fn({})
}));
vi.mock('@cio/db/queries/completion', () => ({ recordCompletionIfComplete: vi.fn(async () => null) }));
vi.mock('@api/services/gating/unlock', () => ({ getUnitsUnlockedByPass: vi.fn(async () => []) }));
vi.mock('@api/services/comms/notify', () => ({ emitNotification: vi.fn(async () => undefined) }));
vi.mock('@cio/core/config/storage', () => ({ getStorageConfig: () => ({ presignDownloadExpiresSeconds: 60 }) }));
vi.mock('@cio/core/utils/s3', () => ({
  generateDocumentUploadPresignedUrl: vi.fn(async () => 'https://upload.test/x'),
  generateDocumentDownloadPresignedUrls: vi.fn(async () => ({})),
  generateVideoDownloadPresignedUrls: vi.fn(async () => ({ 'rec/k.webm': 'https://signed.test/k' })),
  generateVideoUploadPresignedUrl: vi.fn()
}));
// notifyCourseworkSubmitted (REAL) → recipients are read off the mocked emitNotification call.
vi.mock('@cio/db/queries/course', () => ({
  getCourseWithOrgData: vi.fn(async () => ({ courseTitle: 'C', orgName: 'O', orgAvatarUrl: null, orgTheme: null })),
  getCourseById: vi.fn(async () => [{ id: 'c1', isPublished: true, status: 'ACTIVE' }])
}));
vi.mock('@cio/db/queries/lesson', () => ({
  getLessonById: vi.fn(async (id: string) => ({ id, title: 'Unit', courseId: 'c1' })),
  getMaterialKeyLessonMap: vi.fn(async () => new Map())
}));
vi.mock('@cio/db/queries/auth', () => ({ getProfileById: vi.fn(async () => ({ email: 'l@x.test' })) }));
vi.mock('@cio/db/queries/course/people', () => ({
  getProfileByGroupMemberId: vi.fn(async () => ({ id: 'u-L' })),
  getCourseAdminTeachers: vi.fn(async () => [{ email: 'admin@x.test' }])
}));
// video recording
vi.mock('@cio/db/queries/submission', () => ({
  // id "sub-<courseId>" → an exercise submission of that course, submitted by learner L (group member gm-L)
  getSubmissionById: vi.fn(async (id: string) => ({
    id,
    courseId: id.replace('sub-', ''),
    exerciseId: 'ex1',
    submittedBy: 'gm-L'
  })),
  getQuestionAnswersBySubmissionId: vi.fn(async () => [
    { questionId: 1, answerData: { type: 'VIDEO_RECORDING', storageKey: 'rec/k.webm', assetId: 'a1' } }
  ])
}));
vi.mock('@cio/db/queries/assets', () => ({ createAsset: vi.fn(), getAssetById: vi.fn(), updateAsset: vi.fn() }));
vi.mock('@cio/db/queries/exercise', () => ({ getExerciseWithRelationsOptimized: vi.fn() }));
vi.mock('@cio/db/queries/tag', () => ({ getCourseOrganizationId: vi.fn() }));
// attendance router + shared guard plumbing
vi.mock('@api/middlewares/auth', () => ({
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next()
}));
vi.mock('@api/middlewares/course-member', () => ({
  courseMemberMiddleware: async (_c: unknown, next: () => Promise<void>) => next()
}));
vi.mock('@api/services/attendance', () => ({ upsertAttendanceService: vi.fn(async (d: unknown) => d) }));
vi.mock('@cio/db/queries/reports', () => ({
  getCourseOrgId: vi.fn(async () => 'org-1'),
  listEnrolledLearnersWithName: vi.fn()
}));
vi.mock('@cio/db/queries/group', () => ({
  getGroupMemberIdByCourseAndProfile: vi.fn(async (_course: string, profileId: string) =>
    profileId === 'u-L' ? 'gm-L' : null
  ),
  isCourseGroupMember: vi.fn(async () => true)
}));
vi.mock('@cio/db/queries/course/compliance', () => ({}));

import { assertCourseworkDownloadAccess, canReadCoursework, isAllocatedTutor } from '@api/middlewares/guards';
import { canReadLearnerProgress } from '@api/middlewares/guards/ownership';
import { clearCourseOrgCache } from '@api/middlewares/guards/org-binding';
import { presignFeedbackUploads } from '@api/services/coursework/coursework';
import { recordResult } from '@api/services/coursework/marking';
import { notifyCourseworkSubmitted } from '@api/services/coursework/notifications';
import { assertCourseComplianceHistoryAccess } from '@api/services/course/compliance';
import { getVideoRecordingPlaybackUrl } from '@api/services/exercise/video-recording';
import { getStudentJoinedRecipientEmails } from '@api/services/course/join-recipients';
import { attendanceRouter } from '@api/routes/course/attendance';
import { emitNotification } from '@api/services/comms/notify';
import {
  isTutorAllocatedToLearner,
  listAllocatedLearnerIdsForCourse,
  listTutorsForLearner
} from '@cio/db/queries/allocation';

const ORG = 'org-1';
const mk = (userId: string, role: string): Actor =>
  ({ authenticated: true, userId, role, status: 'ACTIVE', orgId: ORG }) as Actor;
const tutorA = mk('u-A', 'TUTOR');
const tutorB = mk('u-B', 'TUTOR');
const tutorU = mk('u-U', 'TUTOR');
const tutorX = mk('u-X', 'TUTOR');
const admin = mk('u-admin', 'ADMIN');
const manager = mk('u-mgr', 'MANAGER');
const learner = mk('u-L', 'LEARNER');
const otherLearner = mk('u-M', 'LEARNER');

type Tutor = 'A' | 'B' | 'U' | 'X';
const TUTORS: Record<Tutor, Actor> = { A: tutorA, B: tutorB, U: tutorU, X: tutorX };
/** Expected reach per tutor: [c1, c2]. */
const EXPECT: Record<Tutor, [boolean, boolean]> = {
  A: [true, false],
  B: [false, true],
  U: [true, true],
  X: [false, false]
};
const COURSES = ['c1', 'c2'] as const;
const SUB_OF = { c1: 'S1', c2: 'S2' } as const;

/** Run a promise → 0 when it resolved, else the AppError status code. */
async function code(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 0;
  } catch (e) {
    return (e as { statusCode?: number })?.statusCode ?? -1;
  }
}
const allowed = async (p: Promise<unknown>) => (await code(p)) === 0;

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
  fake.enrol('u-L', 'c1', 'c2');
  fake.link('u-A', 'u-L', new Set(['c1']));
  fake.link('u-B', 'u-L', new Set(['c2']));
  fake.link('u-U', 'u-L', 'all');
  // tutor X: deliberately no link
  clearCourseOrgCache();
});

/** One row per surface: can THIS tutor reach THIS course through it? */
const SURFACES: Record<string, (actor: Actor, course: 'c1' | 'c2') => Promise<boolean>> = {
  'coursework read (canReadCoursework)': (a, c) => canReadCoursework(a, { learnerId: 'u-L', courseId: c }),
  'learner progress read (canReadLearnerProgress)': (a, c) => canReadLearnerProgress(a, 'u-L', c),
  'coursework file download': (a, c) =>
    allowed(assertCourseworkDownloadAccess(a, [`coursework/${c}/u-L/l1/1/n-a.docx`])),
  'tutor feedback file download': (a, c) => allowed(assertCourseworkDownloadAccess(a, [FEEDBACK_KEY[c]])),
  'marking (recordResult)': (a, c) => allowed(recordResult(a, SUB_OF[c], { result: 'PASS', feedback: 'ok' } as never)),
  'feedback upload (presignFeedbackUploads)': (a, c) =>
    allowed(
      presignFeedbackUploads(a, SUB_OF[c], [
        {
          fileName: 'f.docx',
          fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        }
      ])
    ),
  'compliance history': (a, c) =>
    allowed(assertCourseComplianceHistoryAccess(a.authenticated ? a.userId : '', 'u-L', a, c)),
  'video recording playback': (a, c) =>
    allowed(getVideoRecordingPlaybackUrl(c, 'ex1', `sub-${c}`, 1, a.authenticated ? a.userId : '', a))
};

describe('per-course scope matrix — tutor × course × surface', () => {
  for (const [surface, can] of Object.entries(SURFACES)) {
    describe(surface, () => {
      for (const t of Object.keys(TUTORS) as Tutor[]) {
        COURSES.forEach((course, i) => {
          const want = EXPECT[t][i];
          it(`tutor ${t} on ${course} → ${want ? 'allowed' : 'DENIED'}`, async () => {
            expect(await can(TUTORS[t], course)).toBe(want);
          });
        });
      }
    });
  }

  it('the submission-bound surfaces refuse with 403 (not a leak, not a 404) for an out-of-scope tutor', async () => {
    expect(await code(recordResult(tutorA, 'S2', { result: 'PASS', feedback: 'x' } as never))).toBe(403);
    expect(
      await code(presignFeedbackUploads(tutorB, 'S1', [{ fileName: 'f.docx', fileType: 'application/pdf' }]))
    ).toBe(403);
    expect(await code(assertCourseworkDownloadAccess(tutorA, [SUBS.S2.files[0].key]))).toBe(403);
    expect(await code(assertCourseComplianceHistoryAccess('u-A', 'u-L', tutorA, 'c2'))).toBe(403);
  });

  it('one out-of-scope key fails the whole download request (all-or-nothing)', async () => {
    // A may read c1 but not c2 → asking for both is refused.
    expect(await code(assertCourseworkDownloadAccess(tutorA, [SUBS.S1.files[0].key, SUBS.S2.files[0].key]))).toBe(403);
    expect(await code(assertCourseworkDownloadAccess(tutorA, [SUBS.S1.files[0].key]))).toBe(0);
    expect(await code(assertCourseworkDownloadAccess(tutorU, [SUBS.S1.files[0].key, SUBS.S2.files[0].key]))).toBe(0);
  });

  it('a scoped link with NO courses reaches nothing (fails closed), yet still counts as "a link" for messaging', async () => {
    fake.link('u-A', 'u-L', new Set());
    for (const c of COURSES) {
      expect(await canReadCoursework(tutorA, { learnerId: 'u-L', courseId: c })).toBe(false);
    }
    expect(await isAllocatedTutor(tutorA, 'u-L')).toBe(true); // any-link (messaging/identity)
  });

  it('admin and the learner themselves are never narrowed by tutor scope; manager and other learners never read', async () => {
    for (const c of COURSES) {
      expect(await canReadCoursework(admin, { learnerId: 'u-L', courseId: c })).toBe(true);
      expect(await canReadCoursework(learner, { learnerId: 'u-L', courseId: c })).toBe(true);
      expect(await canReadCoursework(manager, { learnerId: 'u-L', courseId: c })).toBe(false);
      expect(await canReadCoursework(otherLearner, { learnerId: 'u-L', courseId: c })).toBe(false);
    }
  });
});

describe('messaging / identity stays ANY-link (course-less isAllocatedTutor)', () => {
  it('A, B and U (any link) → true; X (no link) → false', async () => {
    expect(await isAllocatedTutor(tutorA, 'u-L')).toBe(true);
    expect(await isAllocatedTutor(tutorB, 'u-L')).toBe(true);
    expect(await isAllocatedTutor(tutorU, 'u-L')).toBe(true);
    expect(await isAllocatedTutor(tutorX, 'u-L')).toBe(false);
  });

  it('the course-less form never passes a course to the db read (so it cannot be narrowed by accident)', async () => {
    await isAllocatedTutor(tutorA, 'u-L');
    expect(vi.mocked(isTutorAllocatedToLearner)).toHaveBeenCalledWith('u-A', 'u-L');
    await isAllocatedTutor(tutorA, 'u-L', 'c1');
    expect(vi.mocked(isTutorAllocatedToLearner)).toHaveBeenLastCalledWith('u-A', 'u-L', 'c1');
  });
});

describe('course roster for a course (visibleLearnerIdsForCourse source)', () => {
  it('listAllocatedLearnerIdsForCourse is scope-aware: A sees L on c1 only, B on c2 only, U on both, X never', async () => {
    expect(await listAllocatedLearnerIdsForCourse('u-A', 'c1')).toEqual(['u-L']);
    expect(await listAllocatedLearnerIdsForCourse('u-A', 'c2')).toEqual([]);
    expect(await listAllocatedLearnerIdsForCourse('u-B', 'c1')).toEqual([]);
    expect(await listAllocatedLearnerIdsForCourse('u-B', 'c2')).toEqual(['u-L']);
    expect(await listAllocatedLearnerIdsForCourse('u-U', 'c1')).toEqual(['u-L']);
    expect(await listAllocatedLearnerIdsForCourse('u-U', 'c2')).toEqual(['u-L']);
    expect(await listAllocatedLearnerIdsForCourse('u-X', 'c1')).toEqual([]);
  });
});

// ── attendance (route) ───────────────────────────────────────────────────────────────────────────────────────────
describe('attendance POST — a tutor needs a link that covers the PATH course', () => {
  const ACTORS: Record<string, Actor> = { A: tutorA, B: tutorB, U: tutorU, X: tutorX, admin };
  const app = new Hono<AuthSession>()
    .use('*', async (c, next) => {
      c.set('actor', ACTORS[c.req.header('x-test-actor') ?? 'X']);
      c.set('user', { id: 'u-x' } as never);
      await next();
    })
    .route('/course/:courseId/attendance', attendanceRouter as unknown as Hono);

  const post = (actor: string, course: string) =>
    app.request(`/course/${course}/attendance`, {
      method: 'POST',
      headers: { 'x-test-actor': actor, 'content-type': 'application/json' },
      body: JSON.stringify({ courseId: course, lessonId: 'l1', studentId: 'gm-L', isPresent: true })
    });

  let currentCourse = 'c1';
  beforeEach(async () => {
    const { getLessonById } = await import('@cio/db/queries/lesson');
    // the lesson belongs to whichever course the request targets
    vi.mocked(getLessonById).mockImplementation((async () => ({
      id: 'l1',
      title: 'Unit',
      courseId: currentCourse
    })) as never);
  });

  for (const t of ['A', 'B', 'U', 'X'] as Tutor[]) {
    COURSES.forEach((course, i) => {
      const want = EXPECT[t][i];
      it(`tutor ${t} on ${course} → ${want ? '201' : '403'}`, async () => {
        currentCourse = course;
        expect((await post(t, course)).status).toBe(want ? 201 : 403);
      });
    });
  }

  it('admin → 201 on either course', async () => {
    for (const course of COURSES) {
      currentCourse = course;
      expect((await post('admin', course)).status).toBe(201);
    }
  });

  it('the allocation check receives the PATH course', async () => {
    currentCourse = 'c2';
    await post('B', 'c2');
    expect(vi.mocked(isTutorAllocatedToLearner)).toHaveBeenCalledWith('u-B', 'u-L', 'c2');
  });
});

// ── notification recipients ──────────────────────────────────────────────────────────────────────────────────────
describe('notification recipients are per COURSE (listTutorsForLearner(learner, course))', () => {
  it('c1 → A + U (never B); c2 → B + U (never A); no course → every linked tutor', async () => {
    expect((await listTutorsForLearner('u-L', 'c1')).map((t) => t.tutorId)).toEqual(['u-A', 'u-U']);
    expect((await listTutorsForLearner('u-L', 'c2')).map((t) => t.tutorId)).toEqual(['u-B', 'u-U']);
    expect((await listTutorsForLearner('u-L')).map((t) => t.tutorId)).toEqual(['u-A', 'u-B', 'u-U']);
  });

  it('a coursework submission on c2 notifies B + U only — A (scoped to c1) is not told', async () => {
    await notifyCourseworkSubmitted({ learnerId: 'u-L', courseId: 'c2', lessonId: 'l1' });
    const call = vi.mocked(emitNotification).mock.calls[0]?.[0] as { recipients: { userId: string }[] };
    expect(call.recipients.map((r) => r.userId)).toEqual(['u-B', 'u-U']);
  });

  it('a coursework submission on c1 notifies A + U only', async () => {
    await notifyCourseworkSubmitted({ learnerId: 'u-L', courseId: 'c1', lessonId: 'l1' });
    const call = vi.mocked(emitNotification).mock.calls[0]?.[0] as { recipients: { userId: string }[] };
    expect(call.recipients.map((r) => r.userId)).toEqual(['u-A', 'u-U']);
  });

  it('a course nobody covers → no tutor recipient, no notification at all', async () => {
    fake.link('u-U', 'u-L', new Set(['c1'])); // U is no longer unscoped
    await notifyCourseworkSubmitted({ learnerId: 'u-L', courseId: 'c3', lessonId: 'l1' });
    expect(emitNotification).not.toHaveBeenCalled();
  });

  it('"learner joined" mail for c2 goes to the course admins + B + U (never A)', async () => {
    expect(await getStudentJoinedRecipientEmails('c2', 'u-L')).toEqual([
      'admin@x.test',
      'u-B@tutors.test',
      'u-U@tutors.test'
    ]);
    expect(await getStudentJoinedRecipientEmails('c1', 'u-L')).toEqual([
      'admin@x.test',
      'u-A@tutors.test',
      'u-U@tutors.test'
    ]);
  });
});

// ── parity: nothing scoped → identical to the pre-feature behaviour ──────────────────────────────────────────────
describe('PARITY — when every link is unscoped nothing changes', () => {
  beforeEach(() => {
    fake.reset();
    fake.enrol('u-L', 'c1', 'c2');
    fake.link('u-A', 'u-L', 'all');
    fake.link('u-B', 'u-L', 'all');
    fake.link('u-U', 'u-L', 'all');
  });

  it('every course-aware answer equals the course-less (legacy) answer, for every tutor and course', async () => {
    for (const actor of [tutorA, tutorB, tutorU, tutorX]) {
      const legacy = await isAllocatedTutor(actor, 'u-L');
      for (const c of COURSES) {
        expect(await isAllocatedTutor(actor, 'u-L', c)).toBe(legacy);
        expect(await canReadCoursework(actor, { learnerId: 'u-L', courseId: c })).toBe(legacy);
        expect(await canReadCoursework(actor, { learnerId: 'u-L' })).toBe(legacy); // no course on the row → any link
      }
    }
  });

  it('recipients: the per-course list equals the whole-learner list', async () => {
    const all = await listTutorsForLearner('u-L');
    for (const c of COURSES) expect(await listTutorsForLearner('u-L', c)).toEqual(all);
    expect(await getStudentJoinedRecipientEmails('c1', 'u-L')).toEqual(
      await getStudentJoinedRecipientEmails('c2', 'u-L')
    );
  });

  it('the submission surfaces all pass for every linked tutor on both courses (marking, feedback, downloads, video, compliance)', async () => {
    for (const t of ['A', 'B', 'U'] as Tutor[]) {
      for (const [surface, can] of Object.entries(SURFACES)) {
        for (const c of COURSES) expect(await can(TUTORS[t], c), `${surface} / ${t} / ${c}`).toBe(true);
      }
    }
    for (const [surface, can] of Object.entries(SURFACES)) {
      for (const c of COURSES) expect(await can(tutorX, c), `${surface} / X / ${c}`).toBe(false);
    }
  });

  it('the course roster is every enrolled learner of the course for each linked tutor', async () => {
    for (const t of ['u-A', 'u-B', 'u-U']) {
      expect(await listAllocatedLearnerIdsForCourse(t, 'c1')).toEqual(['u-L']);
      expect(await listAllocatedLearnerIdsForCourse(t, 'c2')).toEqual(['u-L']);
    }
  });
});
