import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// PearlLMS Phase 6 Step 3 — the notification-centre SERVICE. Proves: reads/mutations use the ACTOR's own id
// (never a URL value); rows are enriched into subject + deep link by type; anon is refused. DB mocked.

vi.mock('@cio/db/queries/comms', () => ({
  listNotificationsForUser: vi.fn(async () => []),
  countUnreadNotifications: vi.fn(async () => 0),
  markNotificationRead: vi.fn(async () => 1),
  markAllNotificationsRead: vi.fn(async () => 3),
  getLessonLinkTargets: vi.fn(async () => new Map()),
  getThreadsByIds: vi.fn(async () => []),
  getProfileNamesByIds: vi.fn(async () => [])
}));
vi.mock('@cio/db/queries/allocation', () => ({
  listAllocatedLearnerIdsByTutors: vi.fn(async () => new Map()),
  // Unscoped world: every allocated learner is covered on every course ('all'); the any-link set is the real gate here.
  getTutorScopesForLearners: vi.fn(async () => ({ get: () => 'all' }) as unknown as Map<string, 'all'>)
}));
vi.mock('@cio/db/queries/apprenticeship', () => ({
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getEvidenceLinkTargets: vi.fn(async () => new Map()),
  getEvidenceProgrammeTitles: vi.fn(async () => new Map()),
  getTaskLinkTargets: vi.fn(async () => new Map()),
  getReviewLinkTargets: vi.fn(async () => new Map()),
  getEnrolmentLinkTargets: vi.fn(async () => new Map()),
  getOnboardingDocLinkTargets: vi.fn(async () => new Map()),
  // Default: every candidate enrolment is reachable by the tutor (the privacy gate is exercised in its own tests).
  listEnrolmentIdsReachableByTutor: vi.fn(async (_tutorId: string, ids: string[]) => new Set(ids))
}));

import {
  listNotificationsForUser,
  countUnreadNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  getLessonLinkTargets,
  getThreadsByIds,
  getProfileNamesByIds
} from '@cio/db/queries/comms';
import { listAllocatedLearnerIdsByTutors } from '@cio/db/queries/allocation';
import {
  getEnrolmentLinkTargets,
  getEvidenceLinkTargets,
  getEvidenceProgrammeTitles,
  getReviewLinkTargets,
  getTaskLinkTargets,
  listEnrolmentIdsReachableByTutor
} from '@cio/db/queries/apprenticeship';
import {
  getNotificationCentre,
  markOwnNotificationRead,
  markAllOwnNotificationsRead
} from '@api/services/comms/notification-centre';

const mList = vi.mocked(listNotificationsForUser);
const mCount = vi.mocked(countUnreadNotifications);
const mMark = vi.mocked(markNotificationRead);
const mMarkAll = vi.mocked(markAllNotificationsRead);
const mLessons = vi.mocked(getLessonLinkTargets);
const mThreads = vi.mocked(getThreadsByIds);
const mNames = vi.mocked(getProfileNamesByIds);

const learner: Actor = { authenticated: true, userId: 'learner-A', role: 'LEARNER', status: 'ACTIVE', orgId: 'o1' };
const anon: Actor = { authenticated: false } as Actor;

const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'n1',
  userId: 'learner-A',
  type: 'result.recorded',
  entityType: 'lesson',
  entityId: 'lesson-1',
  createdAt: '2026-08-18T10:00:00Z',
  readAt: null,
  ...over
});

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
  mList.mockResolvedValue([] as never);
  mCount.mockResolvedValue(0);
  mMark.mockResolvedValue(1);
  mMarkAll.mockResolvedValue(3);
  mLessons.mockResolvedValue(new Map());
});

