import { createHash } from 'crypto';
import { nanoid } from 'nanoid';
import path from 'path';

/**
 * Safely extracts the file extension from a filename.
 * Returns an empty string if no extension is found.
 */
export function getExtension(filename: string): string {
  if (!filename || typeof filename !== 'string') return '';
  const ext = path.extname(filename).split('.');
  return ext.length > 1 ? ext[ext.length - 1] : '';
}

export function removeSpacesAndSpecialCharacters(fileName: string): string {
  return fileName
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9.-]/g, '')
    .toLowerCase();
}

/**
 * Generates a unique file key for storage, preserving the file extension.
 * Throws an error if the filename is invalid or has no extension.
 */
export function generateFileKey(fileName: string): string {
  const ext = getExtension(fileName);
  if (!ext) {
    throw new Error('Invalid file name or missing file extension');
  }

  const cleanedFileName = removeSpacesAndSpecialCharacters(fileName);

  return `${nanoid()}-${cleanedFileName}`;
}

/**
 * Key for an admin-authored unit MATERIAL (PearlLMS Phase 2 Step 4). Namespaces the object under a
 * per-course `materials/` prefix so Phase 3 learner coursework can live cleanly alongside (reserve
 * `coursework/{courseId}/{learnerId}/…`; not built here). The prefix is organizational — access
 * control is enforced by the guarded download binding, not by the key path.
 */
export function generateMaterialFileKey(courseId: string, fileName: string): string {
  return `materials/${courseId}/${generateFileKey(fileName)}`;
}

/**
 * Short, stable, filesystem-safe slug for an assessment item, derived from its lesson.documents[].key.
 * The raw key contains slashes/nanoids; this hashes it to a fixed 16-hex-char segment so it can namespace
 * a coursework prefix without leaking or nesting the raw key. Deterministic (same key → same slug).
 */
export function courseworkAssessmentSlug(assessmentKey: string): string {
  return createHash('sha256').update(assessmentKey).digest('hex').slice(0, 16);
}

/**
 * Object-key prefix for a learner's coursework on one unit + ASSESSMENT + VERSION (PearlLMS Phase 3 Step
 * 4; Phase 8 per-assessment). Learner-, unit-, and assessment-scoped:
 * `coursework/{courseId}/{learnerId}/{lessonId}/{assessmentSlug}/{version}/…`. The prefix is organizational
 * only — access is enforced by the guarded coursework-download binding (assertCourseworkDownloadAccess),
 * never by the path. The server reconstructs this exact prefix from the authenticated actor + path +
 * validated assessment when a submission is created, so a learner can only register keys under their OWN
 * prefix (blocks key injection / cross-learner references), and one assessment's version namespace never
 * collides with another's.
 */
export function courseworkKeyPrefix(
  courseId: string,
  learnerId: string,
  lessonId: string,
  assessmentKey: string,
  version: number
): string {
  return `coursework/${courseId}/${learnerId}/${lessonId}/${courseworkAssessmentSlug(assessmentKey)}/${version}/`;
}

/** Key for one coursework file in a given submission version (see courseworkKeyPrefix). */
export function generateCourseworkFileKey(
  courseId: string,
  learnerId: string,
  lessonId: string,
  assessmentKey: string,
  version: number,
  fileName: string
): string {
  return `${courseworkKeyPrefix(courseId, learnerId, lessonId, assessmentKey, version)}${generateFileKey(fileName)}`;
}

/**
 * Object-key prefix for a TUTOR's feedback files on one submission version (PearlLMS). A distinct
 * `coursework-feedback/{courseId}/{learnerId}/{lessonId}/{assessmentSlug}/{version}/…` namespace so the
 * download guard can tell learner-submitted files (`coursework/…`) from tutor feedback files, while the
 * learner still downloads their OWN feedback (access enforced by the guard binding, never the path). The
 * server reconstructs this exact prefix from the submission being graded when it presigns/registers.
 */
export function courseworkFeedbackKeyPrefix(
  courseId: string,
  learnerId: string,
  lessonId: string,
  assessmentKey: string,
  version: number
): string {
  return `coursework-feedback/${courseId}/${learnerId}/${lessonId}/${courseworkAssessmentSlug(assessmentKey)}/${version}/`;
}

/** Key for one tutor feedback file on a given submission version (see courseworkFeedbackKeyPrefix). */
export function generateCourseworkFeedbackFileKey(
  courseId: string,
  learnerId: string,
  lessonId: string,
  assessmentKey: string,
  version: number,
  fileName: string
): string {
  return `${courseworkFeedbackKeyPrefix(courseId, learnerId, lessonId, assessmentKey, version)}${generateFileKey(fileName)}`;
}

/**
 * Object-key prefix for one piece of apprenticeship evidence (Gecko Apprenticeships):
 * `apprenticeship/{programmeId}/{learnerId}/{evidenceId}/…`. The server rebuilds this exact prefix from the enrolment
 * it resolved (never from client input) both when presigning and when registering files on the evidence row, so a
 * key can only ever be attached to the learner/programme/evidence it was issued for. Organizational only — downloads
 * are re-guarded through the enrolment access rule, never by the path.
 */
