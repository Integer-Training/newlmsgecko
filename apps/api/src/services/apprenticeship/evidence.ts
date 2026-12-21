import { randomUUID } from 'node:crypto';

import { AppError, ErrorCodes } from '@api/utils/errors';
import {
  assertEnrolmentWritable,
  assertStaff,
  canAccessLearner,
  getEnrolmentForActor,
  isStaff,
  requireAuthed
} from '@api/services/apprenticeship/access';
import {
  notifyGatewayReadyOrRelease,
  notifyEvidenceFeedback,
  notifyEvidenceReviewed,
  notifyEvidenceSubmitted,
  notifySafely
} from '@api/services/apprenticeship/notifications';
import { toProgressSummary } from '@api/services/apprenticeship/enrolment';
import { lockApprenticeshipPair } from '@api/services/apprenticeship/pair-lock';
import { recomputeEnrolment } from '@api/services/apprenticeship/progress';
import {
  assertActiveType,
  assertAllowedFile,
  assertCriteriaInProgrammes,
  assertCriteriaMappable,
  getPairProgrammes
} from '@api/services/apprenticeship/checks';
import { assertTaskForEvidence, syncTaskStatuses } from '@api/services/apprenticeship/tasks';
import type { Actor } from '@cio/db/actor';
import { recordAudit } from '@cio/db/audit';
import { runInTransaction } from '@cio/db/drizzle';
import {
  countTasksForCriterion,
  filterCriterionIdsInProgramme,
  filterUploadKeysInOrg,
  getApprEnrolment,
  getApprEnrolmentByProgrammeLearner,
  getApprEvidence,
  getResource,
  insertApprEvidence,
  insertApprUploads,
  insertEvidenceNote,
  listApprEvidenceTypes,
  listEvidenceCriteriaDetail,
  listEvidenceForCriterion,
  listEvidenceForLearner,
  listEvidenceMappings,
  listEvidenceNotes,
  listToMark,
  markUploadsAttached,
  markUploadsRemoved,
  replaceEvidenceCriteria,
  updateApprEvidence,
  type ApprEvidenceFile,
  type ApprEvidenceRow
} from '@cio/db/queries/apprenticeship';
import {
  apprenticeshipEvidenceFeedbackKeyPrefix,
  apprenticeshipEvidenceKeyPrefix,
  generateApprenticeshipEvidenceFeedbackFileKey,
  generateApprenticeshipEvidenceFileKey
} from '@cio/core/utils/upload';
import { generateDocumentDownloadPresignedUrls, generateDocumentUploadPresignedUrl } from '@cio/core/utils/s3';
import {
  APPR_EVIDENCE_STATUS_LABELS,
  type ApprEvidenceStatus,
  type ApprNoteKind
} from '@cio/utils/constants/apprenticeship';
import { isUniqueConstraintViolation } from '@cio/utils/errors';
import type {
  EvidenceCreateInput,
  EvidenceFeedbackFilesInput,
  EvidenceFileInput,
  EvidenceNoteCreateInput,
  EvidencePresignInput,
  EvidenceReviewInput,
  EvidenceUpdateInput
} from '@cio/utils/validation/apprenticeship';

// Gecko Apprenticeships — evidence. State machine:
//   create            → SUBMITTED (learner, or staff by default) or ACCEPTED (staff may add it already accepted)
//   SUBMITTED         → ACCEPTED | REFERRED     (review by ADMIN or the allocated TUTOR)
//   REFERRED          → SUBMITTED               (the learner edits and resubmits; no staff review while it waits)
//   ACCEPTED          → REFERRED                (reopen — ADMIN only, via review REFER)
// Only ACCEPTED counts towards progress, so every write recomputes the learner's cache in the SAME transaction.
// Visibility is the enrolment access rule (access.ts); a learner may only edit their own SUBMITTED/REFERRED evidence.
// Files go to the private bucket under apprenticeship/{programmeId}/{learnerId}/{evidenceId}/ — presign issues the
// keys (and the evidence id), create/update verify every key is under that exact prefix before saving it.
// Linked Diploma + Standard pair: evidence is HOMED on one enrolment (programme_id, file prefix) but may map to the
// criteria of either qualification. The criterion's programme decides whose progress it counts for; every write
// recomputes BOTH enrolments in the same transaction (recomputeEnrolment hops to the counterpart), and the apprentice's
// end-point-assessment lock is the CARRIER's gateway_passed_at.

const notFound = () => new AppError('Evidence not found', ErrorCodes.NOT_FOUND, 404);
const badRequest = (message: string, field?: string) => new AppError(message, ErrorCodes.VALIDATION_ERROR, 400, field);

// ── State machine (pure) ──

/** The status a review moves evidence to, or the error explaining why that review is not allowed. */
export function reviewTransition(
  current: ApprEvidenceStatus,
  decision: 'ACCEPT' | 'REFER',
  role: 'ADMIN' | 'TUTOR' | string
): ApprEvidenceStatus {
  if (current === 'SUBMITTED') return decision === 'ACCEPT' ? 'ACCEPTED' : 'REFERRED';
  if (current === 'ACCEPTED') {
    if (decision === 'ACCEPT') throw new AppError('This evidence is already accepted', ErrorCodes.CONFLICT, 409);
    if (role !== 'ADMIN') {
      throw new AppError('Only an admin can reopen accepted evidence', ErrorCodes.FORBIDDEN, 403);
    }
    return 'REFERRED';
  }
  throw new AppError('This evidence is waiting for the learner to resubmit', ErrorCodes.CONFLICT, 409);
}