describe('getNotificationCentre — self-scoped + enriched', () => {
  it('lists using the ACTOR own id and returns the unread count', async () => {
    mCount.mockResolvedValue(2);
    const res = await getNotificationCentre(learner);
    expect(mList).toHaveBeenCalledWith('learner-A', { limit: 30, offset: 0 });
    expect(mCount).toHaveBeenCalledWith('learner-A');
    expect(res.unreadCount).toBe(2);
  });

  it('enriches result.recorded → lesson deep link + subject', async () => {
    mList.mockResolvedValue([row()] as never);
    mLessons.mockResolvedValue(new Map([['lesson-1', { courseId: 'course-9', title: 'Session 3' }]]));
    const res = await getNotificationCentre(learner);
    expect(res.items[0]).toMatchObject({
      type: 'result.recorded',
      subject: 'Your coursework was marked — Session 3',
      link: '/courses/course-9/lessons/lesson-1',
      read: false
    });
  });

  it('submission.created → the caseload (tutor surface)', async () => {
    mList.mockResolvedValue([row({ type: 'submission.created' })] as never);
    mLessons.mockResolvedValue(new Map([['lesson-1', { courseId: 'course-9', title: 'Session 3' }]]));
    const res = await getNotificationCentre(learner);
    expect(res.items[0].link).toBe('/caseload');
  });

  it('session.unlocked → the newly-open lesson', async () => {
    mList.mockResolvedValue([row({ type: 'session.unlocked' })] as never);
    mLessons.mockResolvedValue(new Map([['lesson-1', { courseId: 'course-9', title: 'Portfolio' }]]));
    const res = await getNotificationCentre(learner);
    expect(res.items[0].link).toBe('/courses/course-9/lessons/lesson-1');
  });

  it('a read row reports read:true; a dangling lesson falls back to /lms', async () => {
    mList.mockResolvedValue([row({ readAt: '2026-08-18T11:00:00Z' })] as never);
    mLessons.mockResolvedValue(new Map()); // lesson not found
    const res = await getNotificationCentre(learner);
    expect(res.items[0].read).toBe(true);
    expect(res.items[0].link).toBe('/lms');
  });

  it('anon is refused (401)', async () => {
    expect(await code(getNotificationCentre(anon))).toBe(401);
  });

  describe('Gecko Apprenticeships evidence alerts → the portfolio, in the reader’s own shell', () => {
    const tutor: Actor = { authenticated: true, userId: 't-1', role: 'TUTOR', status: 'ACTIVE', orgId: 'o1' };
    const evRow = (type: string) => row({ type, entityType: 'appr_evidence', entityId: 'ev-1' });
    beforeEach(() => {
      vi.mocked(getEvidenceLinkTargets).mockResolvedValue(
        new Map([['ev-1', { enrolmentId: 'enr-1', title: 'Case study', learnerName: 'Amy Apprentice' }]])
      );
    });

    it('tutor: "New evidence to mark" → caseload portfolio with the evidence open', async () => {
      mList.mockResolvedValue([evRow('appr.evidence.submitted')] as never);
      const res = await getNotificationCentre(tutor);
      expect(getEvidenceLinkTargets).toHaveBeenCalledWith(['ev-1']);
      expect(res.items[0]).toMatchObject({
        subject: 'New evidence to mark — Amy Apprentice: Case study',
        link: '/caseload/apprenticeships/learners/enr-1?evidence=ev-1'
      });
    });

    it('tutor: the learner name is dropped once the learner is no longer reachable (privacy rule)', async () => {
      vi.mocked(listEnrolmentIdsReachableByTutor).mockResolvedValueOnce(new Set());
      mList.mockResolvedValue([evRow('appr.evidence.submitted')] as never);
      const res = await getNotificationCentre(tutor);
      expect(res.items[0].subject).toBe('New evidence to mark — Case study');
      expect(res.items[0].subject).not.toContain('Amy');
    });

    it('apprentice: names the marker when the row recorded one; old rows (no actor) keep the plain wording', async () => {
      mList.mockResolvedValue([
        { ...evRow('appr.evidence.accepted'), actorId: 'marker-1' },
        { ...evRow('appr.evidence.referred'), actorId: 'marker-1' },
        evRow('appr.evidence.accepted')
      ] as never);
      vi.mocked(getProfileNamesByIds).mockResolvedValue([{ id: 'marker-1', name: 'Tina Tutor' }] as never);
      const res = await getNotificationCentre(learner);
      expect(res.items[0].subject).toBe('Tina Tutor passed your evidence — Case study');
      expect(res.items[1].subject).toBe('Tina Tutor referred your evidence back to you — Case study');
      expect(res.items[2].subject).toBe('Evidence passed — Case study');
      expect(res.items[0].link).toBe('/lms/apprenticeship/enr-1?evidence=ev-1');
    });

    it('apprentice: accepted / referred → their own portfolio in /lms', async () => {
      mList.mockResolvedValue([evRow('appr.evidence.accepted'), evRow('appr.evidence.referred')] as never);
      const res = await getNotificationCentre(learner);
      expect(res.items[0]).toMatchObject({
        subject: 'Evidence passed — Case study',
        link: '/lms/apprenticeship/enr-1?evidence=ev-1'
      });
      expect(res.items[1].subject).toBe('Evidence referred back to you — Case study');
    });

    it('apprentice: feedback added → names the tutor and the evidence, links to it', async () => {
      mList.mockResolvedValue([
        { ...evRow('appr.evidence.feedback'), actorId: 'marker-1' },
        evRow('appr.evidence.feedback')
      ] as never);
      vi.mocked(getProfileNamesByIds).mockResolvedValue([{ id: 'marker-1', name: 'Tina Tutor' }] as never);
      const res = await getNotificationCentre(learner);
      expect(res.items[0]).toMatchObject({
        subject: "Tina Tutor added feedback to your evidence 'Case study'",
        link: '/lms/apprenticeship/enr-1?evidence=ev-1'
      });
      expect(res.items[1].subject).toBe("Your tutor added feedback to your evidence 'Case study'");
    });

    it('evidence that no longer exists falls back to the apprenticeship home of that shell', async () => {
      vi.mocked(getEvidenceLinkTargets).mockResolvedValue(new Map());
      mList.mockResolvedValue([evRow('appr.evidence.referred')] as never);
      expect((await getNotificationCentre(learner)).items[0].link).toBe('/lms/apprenticeship');
    });
  });
});

