import { classroomio } from '$lib/utils/services/api';
import type { ApprProgressStatus } from '@cio/utils/constants/apprenticeship';
import { call, type CallResult } from './call';
import { createDedupedLoader } from './dedupe';

// Gecko Apprenticeships — client for the summary dashboard. Shape mirrors apps/api/src/services/apprenticeship/summary.ts.
// Admin sees the whole org; a tutor only their own learners (scope says which).

export interface SummaryReview {
  reviewId: string;
  enrolmentId: string;
  learnerId: string;
  learnerName: string | null;
  programmeTitle: string;
  dueDate: string;
  status: string;
}

export interface SummaryOverdueTask {
  taskId: string;
  title: string;
  dueDate: string;
  daysOverdue: number;
  enrolmentId: string;
  learnerId: string;
  learnerName: string | null;
  programmeTitle: string;
}

export interface ApprSummary {
  scope: string;
  learners: { total: number; byStatus: Record<ApprProgressStatus, number>; both: number };
  otj: {
    byStatus: Record<Exclude<ApprProgressStatus, 'COMPLETE'>, number>;
    minutesDone: number;
    minutesTarget: number;
  };
  toMark: number;
  evidence: { SUBMITTED: number; ACCEPTED: number; REFERRED: number };
  tasks: {
    byStatus: { PLANNED: number; SUBMITTED: number; REFERRED: number; COMPLETE: number };
    overdue: number;
    overdueList: SummaryOverdueTask[];
  };
  reviews: {
    overdueTotal: number;
    overdue: SummaryReview[];
    upcomingTotal: number;
    upcoming: SummaryReview[];
  };
  gateway: { ready: number; atGateway: number; epaBooked: number; achieved: number; epaFailed: number };
  onboardingIncomplete: number;
  iqa: { pending: number; awaitingAck: number };
}

type SummaryType = 'DIPLOMA' | 'STANDARD';

// One in-flight summary per filter, shared by everything that asks at the same moment (the Summary page, the
// caseload card); ok results are reused for a few seconds.
const summaryLoader = createDedupedLoader<CallResult<ApprSummary>>(
  (key) => {
    const [programmeId, type] = JSON.parse(key) as [string | null, SummaryType | null];
    return call<ApprSummary>(() =>
      classroomio.apprenticeship.summary.$get({
        query: { ...(programmeId ? { programmeId } : {}), ...(type ? { type } : {}) }
      })
    );
  },
  { cacheable: (r) => r.ok }
);

// The To-mark badge (workspace header + tutor sidebar): GET /summary/to-mark-count, a cheap count instead of the full
// org aggregate. Shared and cached for 30 s. The typed client may not know the route yet, hence the narrow cast.
type ToMarkClient = { 'to-mark-count': { $get: () => Promise<Response> } };
const toMarkLoader = createDedupedLoader<CallResult<{ count: number }>>(
  () =>
    call<{ count: number }>(() =>
      (classroomio.apprenticeship.summary as unknown as ToMarkClient)['to-mark-count'].$get()
    ),
  { ttlMs: 30_000, cacheable: (r) => r.ok }
);

class ApprSummaryApi {
  get(programmeId?: string, type?: SummaryType) {
    return summaryLoader.get(JSON.stringify([programmeId || null, type || null]));
  }

  /** Items waiting to be marked (same number as the summary's `toMark`); falls back to the summary on an older API. */
  async toMarkCount(): Promise<CallResult<number>> {
    const res = await toMarkLoader.get('toMark');
    if (res.ok && typeof res.data?.count === 'number') return { ok: true, data: res.data.count };
    const full = await this.get();
    return full.ok ? { ok: true, data: full.data.toMark } : full;
  }
}

export const apprSummaryApi = new ApprSummaryApi();
