import { AppError, ErrorCodes } from '@api/utils/errors';
import type { Actor } from '@cio/db/actor';
import {
  getTutorScopesForLearners,
  listAllocatedLearnerIdsByTutors,
  type AllocationScope
} from '@cio/db/queries/allocation';
import {
  countUnreadNotifications,
  getLessonLinkTargets,
  getProfileNamesByIds,
  getThreadsByIds,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationRow
} from '@cio/db/queries/comms';
import {
  getEnrolmentLinkTargets,
  getEvidenceLinkTargets,
  getEvidenceProgrammeTitles,
  listEnrolmentIdsReachableByTutor,
  getOnboardingDocLinkTargets,
  getReviewLinkTargets,
  getTaskLinkTargets
} from '@cio/db/queries/apprenticeship';

// PearlLMS Phase 6 Step 3 — the in-app notification centre service. STRICTLY self-only: every read/mutation
// uses the ACTOR's own id (taken from the resolved session, never from the URL) — there is no way to name
// another user. Each row is enriched with a subject line + a deep link resolved from its type + entity; the
// link is a CONVENIENCE — the target surface's own guards are the access control, not the link.

export interface NotificationItem {
  id: string;
  type: string;
  subject: string;
  link: string;
  createdAt: string;
  read: boolean;
}

export interface NotificationCentre {
  items: NotificationItem[];
  unreadCount: number;
}

function assertAuthed(actor: Actor): asserts actor is Extract<Actor, { authenticated: true }> {
  if (!actor.authenticated) throw new AppError('Unauthorized', ErrorCodes.UNAUTHORIZED, 401);
}

type EvidenceTargets = Awaited<ReturnType<typeof getEvidenceLinkTargets>>;
type TaskTargets = Awaited<ReturnType<typeof getTaskLinkTargets>>;
type ReviewTargets = Awaited<ReturnType<typeof getReviewLinkTargets>>;

type EnrolmentTargets = Awaited<ReturnType<typeof getEnrolmentLinkTargets>>;
type OnboardingDocTargets = Awaited<ReturnType<typeof getOnboardingDocLinkTargets>>;

interface ApprTargets {
  tasks: TaskTargets;
  reviews: ReviewTargets;
  enrolments?: EnrolmentTargets;
  onboardingDocs?: OnboardingDocTargets;
  /** evidenceId → titles of the programmes it is mapped to (a cross-mapped Diploma + Standard names both). */
  evidenceProgrammes?: Map<string, string[]>;
}

/** Gecko Apprenticeships: open the portfolio on a tab (tasks / reviews) — in the reader's own shell. */
function portfolioTabLink(
  enrolmentId: string | undefined,
  tab: 'tasks' | 'reviews' | 'gateway' | 'onboarding' | 'otj',
  isStaff: boolean
): string {
  if (!enrolmentId) return isStaff ? '/caseload/apprenticeships' : '/lms/apprenticeship';
  const base = isStaff ? '/caseload/apprenticeships/learners' : '/lms/apprenticeship';
  return `${base}/${enrolmentId}?tab=${tab}`;
}

/** Gecko Apprenticeships: open the portfolio with that evidence's sheet — in the reader's own shell. */
function evidenceLink(row: NotificationRow, evidence: EvidenceTargets, isStaff: boolean): string {
  const target = row.entityType === 'appr_evidence' && row.entityId ? evidence.get(row.entityId) : undefined;
  if (!target) return isStaff ? '/caseload/apprenticeships' : '/lms/apprenticeship';
  const base = isStaff ? '/caseload/apprenticeships/learners' : '/lms/apprenticeship';
  return `${base}/${target.enrolmentId}?evidence=${row.entityId}`;
}

/**
 * The learner name for an apprenticeship row shown to STAFF — same privacy rule as submissions: a tutor sees it only
 * while the learner is currently theirs. Old rows / de-allocated learners fall back to the generic wording.
 */