describe('Gecko Apprenticeships tasks + reviews alerts → the right tab, in the reader’s own shell', () => {
  const tutor: Actor = { authenticated: true, userId: 't-1', role: 'TUTOR', status: 'ACTIVE', orgId: 'o1' };
  const admin: Actor = { authenticated: true, userId: 'a-1', role: 'ADMIN', status: 'ACTIVE', orgId: 'o1' };
  const taskRow = (type: string) => row({ type, entityType: 'appr_task', entityId: 'task-1' });
  const reviewRow = (type: string) => row({ type, entityType: 'appr_review', entityId: 'rev-1' });
  beforeEach(() => {
    vi.mocked(getTaskLinkTargets).mockResolvedValue(
      new Map([['task-1', { enrolmentId: 'enr-1', title: 'Reflective log', learnerName: 'Amy Apprentice' }]])
    );
    vi.mocked(getReviewLinkTargets).mockResolvedValue(
      new Map([['rev-1', { enrolmentId: 'enr-1', learnerName: 'Amy Apprentice' }]])
    );
  });

  it('apprentice: assigned → their tasks tab; overdue names the task; review to sign → their reviews tab', async () => {
    mList.mockResolvedValue([
      taskRow('appr.task.assigned'),
      taskRow('appr.task.overdue'),
      reviewRow('appr.review.sign')
    ] as never);
    const res = await getNotificationCentre(learner);
    expect(getTaskLinkTargets).toHaveBeenCalledWith(['task-1']);
    expect(getReviewLinkTargets).toHaveBeenCalledWith(['rev-1']);
    expect(res.items[0].link).toBe('/lms/apprenticeship/enr-1?tab=tasks');
    expect(res.items[1]).toMatchObject({
      subject: 'Task overdue — Reflective log',
      link: '/lms/apprenticeship/enr-1?tab=tasks'
    });
    expect(res.items[2]).toMatchObject({
      subject: 'Your progress review is ready to sign',
      link: '/lms/apprenticeship/enr-1?tab=reviews'
    });
  });

  it('apprentice: review document added → their reviews tab', async () => {
    mList.mockResolvedValue([reviewRow('appr.review.document')] as never);
    const res = await getNotificationCentre(learner);
    expect(res.items[0]).toMatchObject({
      subject: 'Your tutor added a document to your progress review',
      link: '/lms/apprenticeship/enr-1?tab=reviews'
    });
  });

  it('tutor and admin: overdue / review due → the caseload portfolio tab (admins use the same staff path)', async () => {
    mList.mockResolvedValue([taskRow('appr.task.overdue'), reviewRow('appr.review.due')] as never);
    for (const who of [tutor, admin]) {
      const res = await getNotificationCentre(who);
      expect(res.items[0]).toMatchObject({
        subject: 'Task overdue — Amy Apprentice: Reflective log',
        link: '/caseload/apprenticeships/learners/enr-1?tab=tasks'
      });
      expect(res.items[1]).toMatchObject({
        subject: 'Progress review due — Amy Apprentice: apprenticeship',
        link: '/caseload/apprenticeships/learners/enr-1?tab=reviews'
      });
    }
  });

  it('a task or review that no longer exists falls back to the apprenticeship home; no lookups when there are none', async () => {
    vi.mocked(getTaskLinkTargets).mockResolvedValue(new Map());
    mList.mockResolvedValue([taskRow('appr.task.assigned')] as never);
    expect((await getNotificationCentre(learner)).items[0].link).toBe('/lms/apprenticeship');
    vi.mocked(getTaskLinkTargets).mockClear();
    vi.mocked(getReviewLinkTargets).mockClear();
    mList.mockResolvedValue([row()] as never);
    await getNotificationCentre(learner);
    expect(getTaskLinkTargets).not.toHaveBeenCalled();
    expect(getReviewLinkTargets).not.toHaveBeenCalled();
  });
});

