import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@cio/db/actor';

// Gecko Apprenticeships round 3 — review documents: staff attach the written-up review record at any time except on a
// CANCELLED review (even once signed / COMPLETE, bypassing the content locks); the apprentice can only download their own.

vi.mock('@cio/db/queries/apprenticeship', () => ({
  isProgrammeTutor: vi.fn(async () => false),
  isProgrammeTutorOfLinked: vi.fn(async () => false),
  getApprEnrolment: vi.fn(),
  getApprProgramme: vi.fn(),
  getApprReview: vi.fn(),
  insertApprReview: vi.fn(),
  listReviewsForEnrolment: vi.fn(async () => []),
  updateApprReviewIfUnchanged: vi.fn(),
  countOpenReviews: vi.fn(async () => 0),
  insertFirstReviewIfNone: vi.fn(async () => true),
  insertApprUploads: vi.fn(async () => undefined),
  filterUploadKeysInOrg: vi.fn(async (_org: string, keys: string[]) => keys),
  markUploadsAttached: vi.fn(async () => undefined),
  markUploadsRemoved: vi.fn(async () => undefined)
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
  todayIso: (now: Date = new Date()) => now.toISOString().slice(0, 10),
  buildEnrolmentProgress: vi.fn()
}));
vi.mock('@api/services/apprenticeship/enrolment', () => ({ toProgressSummary: vi.fn() }));
vi.mock('@api/services/apprenticeship/notifications', () => ({
  notifyReviewReadyToSign: vi.fn(async () => undefined),
  notifyReviewDocument: vi.fn(async () => undefined),
  notifySafely: async (_l: string, fn: () => Promise<void>) => fn()
}));
vi.mock('@cio/core/utils/s3', () => ({
  generateDocumentUploadPresignedUrl: vi.fn(async () => 'https://upload.test/put'),
  generateDocumentDownloadPresignedUrls: vi.fn(async (keys: string[]) =>
    Object.fromEntries(keys.map((k) => [k, `https://dl.test/${k}`]))
  )
}));
vi.mock('@cio/core/config/upload-limits', () => ({
  getUploadLimits: () => ({ documentBytes: 10_000_000, imageBytes: 10_000_000, videoBytes: 100_000_000 })
}));

import * as q from '@cio/db/queries/apprenticeship';
import { notifyReviewDocument } from '@api/services/apprenticeship/notifications';
import { presignReviewFiles, setReviewFiles, signReviewDownloads } from '@api/services/apprenticeship/reviews';

const ORG = 'org-1';
const PROG = '11111111-1111-4111-8111-111111111111';
const LRN = '22222222-2222-4222-8222-222222222222';
const LRN2 = '23232323-2323-4232-8232-232323232323';
const ENR = '33333333-3333-4333-8333-333333333333';
const REV = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_REV = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const admin = { authenticated: true, userId: 'u-admin', role: 'ADMIN', status: 'ACTIVE', orgId: ORG } as Actor;
const self = { authenticated: true, userId: LRN, role: 'LEARNER', status: 'ACTIVE', orgId: ORG } as Actor;
const otherLearner = { authenticated: true, userId: LRN2, role: 'LEARNER', status: 'ACTIVE', orgId: ORG } as Actor;

const UPDATED = '2026-05-01T10:00:00.000Z';
const OWN_KEY = `apprenticeship/${PROG}/${LRN}/reviews/${REV}/abc-record.pdf`;
const FOREIGN_KEY = `apprenticeship/${PROG}/${LRN}/reviews/${OTHER_REV}/abc-record.pdf`;
const existing = {
  key: OWN_KEY,
  name: 'record.pdf',
  size: 10,
  type: 'application/pdf',
  uploadedBy: 'u-admin',
  uploadedAt: UPDATED
};

const review = (over: Record<string, unknown> = {}) => ({
  id: REV,
  organizationId: ORG,
  enrolmentId: ENR,
  status: 'COMPLETE',
  tutorSignedAt: UPDATED,
  learnerSignedAt: UPDATED,
  employerSignedAt: UPDATED,
  files: [],
  updatedAt: UPDATED,
  ...over
});

function givenReview(row: Record<string, unknown>) {
  vi.mocked(q.getApprReview).mockResolvedValue(row as never);
  vi.mocked(q.updateApprReviewIfUnchanged).mockImplementation((async (
    _tx: unknown,
    _id: string,
    _e: string,
    patch: object
  ) => ({ ...row, ...patch })) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(q.getApprEnrolment).mockResolvedValue({
    id: ENR,
    organizationId: ORG,
    programmeId: PROG,
    learnerId: LRN,
    startDate: '2026-01-01'
  } as never);
  vi.mocked(q.filterUploadKeysInOrg).mockImplementation((async (_o: string, keys: string[]) => keys) as never);
  givenReview(review());
});