export function apprenticeshipEvidenceKeyPrefix(programmeId: string, learnerId: string, evidenceId: string): string {
  return `apprenticeship/${programmeId}/${learnerId}/${evidenceId}/`;
}

/** Key for one evidence file (see apprenticeshipEvidenceKeyPrefix). */
export function generateApprenticeshipEvidenceFileKey(
  programmeId: string,
  learnerId: string,
  evidenceId: string,
  fileName: string
): string {
  return `${apprenticeshipEvidenceKeyPrefix(programmeId, learnerId, evidenceId)}${generateFileKey(fileName)}`;
}

/** Prefix for reviewer feedback files on an evidence: `apprenticeship/{programmeId}/{learnerId}/{evidenceId}/feedback/`. */
export function apprenticeshipEvidenceFeedbackKeyPrefix(
  programmeId: string,
  learnerId: string,
  evidenceId: string
): string {
  return `${apprenticeshipEvidenceKeyPrefix(programmeId, learnerId, evidenceId)}feedback/`;
}

export function generateApprenticeshipEvidenceFeedbackFileKey(
  programmeId: string,
  learnerId: string,
  evidenceId: string,
  fileName: string
): string {
  return `${apprenticeshipEvidenceFeedbackKeyPrefix(programmeId, learnerId, evidenceId)}${generateFileKey(fileName)}`;
}

/** Prefix for one progress review's files: `apprenticeship/{programmeId}/{learnerId}/reviews/{reviewId}/`. */
export function apprenticeshipReviewKeyPrefix(programmeId: string, learnerId: string, reviewId: string): string {
  return `apprenticeship/${programmeId}/${learnerId}/reviews/${reviewId}/`;
}

export function generateApprenticeshipReviewFileKey(
  programmeId: string,
  learnerId: string,
  reviewId: string,
  fileName: string
): string {
  return `${apprenticeshipReviewKeyPrefix(programmeId, learnerId, reviewId)}${generateFileKey(fileName)}`;
}

/**
 * Object-key prefix for the brief files of one apprenticeship task plan: `apprenticeship/plans/{planId}/...`. Plan and
 * plan-item files live here; tasks copied from a plan keep referencing the same keys (the clean-up job never removes
 * them). Ownership is re-checked against appr_upload (org) when files are attached.
 */
export function apprenticeshipPlanKeyPrefix(planId: string): string {
  return `apprenticeship/plans/${planId}/`;
}

export function generateApprenticeshipPlanFileKey(planId: string, fileName: string): string {
  return `${apprenticeshipPlanKeyPrefix(planId)}${generateFileKey(fileName)}`;
}

/** Key prefix for the brief files of one individual task: `apprenticeship/{programmeId}/{learnerId}/tasks/{taskId}/`. */
export function apprenticeshipTaskKeyPrefix(programmeId: string, learnerId: string, taskId: string): string {
  return `apprenticeship/${programmeId}/${learnerId}/tasks/${taskId}/`;
}

export function generateApprenticeshipTaskFileKey(
  programmeId: string,
  learnerId: string,
  taskId: string,
  fileName: string
): string {
  return `${apprenticeshipTaskKeyPrefix(programmeId, learnerId, taskId)}${generateFileKey(fileName)}`;
}

/**
 * Key prefix for one apprentice's onboarding document slot:
 * `apprenticeship/{programmeId}/{learnerId}/onboarding/{enrolmentId}/{docTypeId}/`. Sensitive (photo ID etc.):
 * downloads are re-guarded by the onboarding access rule (admin or the learner), never by the path.
 */
export function apprenticeshipOnboardingKeyPrefix(
  programmeId: string,
  learnerId: string,
  enrolmentId: string,
  docTypeId: string
): string {
  return `apprenticeship/${programmeId}/${learnerId}/onboarding/${enrolmentId}/${docTypeId}/`;
}

export function generateApprenticeshipOnboardingFileKey(
  programmeId: string,
  learnerId: string,
  enrolmentId: string,
  docTypeId: string,
  fileName: string
): string {
  return `${apprenticeshipOnboardingKeyPrefix(programmeId, learnerId, enrolmentId, docTypeId)}${generateFileKey(fileName)}`;
}

/**
 * Key prefix for the files of one apprenticeship resource: `apprenticeship/resources/{programmeId}/{resourceId}/`.
 * Resource files are staff-uploaded; learner access is re-guarded through the resource access rules, never by the path.
 * A replaced file gets a new key under the same prefix (the old one is cleaned up by the uploads job).
 */
export function apprenticeshipResourceKeyPrefix(programmeId: string, resourceId: string): string {
  return `apprenticeship/resources/${programmeId}/${resourceId}/`;
}

export function generateApprenticeshipResourceFileKey(
  programmeId: string,
  resourceId: string,
  fileName: string
): string {
  return `${apprenticeshipResourceKeyPrefix(programmeId, resourceId)}${generateFileKey(fileName)}`;
}