/** What editing does to the status: a learner editing REFERRED evidence resubmits it; everything else stays. */
export function statusAfterEdit(current: ApprEvidenceStatus, editorIsLearner: boolean): ApprEvidenceStatus {
  return editorIsLearner && current === 'REFERRED' ? 'SUBMITTED' : current;
}

function asStatus(value: string): ApprEvidenceStatus {
  return value as ApprEvidenceStatus;
}

// ── Loading + checks ──

async function loadEvidenceForActor(actor: Actor, evidenceId: string): Promise<ApprEvidenceRow> {
  requireAuthed(actor);
  const evidence = await getApprEvidence(evidenceId);
  if (!evidence || !(await canAccessLearner(actor, evidence.organizationId, evidence.learnerId, evidence.programmeId)))
    throw notFound();
  return evidence;
}

/** Staff (already scoped by access) may edit anything; a learner only their own SUBMITTED/REFERRED evidence. */
function assertCanEdit(actor: Actor, evidence: ApprEvidenceRow): void {
  if (isStaff(actor)) return;
  const a = requireAuthed(actor);
  if (a.userId !== evidence.learnerId || !['SUBMITTED', 'REFERRED'].includes(evidence.status)) {
    throw new AppError('This evidence can no longer be edited', ErrorCodes.FORBIDDEN, 403);
  }
}

function canReview(actor: Actor, evidence: ApprEvidenceRow): boolean {
  if (!isStaff(actor)) return false;
  if (evidence.status === 'SUBMITTED') return true;
  return evidence.status === 'ACCEPTED' && actor.authenticated && actor.role === 'ADMIN';
}

/** Keys must sit under this evidence's own prefix (or already be on the row) — blocks key injection across learners. */
async function assertFileKeys(
  files: EvidenceFileInput[],
  prefix: string,
  scope: { organizationId: string; learnerId: string },
  existing: ApprEvidenceFile[] = [],
  /** Evidence files must never point into the reviewer-feedback namespace (it sits under the evidence prefix). */
  forbiddenPrefix?: string,
  field = 'files'
): Promise<void> {
  const owned = new Set(existing.map((f) => f.key));
  for (const f of files) {
    if ((forbiddenPrefix && f.key.startsWith(forbiddenPrefix)) || (!owned.has(f.key) && !f.key.startsWith(prefix)))
      throw badRequest('Invalid file reference for this evidence', field);
    assertAllowedFile(f);
  }
  // NEW keys must still be a live upload issued to this learner (the clean-up job may have collected an old one).
  const fresh = files.filter((f) => !owned.has(f.key)).map((f) => f.key);
  if (fresh.length === 0) return;
  const live = new Set(
    await filterUploadKeysInOrg(scope.organizationId, fresh, { learnerId: scope.learnerId, notRemoved: true })
  );
  if (fresh.some((k) => !live.has(k))) {
    throw badRequest('This file upload has expired — please upload it again', field);
  }
}

function toStoredFiles(
  files: EvidenceFileInput[],
  existing: ApprEvidenceFile[],
  uploadedBy: string
): ApprEvidenceFile[] {
  const byKey = new Map(existing.map((f) => [f.key, f]));
  const now = new Date().toISOString();
  return files.map(
    (f) => byKey.get(f.key) ?? { key: f.key, name: f.name, size: f.size, type: f.type, uploadedBy, uploadedAt: now }
  );
}

function feedbackKeysDropped(existing: ApprEvidenceFile[], next: { key: string }[]): string[] {
  const kept = new Set(next.map((f) => f.key));
  return existing.map((f) => f.key).filter((k) => !kept.has(k));
}

const atEpa = () => new AppError('Your apprenticeship is at end-point assessment', ErrorCodes.FORBIDDEN, 403);

/**
 * Once the gateway is confirmed the apprentice is at end-point assessment: they can no longer add or change evidence.
 * The gateway belongs to the CARRIER of a linked pair, so for a component enrolment the carrier's date decides.
 */
async function assertLearnerMayAddEvidence(
  actor: Actor,
  enrolment: { gatewayPassedAt?: string | null; primaryEnrolmentId?: string | null } | null | undefined
) {
  if (isStaff(actor) || !enrolment) return;
  const carrier = enrolment.primaryEnrolmentId ? await getApprEnrolment(enrolment.primaryEnrolmentId) : enrolment;
  if (carrier?.gatewayPassedAt) throw atEpa();
}

/** The learner just became ready for the gateway (claimed inside the transaction): tell tutors + admins, non-fatally. */
async function notifyIfGatewayReady(
  detail: { gatewayReadyClaimed?: boolean; gatewayReadyEnrolmentId?: string } | null | undefined,
  enrolment: { id: string; learnerId: string; organizationId: string } | null | undefined
) {
  if (!detail?.gatewayReadyClaimed || !enrolment) return;
  await notifyGatewayReadyOrRelease({
    // The gateway is the carrier's: a component's recompute reports which enrolment was actually claimed.
    enrolmentId: detail.gatewayReadyEnrolmentId ?? enrolment.id,
    learnerId: enrolment.learnerId,
    organizationId: enrolment.organizationId
  });
}