const file = (key: string) => ({ key, name: 'record.pdf', size: 10, type: 'application/pdf' });

describe('review documents', () => {
  it('staff can attach a document to a COMPLETE (fully signed) review, and it is audited + marked attached', async () => {
    const out = await setReviewFiles(admin, REV, { files: [file(OWN_KEY)], expectedUpdatedAt: UPDATED });
    expect(out.files).toHaveLength(1);
    expect(out.files[0]).toMatchObject({ key: OWN_KEY, uploadedBy: 'u-admin' });
    expect(q.markUploadsAttached).toHaveBeenCalledWith([OWN_KEY], { tx: true });
    expect(notifyReviewDocument).toHaveBeenCalledTimes(1);
    expect(notifyReviewDocument).toHaveBeenCalledWith({ reviewId: REV, learnerId: LRN, actorId: 'u-admin' });
  });

  it('presign works on a signed review for staff', async () => {
    const out = await presignReviewFiles(admin, REV, {
      files: [{ name: 'record.pdf', type: 'application/pdf', size: 5 }]
    });
    expect(out.files[0].key.startsWith(`apprenticeship/${PROG}/${LRN}/reviews/${REV}/`)).toBe(true);
    expect(q.insertApprUploads).toHaveBeenCalled();
  });

  it('a CANCELLED review rejects presign and file changes', async () => {
    givenReview(review({ status: 'CANCELLED' }));
    await expect(
      presignReviewFiles(admin, REV, { files: [{ name: 'a.pdf', type: 'application/pdf' }] })
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(setReviewFiles(admin, REV, { files: [file(OWN_KEY)] })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('the apprentice cannot presign or change documents', async () => {
    await expect(
      presignReviewFiles(self, REV, { files: [{ name: 'a.pdf', type: 'application/pdf' }] })
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(setReviewFiles(self, REV, { files: [file(OWN_KEY)] })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('a key under another review prefix is rejected', async () => {
    await expect(setReviewFiles(admin, REV, { files: [file(FOREIGN_KEY)] })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('a removed upload key cannot be re-attached (lookup is scoped to the learner and excludes removed rows)', async () => {
    vi.mocked(q.filterUploadKeysInOrg).mockImplementationOnce((async (
      _o: string,
      keys: string[],
      opts?: { notRemoved?: boolean }
    ) => (opts?.notRemoved ? [] : keys)) as never);
    await expect(setReviewFiles(admin, REV, { files: [file(OWN_KEY)] })).rejects.toMatchObject({ statusCode: 400 });
    expect(q.filterUploadKeysInOrg).toHaveBeenCalledWith(ORG, [OWN_KEY], { learnerId: LRN, notRemoved: true });
  });

  it('a key without a live upload row is rejected', async () => {
    vi.mocked(q.filterUploadKeysInOrg).mockResolvedValueOnce([]);
    await expect(setReviewFiles(admin, REV, { files: [file(OWN_KEY)] })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('a stale expectedUpdatedAt is a 409', async () => {
    await expect(
      setReviewFiles(admin, REV, { files: [file(OWN_KEY)], expectedUpdatedAt: '2026-04-01T00:00:00.000Z' })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('removing a document marks its upload removed', async () => {
    givenReview(review({ files: [existing] }));
    const out = await setReviewFiles(admin, REV, { files: [] });
    expect(out.files).toEqual([]);
    expect(q.markUploadsRemoved).toHaveBeenCalledWith([OWN_KEY], { tx: true });
    expect(notifyReviewDocument).not.toHaveBeenCalled();
  });

  it('the apprentice can download their own review document; another learner cannot; unknown keys are refused', async () => {
    givenReview(review({ files: [existing] }));
    await expect(signReviewDownloads(self, REV, { keys: [OWN_KEY] })).resolves.toHaveProperty([OWN_KEY]);
    await expect(signReviewDownloads(otherLearner, REV, { keys: [OWN_KEY] })).rejects.toMatchObject({
      statusCode: 404
    });
    await expect(signReviewDownloads(self, REV, { keys: [FOREIGN_KEY] })).rejects.toMatchObject({ statusCode: 403 });
    await expect(signReviewDownloads(admin, REV, { keys: [OWN_KEY] })).resolves.toBeTruthy();
  });
});