function apprLearnerName(ctx: EnrichContext, enrolmentId: string | undefined, name: string | null | undefined) {
  if (!name || !enrolmentId) return null;
  if (ctx.reachableEnrolments && !ctx.reachableEnrolments.has(enrolmentId)) return null;
  return name;
}

/** The staff member who did it (marker / validator / IQA), when the row recorded one. Old rows have none. */
function apprActorName(ctx: EnrichContext, row: NotificationRow): string | null {
  return row.actorId ? (ctx.names.get(row.actorId) ?? null) : null;
}

/** Everything the per-row wording needs, resolved once per page (see getNotificationCentre). */
interface EnrichContext {
  recipientId: string;
  /** profile id -> display name (batched). */
  names: Map<string, string | null>;
  /** message_thread id -> its two participants. */
  threads: Map<string, { tutorId: string; learnerId: string }>;
  /** Learners CURRENTLY allocated to the recipient tutor; null = recipient is not a tutor (Admin sees any name). */
  allowedLearners: Set<string> | null;
  /**
   * The recipient tutor's per-learner course scope ('all' or the course ids their link covers); null = recipient is
   * not a tutor. A submission's learner name is shown only when its course is in scope — message rows ignore this
   * (messaging stays any-link).
   */
  scopes: Map<string, AllocationScope> | null;
  /** Whether the recipient may be shown any learner name at all (tutor with allocation, or Admin). */
  mayNameLearners: boolean;
  /**
   * Apprenticeship rows: enrolment ids whose learner the recipient TUTOR currently reaches (whole-learner allocation or
   * programme assignment). null = not a tutor (an Admin sees any name; learners only ever see their own rows).
   */
  reachableEnrolments: Set<string> | null;
}

const suffixFor = (variant: string | null): string =>
  variant === 'draft' ? ' (Draft)' : variant === 'final' ? ' (Final)' : '';

const EMPTY_CTX: EnrichContext = {
  recipientId: '',
  names: new Map(),
  threads: new Map(),
  allowedLearners: null,
  scopes: null,
  mayNameLearners: false,
  reachableEnrolments: null
};