/**
 * FIRST step of every evidence write transaction: take the pair lock (enrolment + linked counterpart, id order, shared
 * with the OTJ log writes and the pair recompute so no two writers can lock in opposite order), THEN re-check the
 * end-point-assessment lock for an apprentice: a gateway confirmed between the first check and this write wins, and the
 * apprentice's write is refused. The carrier's gateway_passed_at is the one that counts. Staff take the lock too (the
 * lock order must be the same for everyone) but are never refused.
 */
async function lockPairAndAssertOpen(
  tx: Parameters<Parameters<typeof runInTransaction>[0]>[0],
  actor: Actor,
  enrolmentId: string | null | undefined
) {
  if (!enrolmentId) return;
  const { carrier } = await lockApprenticeshipPair(tx, enrolmentId);
  if (!isStaff(actor) && carrier?.gatewayPassedAt) throw atEpa();
}

function noteKindFor(actor: Actor, requested: ApprNoteKind | undefined): ApprNoteKind {
  // AUDIT is the system trail; only staff may write one by hand.
  return isStaff(actor) ? (requested ?? 'GENERAL') : 'GENERAL';
}

// ── Reads ──

/** One qualification a piece of evidence is mapped to (a linked pair's evidence may map to both). */
export interface ApprMappedQualification {
  /** The learner's enrolment on that programme. */
  enrolmentId: string;
  programmeId: string;
  type: 'DIPLOMA' | 'STANDARD';
  title: string;
  /** Codes of the mapped criteria on that qualification, in programme order. */
  criterionCodes: string[];
}

/**
 * The Evidence tab. For a linked enrolment (either half) it returns the PAIR's evidence. Each row gains
 * `homeEnrolmentId` (the enrolment it was created on) and, for a linked pair, `mappedQualifications` (every
 * qualification of the pair the evidence maps to, home first, so the UI can show "Also counts towards..." /
 * "From Diploma|Standard"). For an unlinked enrolment `mappedQualifications` is [].
 */
export async function listEvidence(actor: Actor, enrolmentId: string, filter: { status?: string; typeKey?: string }) {
  const enrolment = await getEnrolmentForActor(actor, enrolmentId);
  const { programmeIds, linked } = await getPairProgrammes(enrolment);
  const rows = await listEvidenceForLearner(enrolment.organizationId, programmeIds, enrolment.learnerId, filter);
  const enrolmentByProgramme = new Map<string, string>([[enrolment.programmeId, enrolment.id]]);
  if (linked) enrolmentByProgramme.set(linked.programmeId, linked.id);

  const mappings = linked ? await listEvidenceMappings(rows.map((r) => r.id)) : [];
  const byEvidence = new Map<string, Map<string, ApprMappedQualification>>();
  for (const m of mappings) {
    const home = enrolmentByProgramme.get(m.programmeId);
    if (!home) continue; // a programme outside the pair (cannot happen: criteria are checked against the pair)
    const perProgramme = byEvidence.get(m.evidenceId) ?? new Map<string, ApprMappedQualification>();
    const entry = perProgramme.get(m.programmeId) ?? {
      enrolmentId: home,
      programmeId: m.programmeId,
      type: m.programmeType as 'DIPLOMA' | 'STANDARD',
      title: m.programmeTitle,
      criterionCodes: []
    };
    entry.criterionCodes.push(m.code);
    perProgramme.set(m.programmeId, entry);
    byEvidence.set(m.evidenceId, perProgramme);
  }
  return rows.map((r) => {
    const mapped = [...(byEvidence.get(r.id)?.values() ?? [])].sort(
      (a, b) => Number(b.programmeId === r.homeProgrammeId) - Number(a.programmeId === r.homeProgrammeId)
    );
    return {
      ...r,
      homeEnrolmentId: enrolmentByProgramme.get(r.homeProgrammeId) ?? enrolment.id,
      mappedQualifications: mapped
    };
  });
}

