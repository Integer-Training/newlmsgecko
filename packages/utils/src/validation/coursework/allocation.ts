import * as z from 'zod';

/**
 * Validators for tutor↔learner allocation (PearlLMS Phase 3). Only the two account user ids travel
 * over the wire; role validity (tutor must be a TUTOR, learner a STUDENT) is enforced server-side in
 * the service against the org membership, not here.
 */
export const ZAllocationCreate = z.object({
  tutorId: z.uuid(),
  learnerId: z.uuid()
});
export type AllocationCreateInput = z.infer<typeof ZAllocationCreate>;

/** Path param for the remove-allocation route. */
export const ZAllocationIdParam = z.object({
  allocationId: z.uuid()
});

/** Query for the paginated allocations table (filters are all optional). */
export const ZAllocationListQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  tutorId: z.uuid().optional(),
  learnerId: z.uuid().optional(),
  search: z.string().trim().max(100).optional()
});
export type AllocationListQuery = z.infer<typeof ZAllocationListQuery>;

/**
 * Query for the allocation typeahead pickers. `role` picks which side is searched; `pairedWith` hides people
 * already allocated to the counterpart chosen in the form (a tutor id when searching learners, and vice versa).
 */
export const ZAssignablePeopleQuery = z.object({
  role: z.enum(['tutor', 'learner']),
  search: z.string().trim().max(100).optional(),
  pairedWith: z.uuid().optional()
});
export type AssignablePeopleQuery = z.infer<typeof ZAssignablePeopleQuery>;

/** Optional free-text reason stored in the audit row (UI hint: no personal details). */
const ZSwitchReason = z.string().trim().max(300).optional();

/** Switch ONE learner from one tutor to another (atomic). */
export const ZAllocationSwitch = z.object({
  learnerId: z.uuid(),
  fromTutorId: z.uuid(),
  toTutorId: z.uuid(),
  reason: ZSwitchReason,
  /** Optional: switch only this course's tutor (the learner must be enrolled in it). Omitted = whole link. */
  courseId: z.uuid().optional()
});
export type AllocationSwitchInput = z.infer<typeof ZAllocationSwitch>;

/** Bulk move: exactly one of `learnerIds` (1–500) or `all: true`. */
export const ZAllocationMove = z
  .object({
    fromTutorId: z.uuid(),
    toTutorId: z.uuid(),
    learnerIds: z.array(z.uuid()).min(1).max(500).optional(),
    all: z.literal(true).optional(),
    reason: ZSwitchReason
  })
  .refine((v) => (v.learnerIds !== undefined) !== (v.all === true), {
    message: 'Provide exactly one of learnerIds or all'
  });
export type AllocationMoveInput = z.infer<typeof ZAllocationMove>;

/** Path param for the tutor's learners list. */
export const ZTutorIdParam = z.object({ tutorId: z.uuid() });

// ── Manage a learner's courses (admin) ─────────────────────────────────────────────────────────────

/** Path param for the manage-courses routes — the learner's organizationmember id (same as the other /learners/:memberId routes). */
export const ZLearnerCoursesParam = z.object({ memberId: z.coerce.number().int().positive() });
export type LearnerCoursesParam = z.infer<typeof ZLearnerCoursesParam>;

/** One desired enrolment: a course and the tutor who handles the learner on it. */
export const ZLearnerEnrolment = z.object({ courseId: z.uuid(), tutorId: z.uuid() });
export type LearnerEnrolmentInput = z.infer<typeof ZLearnerEnrolment>;

/**
 * Declarative `PUT /learners/:memberId/courses` body: the FULL desired set of the learner's courses (each with
 * its tutor), plus the `version` read from the GET (optimistic concurrency — mismatch = 409 refresh). Courses
 * absent from the list are withdrawn (work kept). Max 50, one entry per course.
 */
export const ZSetLearnerCourses = z.object({
  version: z.string().min(1).max(200),
  courses: z
    .array(ZLearnerEnrolment)
    .max(50)
    .refine((list) => new Set(list.map((c) => c.courseId)).size === list.length, {
      message: 'Each course may appear only once'
    })
});
export type SetLearnerCoursesInput = z.infer<typeof ZSetLearnerCourses>;

/** Body for adding an existing tutor to a course's team (`POST /courses/:courseId/team`). */
export const ZCourseTeamAdd = z.object({ tutorId: z.uuid() });
export type CourseTeamAddInput = z.infer<typeof ZCourseTeamAdd>;

/**
 * Create-learner enrolments: 1–20 courses, each with its tutor, unique per course. The legacy single
 * `courseId` + `tutorId` body stays valid alongside it (the route normalises both to this list).
 */
export const ZLearnerEnrolments = z
  .array(ZLearnerEnrolment)
  .min(1)
  .max(20)
  .refine((list) => new Set(list.map((c) => c.courseId)).size === list.length, {
    message: 'Each course may appear only once'
  });
export type LearnerEnrolmentsInput = z.infer<typeof ZLearnerEnrolments>;
