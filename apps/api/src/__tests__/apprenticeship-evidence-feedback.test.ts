import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Gecko Apprenticeships round 3 (WP1) — optional criteria, reviewer feedback documents, hardening. DB queries mocked.

vi.mock('@cio/db/queries/apprenticeship', () => ({
  lockApprEnrolment: vi.fn(async () => null),
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getLinkedEnrolment: vi.fn(async () => null),
  getApprEnrolment: vi.fn(),
  getApprEnrolmentByProgrammeLearner: vi.fn(),
  getApprEvidence: vi.fn(),
  insertApprEvidence: vi.fn(),
  updateApprEvidence: vi.fn(),
  replaceEvidenceCriteria: vi.fn(),
  insertEvidenceNote: vi.fn(async () => ({})),
  insertApprUploads: vi.fn(async () => undefined),
  markUploadsAttached: vi.fn(async () => undefined),
  markUploadsRemoved: vi.fn(async () => undefined),
  filterUploadKeysInOrg: vi.fn(async (_o: string, keys: string[]) => keys),
  filterCriterionIdsInProgramme: vi.fn(async (_p: string, ids: string[]) => ids),
  listApprEvidenceTypes: vi.fn(async () => [{ key: 'WORK', label: 'Work product', active: true }]),
  getResource: vi.fn(async () => null)
}));
vi.mock('@cio/db/queries/allocation', () => ({
  isTutorAllocatedToLearner: vi.fn(async () => true),
  isCourseTutorForLearner: vi.fn(async () => false),
  isCourseTutor: vi.fn(async () => false),
  getOrgMemberRoleId: vi.fn(async () => null)
}));
vi.mock('@cio/db/audit', () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock('@cio/db/drizzle', () => ({ runInTransaction: (fn: (tx: unknown) => unknown) => fn({ tx: true }) }));
vi.mock('@api/services/apprenticeship/progress', () => ({
  recomputeEnrolment: vi.fn(async () => null)
}));
vi.mock('@api/services/organization/users', () => ({ createOrgUser: vi.fn() }));
vi.mock('@api/services/organization/allocation', () => ({
  createTutorAllocation: vi.fn(),
  ensureNamedTutorLinkUnscoped: vi.fn(async () => ({ widened: false }))
}));
vi.mock('@api/services/apprenticeship/tasks', () => ({
  assertTaskForEvidence: vi.fn(),
  syncTaskStatuses: vi.fn(async () => undefined)
}));
vi.mock('@api/services/apprenticeship/notifications', () => ({
  notifyGatewayReadyOrRelease: vi.fn(),
  notifyEvidenceReviewed: vi.fn(async () => undefined),
  notifyEvidenceSubmitted: vi.fn(async () => undefined),
  notifyEvidenceFeedback: vi.fn(async () => undefined),
  notifySafely: async (_l: string, fn: () => Promise<void>) => fn()
}));
vi.mock('@cio/core/utils/s3', () => ({
  generateDocumentUploadPresignedUrl: vi.fn(async (key: string) => `https://upload/${key}`),
  generateDocumentDownloadPresignedUrls: vi.fn(async (keys: string[]) =>
    keys.map((key) => ({ key, url: `https://dl/${key}` }))
  )
}));

import * as q from '@cio/db/queries/apprenticeship';
import { isTutorAllocatedToLearner } from '@cio/db/queries/allocation';
import { notifyEvidenceFeedback, notifyEvidenceReviewed } from '@api/services/apprenticeship/notifications';
import {
  createEvidence,
  presignEvidenceUploads,
  reviewEvidence,
  setEvidenceFeedbackFiles,
  signEvidenceDownloads,
  updateEvidence
} from '@api/services/apprenticeship/evidence';

const ORG = 'org-1';
const PROG = '11111111-1111-4111-8111-111111111111';
const LRN = '22222222-2222-4222-8222-222222222222';
const EV = '44444444-4444-4444-8444-444444444444';
const ENR = '33333333-3333-4333-8333-333333333333';
const CRIT = '55555555-5555-4555-8555-555555555555';
const FB_PREFIX = `apprenticeship/${PROG}/${LRN}/${EV}/feedback/`;
const FB_KEY = `${FB_PREFIX}marked.pdf`;
const FB_KEY2 = `${FB_PREFIX}second.pdf`;
const fbFile = (key = FB_KEY) => ({ key, name: 'marked.pdf', size: 10, type: 'application/pdf' });
const stored = (key = FB_KEY) => ({ ...fbFile(key), uploadedBy: 'u-tutor', uploadedAt: '2026-01-01T00:00:00.000Z' });

const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;
const tutor = { authenticated: true, userId: 'u-tutor', role: 'TUTOR', status: 'ACTIVE', orgId: ORG } as Actor;
const learner = { authenticated: true, userId: LRN, role: 'LEARNER', status: 'ACTIVE', orgId: ORG } as Actor;
const otherLearner = { ...learner, userId: 'u-other' } as Actor;

const evidence = (status: string, over: Record<string, unknown> = {}) => ({
  id: EV,
  organizationId: ORG,
  programmeId: PROG,
  learnerId: LRN,
  status,
  files: [],
  feedbackFiles: [],
  taskId: null,
  resourceId: null,
  typeKey: 'WORK',
  ...over
});
const enrolment = {
  id: ENR,
  organizationId: ORG,
  programmeId: PROG,
  learnerId: LRN,
  withdrawnAt: null,
  gatewayPassedAt: null
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isTutorAllocatedToLearner).mockResolvedValue(true);
  vi.mocked(q.getApprEnrolment).mockResolvedValue(enrolment as never);
  vi.mocked(q.getApprEnrolmentByProgrammeLearner).mockResolvedValue(enrolment as never);
  vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('SUBMITTED') as never);
  vi.mocked(q.updateApprEvidence).mockImplementation(
    async (_tx, _id, patch) => ({ ...evidence('x'), ...patch }) as never
  );
  vi.mocked(q.insertApprEvidence).mockImplementation(async (_tx, v) => v as never);
  vi.mocked(q.filterCriterionIdsInProgramme).mockImplementation(async (_p, ids) => ids);
  vi.mocked(q.filterUploadKeysInOrg).mockImplementation(async (_o, keys) => keys);
});