function enrich(
  row: NotificationRow,
  lessons: Map<string, { courseId: string; title: string | null }>,
  homePath: string,
  evidence: EvidenceTargets = new Map(),
  isStaff = false,
  appr: ApprTargets = { tasks: new Map(), reviews: new Map() },
  ctx: EnrichContext = EMPTY_CTX
): NotificationItem {
  const base = { id: row.id, type: row.type, createdAt: row.createdAt, read: row.readAt != null };
  const lesson = row.entityType === 'lesson' && row.entityId ? lessons.get(row.entityId) : undefined;
  const lessonTitle = lesson?.title ?? 'a session';
  const lessonLink = lesson ? `/courses/${lesson.courseId}/lessons/${row.entityId}` : homePath;

  switch (row.type) {
    case 'submission.created': {
      // Named + deep-linked ONLY when the actor learner is CURRENTLY allocated to the recipient (privacy rule);
      // old rows (no actor), de-allocated learners and forged actor ids all fall back to the generic text.
      const learnerId = row.actorId;
      const learnerName = learnerId ? ctx.names.get(learnerId) : null;
      // Per-course scope: a tutor scoped to course 1 is not shown the name behind a course-2 submission.
      const scope = learnerId ? ctx.scopes?.get(learnerId) : undefined;
      const courseInScope = scope === 'all' || (scope instanceof Set && !!lesson && scope.has(lesson.courseId));
      const permitted =
        !!learnerId &&
        !!learnerName &&
        !!row.entityId &&
        (ctx.allowedLearners ? ctx.allowedLearners.has(learnerId) && courseInScope : ctx.mayNameLearners);
      if (permitted) {
        return {
          ...base,
          subject: `${learnerName} submitted ${lessonTitle}${suffixFor(row.variant)}`,
          link: `/caseload/${learnerId}#unit-${row.entityId}`
        };
      }
      return { ...base, subject: `New coursework submitted — ${lessonTitle}`, link: '/caseload' };
    }
    case 'result.recorded': {
      const markerName = row.actorId ? ctx.names.get(row.actorId) : null;
      if (markerName) {
        return {
          ...base,
          subject:
            row.variant === 'draft'
              ? `${markerName} gave feedback on your draft — ${lessonTitle}`
              : `${markerName} marked ${lessonTitle}`,
          link: lessonLink
        };
      }
      return { ...base, subject: `Your coursework was marked — ${lessonTitle}`, link: lessonLink };
    }
    case 'session.unlocked':
      return { ...base, subject: `New session unlocked — ${lessonTitle}`, link: lessonLink };
    case 'announcement.published':
      // The broadcast banner lives on the recipient's dashboard — a tutor's is /caseload, a learner's /lms.
      return { ...base, subject: 'New announcement', link: homePath };
    case 'message.received': {
      // Deep-link straight to the thread (entityId is the message_thread id) — the /messages/:threadId route is
      // role-agnostic (participant/Admin enforced server-side), so it works for the tutor and the learner.
      // The sender is derived from the THREAD (the other participant), never from actor_id, so it also works for
      // rows written before actor tracking and cannot be spoofed.
      const thread = row.entityId ? ctx.threads.get(row.entityId) : undefined;
      const senderId = thread
        ? ctx.recipientId === thread.tutorId
          ? thread.learnerId
          : ctx.recipientId === thread.learnerId
            ? thread.tutorId
            : null
        : null;
      // Same privacy rule as submissions: a TUTOR is shown a learner's name only while that learner is still
      // allocated to them (old messages from a since-moved learner fall back to "New message").
      const senderAllowed =
        !!senderId &&
        !(thread && ctx.recipientId === thread.tutorId && ctx.allowedLearners && !ctx.allowedLearners.has(senderId));
      const senderName = senderId && senderAllowed ? ctx.names.get(senderId) : null;
      return {
        ...base,
        subject: senderName ? `New message from ${senderName}` : 'New message',
        link: row.entityId ? `/messages/${row.entityId}` : homePath
      };
    }
    case 'appr.evidence.submitted': {
      const ev = row.entityId ? evidence.get(row.entityId) : undefined;
      const name = apprLearnerName(ctx, ev?.enrolmentId, ev?.learnerName);
      const who = name ? `${name}: ` : '';
      return {
        ...base,
        subject: `New evidence to mark — ${who}${ev?.title ?? 'apprenticeship evidence'}`,
        link: evidenceLink(row, evidence, isStaff)
      };
    }
    case 'appr.evidence.accepted':
    case 'appr.evidence.referred': {
      const ev = row.entityId ? evidence.get(row.entityId) : undefined;
      const marker = apprActorName(ctx, row);
      const accepted = row.type === 'appr.evidence.accepted';
      const verb = marker
        ? accepted
          ? `${marker} passed your evidence`
          : `${marker} referred your evidence back to you`
        : accepted
          ? 'Evidence passed'
          : 'Evidence referred back to you';
      const quals = row.entityId ? (appr.evidenceProgrammes?.get(row.entityId) ?? []) : [];
      const both = quals.length > 1 ? ` (counts towards ${quals.join(' and ')})` : '';
      return {
        ...base,
        subject: `${verb} — ${ev?.title ?? 'your apprenticeship evidence'}${both}`,
        link: evidenceLink(row, evidence, isStaff)
      };
    }
    case 'appr.evidence.feedback': {
      const ev = row.entityId ? evidence.get(row.entityId) : undefined;
      const marker = apprActorName(ctx, row);
      return {
        ...base,
        subject: `${marker ?? 'Your tutor'} added feedback to your evidence '${ev?.title ?? 'apprenticeship evidence'}'`,
        link: evidenceLink(row, evidence, isStaff)
      };
    }
    case 'appr.review.document': {
      const review = row.entityId ? appr.reviews.get(row.entityId) : undefined;
      return {
        ...base,
        subject: `${apprActorName(ctx, row) ?? 'Your tutor'} added a document to your progress review`,
        link: portfolioTabLink(review?.enrolmentId, 'reviews', isStaff)
      };
    }
    case 'appr.otj.submitted': {
      const who = apprLearnerName(
        ctx,
        row.entityId ?? undefined,
        row.entityId ? appr.enrolments?.get(row.entityId)?.learnerName : null
      );
      return {
        ...base,
        subject: `Off-the-job log to validate — ${who ?? 'an apprentice'}`,
        link: portfolioTabLink(row.entityId ?? undefined, 'otj', isStaff)
      };
    }
    case 'appr.otj.reviewed': {
      const reviewer = apprActorName(ctx, row);
      return {
        ...base,
        subject: reviewer
          ? `${reviewer} reviewed your off-the-job training log`
          : 'Your off-the-job training log was reviewed',
        link: portfolioTabLink(row.entityId ?? undefined, 'otj', isStaff)
      };
    }
    case 'appr.iqa.outcome': {
      // Sent to the assessor (staff) when the IQA decides on their sampled evidence: opens that evidence's sheet.
      const ev = row.entityId ? evidence.get(row.entityId) : undefined;
      return {
        ...base,
        subject: `${apprActorName(ctx, row) ? `${apprActorName(ctx, row)} gave IQA feedback` : 'IQA feedback'} on your assessment — ${ev?.title ?? 'apprenticeship evidence'}`,
        link: evidenceLink(row, evidence, isStaff)
      };
    }
    case 'appr.task.assigned': {
      const task = row.entityId ? appr.tasks.get(row.entityId) : undefined;
      return {
        ...base,
        subject: 'New apprenticeship tasks have been assigned to you',
        link: portfolioTabLink(task?.enrolmentId, 'tasks', isStaff)
      };
    }
    case 'appr.task.overdue': {
      const task = row.entityId ? appr.tasks.get(row.entityId) : undefined;
      const name = isStaff ? apprLearnerName(ctx, task?.enrolmentId, task?.learnerName) : null;
      const who = name ? `${name}: ` : '';
      return {
        ...base,
        subject: `Task overdue — ${who}${task?.title ?? 'apprenticeship task'}`,
        link: portfolioTabLink(task?.enrolmentId, 'tasks', isStaff)
      };
    }
    case 'appr.review.sign': {
      const review = row.entityId ? appr.reviews.get(row.entityId) : undefined;
      return {
        ...base,
        subject: apprActorName(ctx, row)
          ? `${apprActorName(ctx, row)} has prepared your progress review — ready to sign`
          : 'Your progress review is ready to sign',
        link: portfolioTabLink(review?.enrolmentId, 'reviews', isStaff)
      };
    }
    case 'appr.review.due': {
      const review = row.entityId ? appr.reviews.get(row.entityId) : undefined;
      const name = apprLearnerName(ctx, review?.enrolmentId, review?.learnerName);
      const who = name ? `${name}: ` : '';
      return {
        ...base,
        subject: `Progress review due — ${who}apprenticeship`,
        link: portfolioTabLink(review?.enrolmentId, 'reviews', isStaff)
      };
    }
    case 'appr.gateway.ready': {
      const who = apprLearnerName(
        ctx,
        row.entityId ?? undefined,
        row.entityId ? appr.enrolments?.get(row.entityId)?.learnerName : null
      );
      return {
        ...base,
        subject: `Ready for gateway — ${who ?? 'apprentice'}`,
        link: portfolioTabLink(row.entityId ?? undefined, 'gateway', isStaff)
      };
    }
    case 'appr.onboarding.submitted': {
      const who = apprLearnerName(
        ctx,
        row.entityId ?? undefined,
        row.entityId ? appr.enrolments?.get(row.entityId)?.learnerName : null
      );
      return {
        ...base,
        subject: `Onboarding document uploaded — ${who ?? 'apprentice'}`,
        link: portfolioTabLink(row.entityId ?? undefined, 'onboarding', isStaff)
      };
    }
    case 'appr.onboarding.reviewed': {
      const doc = row.entityId ? appr.onboardingDocs?.get(row.entityId) : undefined;
      const label = doc?.label ?? 'Onboarding document';
      const reviewer = apprActorName(ctx, row);
      const subject =
        doc?.status === 'REJECTED'
          ? `${reviewer ? `${reviewer} sent back ${label} for re-upload` : `${label} needs re-uploading`}${doc.reviewNote ? ` — ${doc.reviewNote}` : ''}`
          : reviewer
            ? `${reviewer} approved ${label}`
            : `${label} approved`;
      return { ...base, subject, link: portfolioTabLink(doc?.enrolmentId, 'onboarding', isStaff) };
    }
    case 'appr.resource.added':
      return { ...base, subject: 'New learning resources available', link: '/lms/apprenticeship/resources' };
    case 'appr.onboarding.complete': {
      const who = apprLearnerName(
        ctx,
        row.entityId ?? undefined,
        row.entityId ? appr.enrolments?.get(row.entityId)?.learnerName : null
      );
      return {
        ...base,
        subject: `Onboarding complete — ${who ?? 'apprentice'}`,
        link: portfolioTabLink(row.entityId ?? undefined, 'onboarding', isStaff)
      };
    }
    default:
      return { ...base, subject: 'Notification', link: homePath };
  }
}