describe('Gecko Apprenticeships gateway-ready alert', () => {
  it('tutor and admin: opens the learner portfolio on the Gateway tab, naming the learner', async () => {
    vi.mocked(getEnrolmentLinkTargets).mockResolvedValue(new Map([['enr-1', { learnerName: 'Amy Apprentice' }]]));
    mList.mockResolvedValue([
      row({ type: 'appr.gateway.ready', entityType: 'appr_enrolment', entityId: 'enr-1' })
    ] as never);
    for (const role of ['TUTOR', 'ADMIN'] as const) {
      const who: Actor = { authenticated: true, userId: 'x', role, status: 'ACTIVE', orgId: 'o1' };
      const res = await getNotificationCentre(who);
      expect(getEnrolmentLinkTargets).toHaveBeenCalledWith(['enr-1']);
      expect(res.items[0]).toMatchObject({
        subject: 'Ready for gateway — Amy Apprentice',
        link: '/caseload/apprenticeships/learners/enr-1?tab=gateway'
      });
    }
  });
});

describe('Gecko Apprenticeships off-the-job + cross-mapped evidence alerts', () => {
  it('otj alerts open the OTJ tab in the reader’s shell', async () => {
    vi.mocked(getEnrolmentLinkTargets).mockResolvedValue(new Map([['enr-1', { learnerName: 'Amy Apprentice' }]]));
    mList.mockResolvedValue([
      row({ id: 'n1', type: 'appr.otj.submitted', entityType: 'appr_enrolment', entityId: 'enr-1' }),
      row({ id: 'n2', type: 'appr.otj.reviewed', entityType: 'appr_enrolment', entityId: 'enr-1' })
    ] as never);
    const tutor: Actor = { authenticated: true, userId: 'x', role: 'TUTOR', status: 'ACTIVE', orgId: 'o1' };
    const learner: Actor = { authenticated: true, userId: 'y', role: 'LEARNER', status: 'ACTIVE', orgId: 'o1' };
    expect((await getNotificationCentre(tutor)).items[0]).toMatchObject({
      subject: 'Off-the-job log to validate — Amy Apprentice',
      link: '/caseload/apprenticeships/learners/enr-1?tab=otj'
    });
    expect((await getNotificationCentre(learner)).items[1].link).toBe('/lms/apprenticeship/enr-1?tab=otj');
  });

  it('a reviewed evidence mapped to both qualifications names both', async () => {
    vi.mocked(getEvidenceProgrammeTitles).mockResolvedValue(new Map([['ev-1', ['L3 Diploma', 'L3 Standard']]]));
    mList.mockResolvedValue([
      row({ type: 'appr.evidence.accepted', entityType: 'appr_evidence', entityId: 'ev-1' })
    ] as never);
    const learner: Actor = { authenticated: true, userId: 'y', role: 'LEARNER', status: 'ACTIVE', orgId: 'o1' };
    expect((await getNotificationCentre(learner)).items[0].subject).toContain(
      'counts towards L3 Diploma and L3 Standard'
    );
  });
});