const createInput = (over: Record<string, unknown> = {}) => ({
  title: 'T',
  details: 'D',
  typeKey: 'WORK',
  includeOtj: false,
  criterionIds: [],
  files: [],
  ...over
});

describe('criteria are optional', () => {
  it('a learner can create evidence with zero criteria', async () => {
    const res = await createEvidence(learner, ENR, createInput() as never);
    expect(res.evidence.status).toBe('SUBMITTED');
    expect(vi.mocked(q.replaceEvidenceCriteria).mock.calls[0].slice(2)).toEqual([[], 'LEARNER']);
  });

  it('staff creating already-accepted evidence needs a criterion', async () => {
    await expect(createEvidence(admin, ENR, createInput({ status: 'ACCEPTED' }) as never)).rejects.toMatchObject({
      statusCode: 400
    });
    await expect(
      createEvidence(admin, ENR, createInput({ status: 'ACCEPTED', criterionIds: [CRIT] }) as never)
    ).resolves.toBeTruthy();
  });

  it('staff can strip the criteria of submitted evidence but not of accepted evidence', async () => {
    await expect(updateEvidence(admin, EV, { criterionIds: [] })).resolves.toBeTruthy();
    vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('ACCEPTED') as never);
    await expect(updateEvidence(admin, EV, { criterionIds: [] })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('accepting with zero criteria is still a 400; referring is fine', async () => {
    await expect(reviewEvidence(tutor, EV, { decision: 'ACCEPT', criterionIds: [] })).rejects.toMatchObject({
      statusCode: 400
    });
    await expect(reviewEvidence(tutor, EV, { decision: 'REFER', criterionIds: [] })).resolves.toBeTruthy();
  });
});

describe('FEEDBACK presign', () => {
  const input = (over: Record<string, unknown> = {}) =>
    ({
      enrolmentId: ENR,
      evidenceId: EV,
      purpose: 'FEEDBACK',
      files: [{ name: 'marked.pdf', size: 10, type: 'application/pdf' }],
      ...over
    }) as never;

  it('issues keys under the feedback prefix for staff and tracks them', async () => {
    const res = await presignEvidenceUploads(tutor, input());
    expect(res.files[0].key.startsWith(FB_PREFIX)).toBe(true);
    expect(vi.mocked(q.insertApprUploads).mock.calls[0][0][0]).toMatchObject({ learnerId: LRN, ownerId: 'u-tutor' });
  });

  it('a learner cannot presign FEEDBACK (even on their own evidence)', async () => {
    await expect(presignEvidenceUploads(learner, input())).rejects.toMatchObject({ statusCode: 403 });
    expect(q.insertApprUploads).not.toHaveBeenCalled();
  });

  it('needs an existing evidence', async () => {
    await expect(presignEvidenceUploads(tutor, input({ evidenceId: undefined }))).rejects.toMatchObject({
      statusCode: 400
    });
    vi.mocked(q.getApprEvidence).mockResolvedValue(null as never);
    await expect(presignEvidenceUploads(tutor, input())).rejects.toMatchObject({ statusCode: 404 });
  });

  it('an unrelated tutor is refused', async () => {
    vi.mocked(isTutorAllocatedToLearner).mockResolvedValue(false);
    await expect(presignEvidenceUploads(tutor, input())).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('learner files never reach the feedback namespace', () => {
  it('create refuses a feedback key in files', async () => {
    await expect(
      createEvidence(learner, ENR, createInput({ evidenceId: EV, files: [fbFile()] }) as never)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('update refuses a feedback key in files (staff too)', async () => {
    for (const actor of [learner, admin]) {
      await expect(updateEvidence(actor, EV, { files: [fbFile()] })).rejects.toMatchObject({ statusCode: 400 });
    }
  });

  it('update never writes feedbackFiles, and a resubmission keeps them', async () => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('REFERRED', { feedbackFiles: [stored()] }) as never);
    const res = await updateEvidence(learner, EV, { title: 'Fixed' });
    const patch = vi.mocked(q.updateApprEvidence).mock.calls[0][2];
    expect(patch).toMatchObject({ status: 'SUBMITTED', title: 'Fixed' });
    expect(patch).not.toHaveProperty('feedbackFiles');
    expect(res.evidence.status).toBe('SUBMITTED');
  });
});

describe('review stores feedback files', () => {
  it('stores validated feedback files and tracks the uploads in the same tx', async () => {
    await reviewEvidence(tutor, EV, { decision: 'REFER', criterionIds: [], feedbackFiles: [fbFile()] });
    const patch = vi.mocked(q.updateApprEvidence).mock.calls[0][2];
    expect(patch.feedbackFiles).toEqual([expect.objectContaining({ key: FB_KEY, uploadedBy: 'u-tutor' })]);
    expect(vi.mocked(q.markUploadsAttached).mock.calls[0][0]).toEqual([FB_KEY]);
  });

  it('the written feedback note carries the NEW status (what the tutor feedback card reads)', async () => {
    await reviewEvidence(tutor, EV, {
      decision: 'REFER',
      criterionIds: [],
      note: { body: 'Add dates please', kind: 'GENERAL' }
    });
    const general = vi
      .mocked(q.insertEvidenceNote)
      .mock.calls.map((c) => c[1])
      .find((n) => n.kind === 'GENERAL');
    expect(general).toMatchObject({ body: 'Add dates please', statusAtTime: 'REFERRED' });
  });

  it('omitting feedbackFiles keeps the existing ones', async () => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('SUBMITTED', { feedbackFiles: [stored()] }) as never);
    await reviewEvidence(tutor, EV, { decision: 'REFER', criterionIds: [] });
    expect(vi.mocked(q.updateApprEvidence).mock.calls[0][2]).not.toHaveProperty('feedbackFiles');
    expect(q.markUploadsRemoved).not.toHaveBeenCalled();
  });

  it('an empty list clears them and marks the dropped upload removed', async () => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('SUBMITTED', { feedbackFiles: [stored()] }) as never);
    await reviewEvidence(tutor, EV, { decision: 'REFER', criterionIds: [], feedbackFiles: [] });
    expect(vi.mocked(q.updateApprEvidence).mock.calls[0][2].feedbackFiles).toEqual([]);
    expect(vi.mocked(q.markUploadsRemoved).mock.calls[0][0]).toEqual([FB_KEY]);
  });

  it('rejects keys outside the feedback prefix and keys without a live upload', async () => {
    await expect(
      reviewEvidence(tutor, EV, {
        decision: 'REFER',
        criterionIds: [],
        feedbackFiles: [fbFile(`apprenticeship/${PROG}/${LRN}/${EV}/plain.pdf`)]
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    vi.mocked(q.filterUploadKeysInOrg).mockResolvedValue([]);
    await expect(
      reviewEvidence(tutor, EV, { decision: 'REFER', criterionIds: [], feedbackFiles: [fbFile()] })
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('PUT feedback-files (setEvidenceFeedbackFiles)', () => {
  it('is refused while the evidence is SUBMITTED', async () => {
    await expect(setEvidenceFeedbackFiles(tutor, EV, { files: [fbFile()] })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a learner cannot call it', async () => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(evidence('ACCEPTED') as never);
    await expect(setEvidenceFeedbackFiles(learner, EV, { files: [fbFile()] })).rejects.toMatchObject({
      statusCode: 403
    });
  });

  it.each(['ACCEPTED', 'REFERRED'])(
    'replaces the list on %s, writes an AUDIT note and tells the learner',
    async (status) => {
      vi.mocked(q.getApprEvidence).mockResolvedValue(evidence(status) as never);
      await setEvidenceFeedbackFiles(tutor, EV, { files: [fbFile()] });
      expect(vi.mocked(q.updateApprEvidence).mock.calls[0][2].feedbackFiles).toHaveLength(1);
      expect(vi.mocked(q.updateApprEvidence).mock.calls[0][3]).toBe(status);
      expect(vi.mocked(q.insertEvidenceNote).mock.calls[0][1]).toMatchObject({
        kind: 'AUDIT',
        body: 'Feedback document added'
      });
      expect(notifyEvidenceFeedback).toHaveBeenCalledTimes(1);
      expect(notifyEvidenceFeedback).toHaveBeenCalledWith({
        actorId: expect.any(String),
        evidenceId: EV,
        learnerId: LRN
      });
      expect(notifyEvidenceReviewed).not.toHaveBeenCalled();
    }
  );

  it('a second change says "updated", marks dropped uploads removed and does not re-notify when nothing was added', async () => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(
      evidence('ACCEPTED', { feedbackFiles: [stored(), stored(FB_KEY2)] }) as never
    );
    await setEvidenceFeedbackFiles(tutor, EV, { files: [fbFile()] });
    expect(vi.mocked(q.insertEvidenceNote).mock.calls[0][1].body).toBe('Feedback documents updated');
    expect(vi.mocked(q.markUploadsRemoved).mock.calls[0][0]).toEqual([FB_KEY2]);
    expect(notifyEvidenceFeedback).not.toHaveBeenCalled();
  });
});

describe('signEvidenceDownloads covers feedback files', () => {
  beforeEach(() => {
    vi.mocked(q.getApprEvidence).mockResolvedValue(
      evidence('ACCEPTED', {
        files: [{ key: `apprenticeship/${PROG}/${LRN}/${EV}/a.pdf`, name: 'a.pdf' }],
        feedbackFiles: [stored()]
      }) as never
    );
  });

  it('the learner can download feedback on their own evidence, together with their files', async () => {
    const res = await signEvidenceDownloads(learner, EV, [FB_KEY, `apprenticeship/${PROG}/${LRN}/${EV}/a.pdf`]);
    expect(res).toHaveLength(2);
  });

  it('another learner cannot (404: the evidence is invisible to them)', async () => {
    await expect(signEvidenceDownloads(otherLearner, EV, [FB_KEY])).rejects.toMatchObject({ statusCode: 404 });
  });

  it('an unrelated tutor cannot', async () => {
    vi.mocked(isTutorAllocatedToLearner).mockResolvedValue(false);
    await expect(signEvidenceDownloads(tutor, EV, [FB_KEY])).rejects.toMatchObject({ statusCode: 404 });
  });

  it('a key that is on neither list is refused', async () => {
    await expect(signEvidenceDownloads(learner, EV, [`${FB_PREFIX}other.pdf`])).rejects.toMatchObject({
      statusCode: 403
    });
  });
});