export async function getEvidenceDetail(actor: Actor, evidenceId: string) {
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  const [criteriaRows, notes, types, enrolment] = await Promise.all([
    listEvidenceCriteriaDetail(evidenceId),
    listEvidenceNotes(evidenceId),
    listApprEvidenceTypes(evidence.organizationId),
    getApprEnrolmentByProgrammeLearner(evidence.programmeId, evidence.learnerId)
  ]);

  // qualification → unit → criteria, in programme order (rows arrive ordered).
  const qualifications: {
    id: string;
    title: string;
    /** The programme this qualification belongs to (a pair's evidence can list two). */
    programmeId: string;
    programmeType: string;
    units: {
      id: string;
      code: string | null;
      title: string;
      criteria: { id: string; code: string; text: string; groupLabel: string | null; source: string }[];
    }[];
  }[] = [];
  for (const r of criteriaRows) {
    let q = qualifications.find((x) => x.id === r.qualificationId);
    if (!q) {
      qualifications.push(
        (q = {
          id: r.qualificationId,
          title: r.qualificationTitle,
          programmeId: r.programmeId,
          programmeType: r.programmeType,
          units: []
        })
      );
    }
    let u = q.units.find((x) => x.id === r.unitId);
    if (!u) q.units.push((u = { id: r.unitId, code: r.unitCode, title: r.unitTitle, criteria: [] }));
    u.criteria.push({ id: r.criterionId, code: r.code, text: r.text, groupLabel: r.groupLabel, source: r.source });
  }

  return {
    evidence: {
      ...evidence,
      feedbackFiles: evidence.feedbackFiles ?? [],
      resourceTitle: evidence.resourceId
        ? ((await getResource(evidence.resourceId, evidence.organizationId))?.title ?? null)
        : null,
      status: asStatus(evidence.status),
      statusLabel: APPR_EVIDENCE_STATUS_LABELS[asStatus(evidence.status)] ?? evidence.status,
      typeLabel: types.find((t) => t.key === evidence.typeKey)?.label ?? evidence.typeKey
    },
    criteria: qualifications,
    notes,
    // Lets a sheet opened without a portfolio (To mark, a notification) still presign file uploads.
    enrolmentId: enrolment?.id ?? null,
    permissions: {
      canEdit:
        isStaff(actor) ||
        (actor.authenticated &&
          actor.userId === evidence.learnerId &&
          ['SUBMITTED', 'REFERRED'].includes(evidence.status)),
      canReview: canReview(actor, evidence),
      /** Staff with access: may add / replace feedback documents after the decision. */
      canFeedback: isStaff(actor)
    }
  };
}

/**
 * The criterion popover: evidence of the learner mapped to this criterion (homed on either half of a linked pair) plus
 * `taskCount`, the number of tasks of the pair that target it (the Tasks tile). The criterion may belong to either
 * programme of the pair. Each item carries `homeEnrolmentId`.
 */
export async function listCriterionEvidence(actor: Actor, criterionId: string, enrolmentId: string) {
  const enrolment = await getEnrolmentForActor(actor, enrolmentId);
  const { programmeIds, linked } = await getPairProgrammes(enrolment);
  let criterionProgrammeId: string | null = null;
  for (const programmeId of programmeIds) {
    if ((await filterCriterionIdsInProgramme(programmeId, [criterionId])).length > 0) {
      criterionProgrammeId = programmeId;
      break;
    }
  }
  if (!criterionProgrammeId) throw new AppError('Criterion not found', ErrorCodes.NOT_FOUND, 404);
  const enrolmentByProgramme = new Map<string, string>([[enrolment.programmeId, enrolment.id]]);
  if (linked) enrolmentByProgramme.set(linked.programmeId, linked.id);
  const [rows, taskCount] = await Promise.all([
    listEvidenceForCriterion(criterionProgrammeId, enrolment.learnerId, criterionId),
    countTasksForCriterion(linked ? [enrolment.id, linked.id] : [enrolment.id], criterionId)
  ]);
  return {
    items: rows.map((r) => ({ ...r, homeEnrolmentId: enrolmentByProgramme.get(r.homeProgrammeId) ?? enrolment.id })),
    taskCount
  };
}

/** The marking queue: ADMIN → the org; TUTOR → allocated learners only (joined in the query). */
export async function listToMarkQueue(
  actor: Actor,
  query: { programmeId?: string; type?: 'DIPLOMA' | 'STANDARD'; page: number; pageSize: number }
) {
  const a = assertStaff(actor);
  const rows = await listToMark(
    {
      organizationId: a.orgId,
      programmeId: query.programmeId,
      type: query.type,
      restrictToTutorId: a.role === 'TUTOR' ? a.userId : undefined
    },
    { limit: query.pageSize, offset: (query.page - 1) * query.pageSize }
  );
  return {
    items: rows.map(({ total: _total, ...row }) => row),
    total: rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize
  };
}

// ── Uploads ──

export async function presignEvidenceUploads(actor: Actor, input: EvidencePresignInput) {
  const enrolment = await getEnrolmentForActor(actor, input.enrolmentId);
  await assertEnrolmentWritable(enrolment);
  const feedback = input.purpose === 'FEEDBACK';
  if (feedback) {
    // Reviewer feedback: staff only, for an existing piece of this learner's evidence they can review.
    assertStaff(actor);
    if (!input.evidenceId) throw badRequest('Feedback files need an existing evidence', 'evidenceId');
  } else {
    await assertLearnerMayAddEvidence(actor, enrolment);
  }

  let evidenceId = input.evidenceId;
  // Keys live under the evidence's HOME programme: the enrolment's own for a new piece, the piece's for an existing one.
  let homeProgrammeId = enrolment.programmeId;
  if (evidenceId) {
    const existing = await getApprEvidence(evidenceId);
    if (existing) {
      // Adding files to an existing piece: it must be this learner's, homed on this enrolment or its linked
      // counterpart (a pair's Evidence tab lists both), and editable by the caller.
      const { programmeIds } = await getPairProgrammes(enrolment);
      if (existing.learnerId !== enrolment.learnerId || !programmeIds.includes(existing.programmeId)) throw notFound();
      if (!feedback) assertCanEdit(actor, existing);
      homeProgrammeId = existing.programmeId;
    } else if (feedback) {
      throw notFound();
    }
  } else {
    evidenceId = randomUUID();
  }

  for (const f of input.files) assertAllowedFile(f);
  const files = await Promise.all(
    input.files.map(async (f) => {
      let key: string;
      try {
        key = feedback
          ? generateApprenticeshipEvidenceFeedbackFileKey(homeProgrammeId, enrolment.learnerId, evidenceId!, f.name)
          : generateApprenticeshipEvidenceFileKey(homeProgrammeId, enrolment.learnerId, evidenceId!, f.name);
      } catch {
        throw badRequest(`"${f.name}" needs a file extension`, 'files');
      }
      return { name: f.name, key, uploadUrl: await generateDocumentUploadPresignedUrl(key, f.type) };
    })
  );
  // Track every issued key so the daily clean-up can delete the ones that never reach a saved record.
  await insertApprUploads(
    files.map((f) => ({
      organizationId: enrolment.organizationId,
      learnerId: enrolment.learnerId,
      ownerId: actor.authenticated ? actor.userId : null,
      key: f.key
    }))
  );
  return { evidenceId, files };
}