describe('mark read — scoped to the actor', () => {
  it('markOwnNotificationRead passes the actor own id (a foreign notification id marks nothing at the query)', async () => {
    await markOwnNotificationRead(learner, 'someones-notification-id');
    expect(mMark).toHaveBeenCalledWith('someones-notification-id', 'learner-A');
  });
  it('markAllOwnNotificationsRead scopes to the actor', async () => {
    const res = await markAllOwnNotificationsRead(learner);
    expect(mMarkAll).toHaveBeenCalledWith('learner-A');
    expect(res.marked).toBe(3);
  });
  it('anon refused on both', async () => {
    expect(await code(markOwnNotificationRead(anon, 'n1'))).toBe(401);
    expect(await code(markAllOwnNotificationsRead(anon))).toBe(401);
  });
});

// ── Named, deep-linked notifications (in-app wording only; response shape unchanged) ─────────────────────────
describe('getNotificationCentre — names + deep links', () => {
  const tutor: Actor = { authenticated: true, userId: 'tutor-1', role: 'TUTOR', status: 'ACTIVE', orgId: 'o1' };
  const admin: Actor = { authenticated: true, userId: 'adm-1', role: 'ADMIN', status: 'ACTIVE', orgId: 'o1' };
  const LESSON = new Map([['lesson-1', { courseId: 'course-9', title: 'Unit 3' }]]);
  const sub = (over: Partial<Record<string, unknown>> = {}) =>
    row({ userId: 'tutor-1', type: 'submission.created', actorId: 'L1', variant: 'final', ...over });
  const allocated = (...ids: string[]) =>
    vi.mocked(listAllocatedLearnerIdsByTutors).mockResolvedValue(new Map([['tutor-1', ids]]));
  const names = (o: Record<string, string | null>) =>
    mNames.mockResolvedValue(Object.entries(o).map(([id, name]) => ({ id, name })));

  beforeEach(() => {
    mLessons.mockResolvedValue(LESSON);
    vi.mocked(listAllocatedLearnerIdsByTutors).mockResolvedValue(new Map());
    mThreads.mockResolvedValue([]);
    mNames.mockResolvedValue([]);
  });

  it('submission.created (final) → "<Learner> submitted <Unit> (Final)" + caseload deep link', async () => {
    mList.mockResolvedValue([sub()] as never);
    allocated('L1');
    names({ L1: 'Jane Doe' });
    const { items } = await getNotificationCentre(tutor);
    expect(items[0].subject).toBe('Jane Doe submitted Unit 3 (Final)');
    expect(items[0].link).toBe('/caseload/L1#unit-lesson-1');
    expect(Object.keys(items[0]).sort()).toEqual(['createdAt', 'id', 'link', 'read', 'subject', 'type']);
  });

  it('draft variant → (Draft); no variant → no suffix', async () => {
    mList.mockResolvedValue([sub({ variant: 'draft' }), sub({ id: 'n2', variant: null })] as never);
    allocated('L1');
    names({ L1: 'Jane Doe' });
    const { items } = await getNotificationCentre(tutor);
    expect(items[0].subject).toBe('Jane Doe submitted Unit 3 (Draft)');
    expect(items[1].subject).toBe('Jane Doe submitted Unit 3');
  });

  it('old row (no actor) → the old generic text and /caseload', async () => {
    mList.mockResolvedValue([sub({ actorId: null, variant: null })] as never);
    const { items } = await getNotificationCentre(tutor);
    expect(items[0]).toMatchObject({ subject: 'New coursework submitted — Unit 3', link: '/caseload' });
  });

  it('a learner no longer allocated to the tutor → generic text, no name, no learner link', async () => {
    mList.mockResolvedValue([sub()] as never);
    allocated('someone-else');
    names({ L1: 'Jane Doe' });
    const { items } = await getNotificationCentre(tutor);
    expect(items[0]).toMatchObject({ subject: 'New coursework submitted — Unit 3', link: '/caseload' });
    expect(JSON.stringify(items)).not.toContain('Jane');
  });

  it('Admin recipient may see any name', async () => {
    mList.mockResolvedValue([sub({ userId: 'adm-1' })] as never);
    names({ L1: 'Jane Doe' });
    const { items } = await getNotificationCentre(admin);
    expect(items[0].subject).toBe('Jane Doe submitted Unit 3 (Final)');
    expect(listAllocatedLearnerIdsByTutors).not.toHaveBeenCalled();
  });

  it('result.recorded final → "<Tutor> marked <Unit>"; draft → feedback wording; no actor → old text', async () => {
    mList.mockResolvedValue([
      row({ actorId: 'T9', variant: 'final' }),
      row({ id: 'n2', actorId: 'T9', variant: 'draft' }),
      row({ id: 'n3', actorId: null })
    ] as never);
    names({ T9: 'Tom Tutor' });
    const { items } = await getNotificationCentre(learner);
    expect(items.map((i) => i.subject)).toEqual([
      'Tom Tutor marked Unit 3',
      'Tom Tutor gave feedback on your draft — Unit 3',
      'Your coursework was marked — Unit 3'
    ]);
    expect(items[0].link).toBe('/courses/course-9/lessons/lesson-1');
  });

  it('message.received → "New message from <name>", sender derived from the thread; unknown thread → generic', async () => {
    mList.mockResolvedValue([
      row({ type: 'message.received', entityType: 'message_thread', entityId: 'th1' }),
      row({ id: 'n2', type: 'message.received', entityType: 'message_thread', entityId: 'gone' })
    ] as never);
    mThreads.mockResolvedValue([{ id: 'th1', tutorId: 'T9', learnerId: 'learner-A' }] as never);
    names({ T9: 'Tom Tutor' });
    const { items } = await getNotificationCentre(learner);
    expect(items[0]).toMatchObject({ subject: 'New message from Tom Tutor', link: '/messages/th1' });
    expect(items[1]).toMatchObject({ subject: 'New message', link: '/messages/gone' });
  });

  it('tutor recipient: a message from a learner NO LONGER allocated → "New message" (no name)', async () => {
    mList.mockResolvedValue([
      row({ userId: 'tutor-1', type: 'message.received', entityType: 'message_thread', entityId: 'thA' }),
      row({ id: 'n2', userId: 'tutor-1', type: 'message.received', entityType: 'message_thread', entityId: 'thB' })
    ] as never);
    mThreads.mockResolvedValue([
      { id: 'thA', tutorId: 'tutor-1', learnerId: 'L1' },
      { id: 'thB', tutorId: 'tutor-1', learnerId: 'L2' }
    ] as never);
    allocated('L1'); // L2 has moved to another tutor
    names({ L1: 'Lia Learner', L2: 'Moved Learner' });
    const { items } = await getNotificationCentre(tutor);
    expect(items[0]).toMatchObject({ subject: 'New message from Lia Learner', link: '/messages/thA' });
    expect(items[1]).toMatchObject({ subject: 'New message', link: '/messages/thB' });
    expect(JSON.stringify(items)).not.toContain('Moved Learner');
  });

  it('batches: one call per lookup regardless of page size (no N+1)', async () => {
    mList.mockResolvedValue([
      sub(),
      sub({ id: 'n2', actorId: 'L2' }),
      sub({ id: 'n3', actorId: 'L3' }),
      row({ id: 'n4', type: 'message.received', entityType: 'message_thread', entityId: 'th1' }),
      row({ id: 'n5', type: 'message.received', entityType: 'message_thread', entityId: 'th2' })
    ] as never);
    allocated('L1', 'L2');
    mThreads.mockResolvedValue([
      { id: 'th1', tutorId: 'tutor-1', learnerId: 'L1' },
      { id: 'th2', tutorId: 'tutor-1', learnerId: 'L2' }
    ] as never);
    names({ L1: 'A', L2: 'B', L3: 'C' });
    await getNotificationCentre(tutor);
    expect(mLessons).toHaveBeenCalledTimes(1);
    expect(mThreads).toHaveBeenCalledTimes(1);
    expect(mNames).toHaveBeenCalledTimes(1);
    expect(listAllocatedLearnerIdsByTutors).toHaveBeenCalledTimes(1);
  });
});
