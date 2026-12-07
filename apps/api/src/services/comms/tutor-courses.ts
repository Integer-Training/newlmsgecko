import type { AllocationScope } from '@cio/db/queries/allocation';

// Course labels for tutor↔learner links (manage-courses). A link is UNSCOPED (covers every course the learner is
// enrolled in) or SCOPED (only the listed courses). Used to label "which course(s) does this tutor handle for this
// learner" on the messaging pickers and the learner dashboard. Display only — never an access decision.

export interface CourseLabel {
  courseId: string;
  title: string;
}

/**
 * The learner's ENROLLED courses a link covers: all of them when the link is unscoped ('all' / `scoped` false),
 * otherwise only those in the scope. Titles come from the enrolment list, so a scoped course the learner is no
 * longer enrolled in simply drops out. Sorted by title for a stable label order.
 */
export function coursesCoveredByLink(
  scope: AllocationScope | string[] | null | undefined,
  enrolled: CourseLabel[]
): CourseLabel[] {
  if (scope == null) return [];
  const covered =
    scope === 'all'
      ? enrolled
      : enrolled.filter((c) => (scope instanceof Set ? scope.has(c.courseId) : scope.includes(c.courseId)));
  return [...covered]
    .map((c) => ({ courseId: c.courseId, title: c.title }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.courseId.localeCompare(b.courseId));
}