/** Signed download URLs. Every key must be listed on THIS evidence row, which the caller can already see. */
export async function signEvidenceDownloads(actor: Actor, evidenceId: string, keys: string[]) {
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  const owned = new Set([...evidence.files, ...(evidence.feedbackFiles ?? [])].map((f) => f.key));
  if (!keys.every((k) => owned.has(k))) {
    throw new AppError('You do not have access to these files', ErrorCodes.FORBIDDEN, 403);
  }
  return generateDocumentDownloadPresignedUrls(keys);
}

// ── Writes ──

function audit(actor: Actor, action: string, entityId: string, metadata: Record<string, unknown> = {}) {
  return recordAudit({ actor, action, entityType: 'appr_evidence', entityId, metadata });
}

export async function createEvidence(actor: Actor, enrolmentId: string, input: EvidenceCreateInput) {
  const a = requireAuthed(actor);
  const enrolment = await getEnrolmentForActor(actor, enrolmentId);
  await assertEnrolmentWritable(enrolment);
  const staff = isStaff(a);
  await assertLearnerMayAddEvidence(actor, enrolment);
  const status: ApprEvidenceStatus = staff ? (input.status ?? 'SUBMITTED') : 'SUBMITTED';

  await assertActiveType(enrolment.organizationId, input.typeKey);
  // Criteria may come from either qualification of a linked pair (one upload can count towards both).
  const pair = await getPairProgrammes(enrolment);
  const criterionIds = await assertCriteriaInProgrammes(pair.programmeIds, input.criterionIds);
  await assertCriteriaMappable(enrolment, pair.programmeIds, criterionIds);
  // Criteria are optional, except on evidence that is created already passed (it counts towards progress).
  if (status === 'ACCEPTED' && criterionIds.length === 0) {
    throw badRequest('Choose at least one criterion for evidence that is already passed', 'criterionIds');
  }

  if (input.files.length > 0 && !input.evidenceId) throw badRequest('Upload the files before saving', 'files');
  const evidenceId = input.evidenceId ?? randomUUID();
  await assertFileKeys(
    input.files,
    apprenticeshipEvidenceKeyPrefix(enrolment.programmeId, enrolment.learnerId, evidenceId),
    enrolment,
    [],
    apprenticeshipEvidenceFeedbackKeyPrefix(enrolment.programmeId, enrolment.learnerId, evidenceId)
  );

  if (input.taskId) await assertTaskForEvidence(input.taskId, enrolment);
  if (input.resourceId) {
    await assertResourceForEvidence({
      organizationId: enrolment.organizationId,
      resourceId: input.resourceId,
      programmeIds: pair.programmeIds,
      allowArchived: false,
      blockedProgrammeIds: staff ? [] : withdrawnProgrammeIds(enrolment, pair.linked)
    });
  }

  const reviewedNow = status === 'ACCEPTED';
  let result: { evidence: ApprEvidenceRow; detail: Awaited<ReturnType<typeof recomputeEnrolment>> };
  try {
    result = await runInTransaction(async (tx) => {
      await lockPairAndAssertOpen(tx, actor, enrolment.id);
      const evidence = await insertApprEvidence(tx, {
        id: evidenceId,
        organizationId: enrolment.organizationId,
        programmeId: enrolment.programmeId,
        learnerId: enrolment.learnerId,
        title: input.title,
        details: input.details,
        typeKey: input.typeKey,
        minutes: input.minutes,
        includeOtj: input.includeOtj,
        status,
        taskId: input.taskId ?? null,
        resourceId: input.resourceId ?? null,
        files: toStoredFiles(input.files, [], a.userId),
        createdBy: a.userId,
        reviewedBy: reviewedNow ? a.userId : null,
        reviewedAt: reviewedNow ? new Date().toISOString() : null
      });
      await replaceEvidenceCriteria(tx, evidenceId, criterionIds, staff ? 'STAFF' : 'LEARNER');
      await markUploadsAttached(
        input.files.map((f) => f.key),
        tx
      );
      await insertEvidenceNote(tx, {
        evidenceId,
        authorId: a.userId,
        kind: 'AUDIT',
        body: `Evidence added as ${APPR_EVIDENCE_STATUS_LABELS[status]}`,
        statusAtTime: status
      });
      if (input.note) {
        await insertEvidenceNote(tx, {
          evidenceId,
          authorId: a.userId,
          kind: noteKindFor(a, input.note.kind),
          body: input.note.body,
          statusAtTime: status
        });
      }
      await syncTaskStatuses(tx, [input.taskId]);
      return { evidence, detail: await recomputeEnrolment(tx, enrolment.id, { claimGatewayReady: true }) };
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      throw new AppError('This evidence has already been saved', ErrorCodes.CONFLICT, 409);
    }
    throw error;
  }

  await notifyIfGatewayReady(result.detail, enrolment);
  await audit(actor, 'appr.evidence.created', evidenceId, {
    programmeId: enrolment.programmeId,
    learnerId: enrolment.learnerId,
    status,
    criteria: criterionIds.length,
    files: input.files.length
  });
  // The apprentice's own upload goes to their tutor(s) to mark; staff evidence added as Accepted tells the apprentice.
  if (!staff) {
    await notifySafely('evidence submitted', () =>
      notifyEvidenceSubmitted({
        evidenceId,
        learnerId: enrolment.learnerId,
        enrolmentId: enrolment.id,
        pairEnrolmentId: pair.linked?.id ?? null
      })
    );
  } else if (status === 'ACCEPTED') {
    await notifySafely('evidence accepted', () =>
      notifyEvidenceReviewed({ evidenceId, learnerId: enrolment.learnerId, outcome: 'ACCEPTED', actorId: a.userId })
    );
  }
  return { evidence: result.evidence, summary: result.detail ? toProgressSummary(result.detail) : null };
}

export async function updateEvidence(actor: Actor, evidenceId: string, input: EvidenceUpdateInput) {
  const a = requireAuthed(actor);
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  assertCanEdit(actor, evidence);
  const staff = isStaff(a);

  if (input.typeKey !== undefined && input.typeKey !== evidence.typeKey) {
    await assertActiveType(evidence.organizationId, input.typeKey);
  }
  const enrolment = await getApprEnrolmentByProgrammeLearner(evidence.programmeId, evidence.learnerId);
  if (enrolment) await assertEnrolmentWritable(enrolment);
  const pair = enrolment ? await getPairProgrammes({ id: enrolment.id, programmeId: evidence.programmeId }) : null;
  const criterionIds = input.criterionIds
    ? await assertCriteriaInProgrammes(pair?.programmeIds ?? [evidence.programmeId], input.criterionIds)
    : undefined;
  if (criterionIds && criterionIds.length === 0 && evidence.status === 'ACCEPTED') {
    throw badRequest('Passed evidence needs at least one criterion', 'criterionIds');
  }
  if (input.files) {
    await assertFileKeys(
      input.files,
      apprenticeshipEvidenceKeyPrefix(evidence.programmeId, evidence.learnerId, evidence.id),
      evidence,
      evidence.files,
      apprenticeshipEvidenceFeedbackKeyPrefix(evidence.programmeId, evidence.learnerId, evidence.id)
    );
  }

  const nextStatus = statusAfterEdit(asStatus(evidence.status), !staff);
  const resubmitted = nextStatus !== evidence.status;
  const { note, criterionIds: _ids, files, ...fields } = input;
  const patch = {
    ...fields,
    ...(files ? { files: toStoredFiles(files, evidence.files, a.userId) } : {}),
    status: nextStatus
  };

  await assertLearnerMayAddEvidence(actor, enrolment);
  // Linking to a (different) task: it must belong to this learner + programme. The old task is re-synced too.
  if (input.taskId) await assertTaskForEvidence(input.taskId, evidence);
  if (input.resourceId && input.resourceId !== evidence.resourceId) {
    await assertResourceForEvidence({
      organizationId: evidence.organizationId,
      resourceId: input.resourceId,
      programmeIds: pair?.programmeIds ?? [evidence.programmeId],
      allowArchived: true,
      blockedProgrammeIds: staff || !enrolment ? [] : withdrawnProgrammeIds(enrolment, pair?.linked ?? null)
    });
  }
  const keptKeys = files?.map((f) => f.key) ?? [];
  const droppedKeys = files ? evidence.files.map((f) => f.key).filter((k) => !keptKeys.includes(k)) : [];
  const result = await runInTransaction(async (tx) => {
    await lockPairAndAssertOpen(tx, actor, enrolment?.id);
    // Conditional on the status we read: a concurrent review makes this a 409 instead of a silent overwrite.
    const updated = await updateApprEvidence(tx, evidenceId, patch, evidence.status);
    if (!updated)
      throw new AppError('This evidence was just reviewed — reload and try again', ErrorCodes.CONFLICT, 409);
    if (criterionIds) await replaceEvidenceCriteria(tx, evidenceId, criterionIds, staff ? 'STAFF' : 'LEARNER');
    if (files) {
      await markUploadsAttached(keptKeys, tx);
      await markUploadsRemoved(droppedKeys, tx);
    }
    await insertEvidenceNote(tx, {
      evidenceId,
      authorId: a.userId,
      kind: 'AUDIT',
      body: 'Evidence edited',
      statusAtTime: nextStatus
    });
    if (resubmitted) {
      await insertEvidenceNote(tx, {
        evidenceId,
        authorId: a.userId,
        kind: 'AUDIT',
        body: 'Evidence resubmitted',
        statusAtTime: nextStatus
      });
    }
    if (note) {
      await insertEvidenceNote(tx, {
        evidenceId,
        authorId: a.userId,
        kind: noteKindFor(a, note.kind),
        body: note.body,
        statusAtTime: nextStatus
      });
    }
    // A resubmission (or a re-link) changes which evidence is the latest for its task(s): keep the cache in step.
    await syncTaskStatuses(tx, [evidence.taskId, updated.taskId]);
    return {
      evidence: updated,
      detail: enrolment ? await recomputeEnrolment(tx, enrolment.id, { claimGatewayReady: true }) : null
    };
  });

  await notifyIfGatewayReady(result.detail, enrolment);
  await audit(actor, 'appr.evidence.updated', evidenceId, {
    fields: Object.keys(input),
    resubmitted
  });
  // Referred evidence fixed by the apprentice is back in the tutor's queue — tell them.
  if (resubmitted) {
    await notifySafely('evidence resubmitted', () =>
      notifyEvidenceSubmitted({
        evidenceId,
        learnerId: evidence.learnerId,
        enrolmentId: enrolment?.id ?? null,
        pairEnrolmentId: pair?.linked?.id ?? null
      })
    );
  }
  return { evidence: result.evidence, summary: result.detail ? toProgressSummary(result.detail) : null };
}

export async function reviewEvidence(actor: Actor, evidenceId: string, input: EvidenceReviewInput) {
  const a = assertStaff(actor);
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  const next = reviewTransition(asStatus(evidence.status), input.decision, a.role);

  if (input.decision === 'ACCEPT' && input.criterionIds.length === 0) {
    throw badRequest('Confirm at least one criterion before accepting', 'criterionIds');
  }
  const enrolment = await getApprEnrolmentByProgrammeLearner(evidence.programmeId, evidence.learnerId);
  if (enrolment) await assertEnrolmentWritable(enrolment);
  const feedbackInput = input.feedbackFiles;
  if (feedbackInput) {
    await assertFileKeys(
      feedbackInput,
      apprenticeshipEvidenceFeedbackKeyPrefix(evidence.programmeId, evidence.learnerId, evidence.id),
      evidence,
      evidence.feedbackFiles ?? [],
      undefined,
      'feedbackFiles'
    );
  }
  const criterionIds = input.criterionIds.length
    ? await assertCriteriaInProgrammes(
        enrolment
          ? (await getPairProgrammes({ id: enrolment.id, programmeId: evidence.programmeId })).programmeIds
          : [evidence.programmeId],
        input.criterionIds
      )
    : undefined;

  const result = await runInTransaction(async (tx) => {
    await lockPairAndAssertOpen(tx, a, enrolment?.id);
    const updated = await updateApprEvidence(
      tx,
      evidenceId,
      {
        status: next,
        reviewedBy: a.userId,
        reviewedAt: new Date().toISOString(),
        ...(feedbackInput
          ? { feedbackFiles: toStoredFiles(feedbackInput, evidence.feedbackFiles ?? [], a.userId) }
          : {})
      },
      evidence.status
    );
    if (!updated) throw new AppError('This evidence was just reviewed by someone else', ErrorCodes.CONFLICT, 409);
    if (criterionIds) await replaceEvidenceCriteria(tx, evidenceId, criterionIds, 'STAFF');
    if (feedbackInput) {
      await markUploadsAttached(
        feedbackInput.map((f) => f.key),
        tx
      );
      await markUploadsRemoved(feedbackKeysDropped(evidence.feedbackFiles ?? [], feedbackInput), tx);
    }
    await insertEvidenceNote(tx, {
      evidenceId,
      authorId: a.userId,
      kind: 'AUDIT',
      body: next === 'ACCEPTED' ? 'Evidence accepted' : 'Evidence referred',
      statusAtTime: next
    });
    if (input.note) {
      await insertEvidenceNote(tx, {
        evidenceId,
        authorId: a.userId,
        kind: noteKindFor(a, input.note.kind),
        body: input.note.body,
        statusAtTime: next
      });
    }
    await syncTaskStatuses(tx, [updated.taskId]);
    return {
      evidence: updated,
      detail: enrolment ? await recomputeEnrolment(tx, enrolment.id, { claimGatewayReady: true }) : null
    };
  });

  await notifyIfGatewayReady(result.detail, enrolment);
  await audit(actor, 'appr.evidence.reviewed', evidenceId, {
    decision: input.decision,
    from: evidence.status,
    to: next,
    criteria: criterionIds?.length ?? 0
  });
  await notifySafely('evidence reviewed', () =>
    notifyEvidenceReviewed({
      actorId: a.userId,
      evidenceId,
      learnerId: evidence.learnerId,
      outcome: next === 'ACCEPTED' ? 'ACCEPTED' : 'REFERRED'
    })
  );
  return { evidence: result.evidence, summary: result.detail ? toProgressSummary(result.detail) : null };
}

/**
 * Add / replace the reviewer's feedback documents AFTER the decision (ACCEPTED or REFERRED only; while it is SUBMITTED
 * the documents travel with the review itself). Staff scoped by access; the apprentice is told in-app.
 */
export async function setEvidenceFeedbackFiles(actor: Actor, evidenceId: string, input: EvidenceFeedbackFilesInput) {
  const a = assertStaff(actor);
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  if (!['ACCEPTED', 'REFERRED'].includes(evidence.status)) {
    throw new AppError(
      'Feedback documents can be changed once the evidence has been passed or referred',
      ErrorCodes.CONFLICT,
      409
    );
  }
  const enrolment = await getApprEnrolmentByProgrammeLearner(evidence.programmeId, evidence.learnerId);
  if (enrolment) await assertEnrolmentWritable(enrolment);
  const existing = evidence.feedbackFiles ?? [];
  await assertFileKeys(
    input.files,
    apprenticeshipEvidenceFeedbackKeyPrefix(evidence.programmeId, evidence.learnerId, evidence.id),
    evidence,
    existing,
    undefined,
    'files'
  );
  const existingKeys = new Set(existing.map((f) => f.key));
  const added = input.files.filter((f) => !existingKeys.has(f.key));
  const dropped = feedbackKeysDropped(existing, input.files);
  const stored = toStoredFiles(input.files, existing, a.userId);

  const updated = await runInTransaction(async (tx) => {
    await lockPairAndAssertOpen(tx, a, enrolment?.id);
    const row = await updateApprEvidence(tx, evidenceId, { feedbackFiles: stored }, evidence.status);
    if (!row) throw new AppError('This evidence was just changed — reload and try again', ErrorCodes.CONFLICT, 409);
    await markUploadsAttached(
      input.files.map((f) => f.key),
      tx
    );
    await markUploadsRemoved(dropped, tx);
    await insertEvidenceNote(tx, {
      evidenceId,
      authorId: a.userId,
      kind: 'AUDIT',
      body: existing.length === 0 && stored.length > 0 ? 'Feedback document added' : 'Feedback documents updated',
      statusAtTime: row.status
    });
    return row;
  });

  await audit(actor, 'appr.evidence.feedback_files', evidenceId, { files: stored.length, added: added.length });
  if (added.length > 0) {
    await notifySafely('evidence feedback', () =>
      notifyEvidenceFeedback({
        actorId: a.userId,
        evidenceId,
        learnerId: evidence.learnerId
      })
    );
  }
  return { evidence: updated };
}

export async function addEvidenceNote(actor: Actor, evidenceId: string, input: EvidenceNoteCreateInput) {
  const a = requireAuthed(actor);
  const evidence = await loadEvidenceForActor(actor, evidenceId);
  // Once at end-point assessment the apprentice can no longer add notes to their evidence either.
  const noteEnrolment = await getApprEnrolmentByProgrammeLearner(evidence.programmeId, evidence.learnerId);
  // Fail closed: with no enrolment the writable / end-point checks cannot run, so refuse rather than skip them.
  if (!noteEnrolment) throw new AppError('Learner portfolio not found', ErrorCodes.NOT_FOUND, 404);
  await assertEnrolmentWritable(noteEnrolment);
  await assertLearnerMayAddEvidence(actor, noteEnrolment);
  // A note changes no progress value, so there is no recompute — the transaction is just the client handle.
  const note = await runInTransaction((tx) =>
    insertEvidenceNote(tx, {
      evidenceId,
      authorId: a.userId,
      kind: noteKindFor(a, input.kind),
      body: input.body,
      statusAtTime: evidence.status
    })
  );
  await audit(actor, 'appr.evidence.note_added', evidenceId, { kind: note.kind });
  return note;
}

// ── Workbook link ──

function withdrawnProgrammeIds(
  enrolment: { programmeId: string; withdrawnAt?: string | null },
  linked: { programmeId: string; withdrawnAt?: string | null } | null
): string[] {
  const out: string[] = [];
  if (enrolment.withdrawnAt) out.push(enrolment.programmeId);
  if (linked?.withdrawnAt) out.push(linked.programmeId);
  return out;
}

/**
 * Evidence may complete a workbook: it must be a WORKBOOK of one of the pair's programmes (ACTIVE on create; an archived one
 * stays valid on edit), and for a learner not of a withdrawn half (no access there).
 */
async function assertResourceForEvidence(opts: {
  organizationId: string;
  resourceId: string;
  programmeIds: string[];
  allowArchived: boolean;
  blockedProgrammeIds: string[];
}) {
  const resource = await getResource(opts.resourceId, opts.organizationId);
  if (
    !resource ||
    !opts.programmeIds.includes(resource.programmeId) ||
    opts.blockedProgrammeIds.includes(resource.programmeId)
  ) {
    throw badRequest('Workbook not found for this apprenticeship', 'resourceId');
  }
  if (resource.kind !== 'WORKBOOK') throw badRequest('Only a workbook can be linked to evidence', 'resourceId');
  if (!opts.allowArchived && resource.status !== 'ACTIVE')
    throw badRequest('This workbook is no longer available', 'resourceId');
}