/** The actor's own notifications (newest first) + their unread count. Self-only. */
export async function getNotificationCentre(
  actor: Actor,
  opts: { limit?: number; offset?: number } = {}
): Promise<NotificationCentre> {
  assertAuthed(actor);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 50);
  const offset = Math.max(opts.offset ?? 0, 0);

  const rows = await listNotificationsForUser(actor.userId, { limit, offset });
  const unreadCount = await countUnreadNotifications(actor.userId);

  const lessonIds = [
    ...new Set(rows.filter((r) => r.entityType === 'lesson' && r.entityId).map((r) => r.entityId as string))
  ];
  const threadIds = [
    ...new Set(rows.filter((r) => r.type === 'message.received' && r.entityId).map((r) => r.entityId as string))
  ];
  // PRIVACY GATE: a tutor's current allocation set decides every learner name shown to them — submission actors AND
  // message senders. Keep BOTH row types here: dropping message rows would leak a moved learner's name.
  const needsAllocationGate = rows.some(
    (r) => (r.type === 'submission.created' && r.actorId) || (r.type === 'message.received' && r.entityId)
  );
  const [lessons, threadRows, allocation, scopes] = await Promise.all([
    getLessonLinkTargets(lessonIds),
    getThreadsByIds(threadIds),
    actor.role === 'TUTOR' && needsAllocationGate
      ? listAllocatedLearnerIdsByTutors([actor.userId])
      : Promise.resolve(null),
    actor.role === 'TUTOR' && needsAllocationGate ? getTutorScopesForLearners(actor.userId) : Promise.resolve(null)
  ]);
  const threads = new Map(threadRows.map((t) => [t.id, { tutorId: t.tutorId, learnerId: t.learnerId }]));
  const allowedLearners = allocation ? new Set(allocation.get(actor.userId) ?? []) : null;

  // ONE batched name lookup for every person the page mentions (submitting learner / marker / thread sender).
  const nameIds = new Set<string>();
  for (const r of rows) {
    if (r.type === 'message.received' && r.entityId) {
      const t = threads.get(r.entityId);
      if (t) nameIds.add(actor.userId === t.tutorId ? t.learnerId : t.tutorId);
    } else if (
      r.actorId &&
      (r.type === 'submission.created' || r.type === 'result.recorded' || r.type.startsWith('appr.'))
    ) {
      nameIds.add(r.actorId);
    }
  }
  const names = new Map((await getProfileNamesByIds([...nameIds])).map((p) => [p.id, p.name]));

  const evidenceIds = [
    ...new Set(rows.filter((r) => r.entityType === 'appr_evidence' && r.entityId).map((r) => r.entityId as string))
  ];
  const evidence = await getEvidenceLinkTargets(evidenceIds);
  const idsOf = (entityType: string) => [
    ...new Set(rows.filter((r) => r.entityType === entityType && r.entityId).map((r) => r.entityId as string))
  ];
  const taskIds = idsOf('appr_task');
  const reviewIds = idsOf('appr_review');
  const enrolmentIds = idsOf('appr_enrolment');
  const onboardingDocIds = idsOf('appr_onboarding_doc');
  const reviewedEvidenceIds = rows
    .filter((r) => r.type === 'appr.evidence.accepted' || r.type === 'appr.evidence.referred')
    .map((r) => r.entityId)
    .filter((id): id is string => !!id);
  const appr: ApprTargets = {
    evidenceProgrammes: reviewedEvidenceIds.length ? await getEvidenceProgrammeTitles(reviewedEvidenceIds) : new Map(),
    enrolments: enrolmentIds.length ? await getEnrolmentLinkTargets(enrolmentIds) : new Map(),
    tasks: taskIds.length ? await getTaskLinkTargets(taskIds) : new Map(),
    reviews: reviewIds.length ? await getReviewLinkTargets(reviewIds) : new Map(),
    onboardingDocs: onboardingDocIds.length ? await getOnboardingDocLinkTargets(onboardingDocIds) : new Map()
  };

  // Apprenticeship privacy gate: a tutor sees a learner's name behind an appr.* row only while that learner is theirs.
  let reachableEnrolments: Set<string> | null = null;
  if (actor.role === 'TUTOR') {
    const candidate = new Set<string>(enrolmentIds);
    for (const v of evidence.values()) candidate.add(v.enrolmentId);
    for (const v of appr.tasks.values()) candidate.add(v.enrolmentId);
    for (const v of appr.reviews.values()) candidate.add(v.enrolmentId);
    reachableEnrolments = candidate.size
      ? await listEnrolmentIdsReachableByTutor(actor.userId, [...candidate])
      : new Set<string>();
  }

  // The recipient's home dashboard — where their broadcast banner + feed live (tutor → /caseload, else /lms).
  const homePath = actor.role === 'TUTOR' ? '/caseload' : '/lms';

  // Admins and tutors open apprenticeship links in the caseload shell (requireStaff); learners in /lms.
  const isStaff = actor.role === 'TUTOR' || actor.role === 'ADMIN';
  const ctx: EnrichContext = {
    recipientId: actor.userId,
    names,
    threads,
    allowedLearners,
    scopes,
    // A tutor is named-only via the allocation set; an Admin may see any name; nobody else is ever shown one.
    mayNameLearners: actor.role === 'ADMIN',
    reachableEnrolments
  };
  return { items: rows.map((r) => enrich(r, lessons, homePath, evidence, isStaff, appr, ctx)), unreadCount };
}

/** Just the actor's own unread count — the cheap background poll for the bell badge (no list, no enrichment). */
export async function getOwnUnreadCount(actor: Actor): Promise<{ unreadCount: number }> {
  assertAuthed(actor);
  return { unreadCount: await countUnreadNotifications(actor.userId) };
}

/** Mark ONE of the actor's own notifications read — scoped to actor.userId (a foreign id affects nothing). */
export async function markOwnNotificationRead(actor: Actor, notificationId: string): Promise<{ marked: number }> {
  assertAuthed(actor);
  return { marked: await markNotificationRead(notificationId, actor.userId) };
}

/** Mark ALL of the actor's own notifications read. */
export async function markAllOwnNotificationsRead(actor: Actor): Promise<{ marked: number }> {
  assertAuthed(actor);
  return { marked: await markAllNotificationsRead(actor.userId) };
}
