import { classroomio } from '$lib/utils/services/api';
import { BaseApi } from '$lib/utils/services/api/base.svelte';
import { snackbar } from '$features/ui/snackbar/store';
import { errorText } from '$lib/utils/services/api/error-message';

// Admin Learner-management (PearlLMS). Org-wide roster + KPIs, learner creation (reveals a temp password),
// "Send login" (regenerates + reveals a new temp password), and suspend/reactivate. All endpoints are
// Admin-only (the API enforces it). Reads mirror the announcements client — `this.execute` + a singleton.

export interface CourseTutorRef {
  tutorId: string;
  name: string | null;
  /** ACTIVE | DEACTIVATED (a deactivated tutor is shown, flagged, but cannot be newly picked). */
  status: string | null;
}

export interface LearnerCourseRow {
  courseId: string;
  title: string;
  status: 'enrolled' | 'withdrawn';
  /** Tutor(s) whose link currently covers this course. */
  tutors: CourseTutorRef[];
  /** The course team (pool the tutor select offers). */
  teamTutors: CourseTutorRef[];
}

export interface AssignableCourseRow {
  courseId: string;
  title: string;
  previouslyEnrolled: boolean;
  teamTutors: CourseTutorRef[];
}

/** GET /organization/management/learners/:memberId/courses */
export interface LearnerCoursesView {
  version: string;
  learner: { memberId: number; profileId: string; name: string | null };
  courses: LearnerCourseRow[];
  assignable: AssignableCourseRow[];
  /** The learner apprenticeship (named) tutor ids: linked for every course, never narrowed here. */
  namedTutorIds: string[];
}

export type ApiOutcome<T> = { ok: true; data: T } | { ok: false; message: string; conflict: boolean };

export interface LearnerMgmtRow {
  memberId: number;
  userId: string;
  name: string | null;
  email: string | null;
  status: 'ACTIVE' | 'DEACTIVATED';
  activity: 'active' | 'inactive' | 'created' | 'suspended';
  tutorName: string | null;
  /** All allocated tutors, oldest first (tutorName = the first). */
  tutors: { tutorId: string; name: string | null }[];
  courses: { courseId: string; title: string; tutors?: CourseTutorRef[]; noTutor?: boolean }[];
  courseCount: number;
  /** Derived: regular courses, apprenticeship records, or both. */
  kind?: 'course' | 'apprentice' | 'both';
  timeSpentSeconds: number;
  lastLogin: string | null;
}

export interface LearnerManagement {
  kpis: { total: number; active: number; inactive: number; created: number; suspended: number };
  rows: LearnerMgmtRow[];
}

export interface ManagementOptions {
  courses: { courseId: string; title: string | null; teamTutorIds?: string[] }[];
  tutors: { id: string; name: string | null; email: string | null }[];
}

export interface CreateLearnerInput {
  firstName: string;
  lastName: string;
  email: string;
  enrolments: { courseId: string; tutorId: string }[];
}

export interface RevealedCredentials {
  name: string;
  password: string;
}

class LearnerManagementApi extends BaseApi {
  data = $state<LearnerManagement | null>(null);
  options = $state<ManagementOptions>({ courses: [], tutors: [] });
  busyMemberId = $state<number | null>(null);
  revealed = $state<RevealedCredentials | null>(null);
  creating = $state(false);
  /** Set when the last create failed because the email already has an account (409). */
  emailConflict = $state(false);

  async load() {
    return this.execute<typeof classroomio.organization.management.learners.$get>({
      requestFn: () => classroomio.organization.management.learners.$get(),
      logContext: 'loading learners',
      onSuccess: (result) => {
        this.data = result.data as LearnerManagement;
      }
    });
  }

  async loadOptions() {
    return this.execute<typeof classroomio.organization.management.options.$get>({
      requestFn: () => classroomio.organization.management.options.$get(),
      logContext: 'loading options',
      onSuccess: (result) => {
        this.options = result.data as ManagementOptions;
      }
    });
  }

  async createLearner(input: CreateLearnerInput) {
    this.creating = true;
    this.emailConflict = false;
    try {
      return await this.execute<typeof classroomio.organization.management.learners.$post>({
        requestFn: () => classroomio.organization.management.learners.$post({ json: input }),
        logContext: 'creating learner',
        onSuccess: (result) => {
          const data = result.data as { userId: string; name: string; temporaryPassword: string };
          this.revealed = { name: data.name, password: data.temporaryPassword };
          this.load();
        },
        onError: (result) => {
          const msg = errorText(result);
          if (/already exists/i.test(msg)) this.emailConflict = true;
          snackbar.error(msg);
        }
      });
    } finally {
      this.creating = false;
    }
  }

  async sendLogin(memberId: number) {
    this.busyMemberId = memberId;
    const rowName = this.data?.rows.find((r) => r.memberId === memberId)?.name ?? 'Learner';
    try {
      return await this.execute<
        (typeof classroomio.organization.management.members)[':memberId']['reset-password']['$post']
      >({
        requestFn: () =>
          classroomio.organization.management.members[':memberId']['reset-password'].$post({
            param: { memberId: String(memberId) }
          }),
        logContext: 'sending login',
        onSuccess: (result) => {
          const data = result.data as { userId: string; temporaryPassword: string };
          this.revealed = { name: rowName, password: data.temporaryPassword };
        },
        onError: (result) => {
          snackbar.error(errorText(result));
        }
      });
    } finally {
      this.busyMemberId = null;
    }
  }

  async setStatus(memberId: number, status: 'ACTIVE' | 'DEACTIVATED') {
    this.busyMemberId = memberId;
    try {
      return await this.execute<(typeof classroomio.organization.users)[':memberId']['status']['$put']>({
        requestFn: () =>
          classroomio.organization.users[':memberId'].status.$put({
            param: { memberId: String(memberId) },
            json: { status }
          }),
        logContext: 'changing learner status',
        onSuccess: () => {
          snackbar.success(status === 'DEACTIVATED' ? 'Learner suspended' : 'Learner reactivated');
          this.load();
        },
        onError: (result) => {
          snackbar.error(errorText(result));
        }
      });
    } finally {
      this.busyMemberId = null;
    }
  }

  /** Load one learner's courses + tutors for the Manage courses dialog. Errors are returned, not toasted. */
  async getLearnerCourses(memberId: number): Promise<ApiOutcome<LearnerCoursesView>> {
    let out: ApiOutcome<LearnerCoursesView> = { ok: false, message: errorText(null), conflict: false };
    await this.execute<(typeof classroomio.organization.management.learners)[':memberId']['courses']['$get']>({
      requestFn: () =>
        classroomio.organization.management.learners[':memberId'].courses.$get({
          param: { memberId: String(memberId) }
        }),
      logContext: 'loading learner courses',
      onSuccess: (result) => {
        out = { ok: true, data: result.data as LearnerCoursesView };
      },
      onError: (result) => {
        out = { ok: false, message: errorText(result), conflict: false };
      }
    });
    return out;
  }

  /** Save the full desired course list (declarative). A stale version comes back as conflict=true. */
  async setLearnerCourses(
    memberId: number,
    version: string,
    courses: { courseId: string; tutorId: string }[]
  ): Promise<ApiOutcome<LearnerCoursesView>> {
    let out: ApiOutcome<LearnerCoursesView> = { ok: false, message: errorText(null), conflict: false };
    await this.execute<(typeof classroomio.organization.management.learners)[':memberId']['courses']['$put']>({
      requestFn: () =>
        classroomio.organization.management.learners[':memberId'].courses.$put({
          param: { memberId: String(memberId) },
          json: { version, courses }
        }),
      logContext: 'saving learner courses',
      onSuccess: (result) => {
        out = { ok: true, data: result.data as LearnerCoursesView };
        this.load();
      },
      onError: (result) => {
        const message = errorText(result);
        out = { ok: false, message, conflict: /changed by someone else/i.test(message) };
      }
    });
    return out;
  }

  /** Add an existing active tutor to a course's team (idempotent). Returns the course's fresh team list. */
  async addTutorToCourse(courseId: string, tutorId: string): Promise<ApiOutcome<CourseTutorRef[]>> {
    let out: ApiOutcome<CourseTutorRef[]> = { ok: false, message: errorText(null), conflict: false };
    await this.execute<(typeof classroomio.organization.management.courses)[':courseId']['team']['$post']>({
      requestFn: () =>
        classroomio.organization.management.courses[':courseId'].team.$post({
          param: { courseId },
          json: { tutorId }
        }),
      logContext: 'adding tutor to course',
      onSuccess: (result) => {
        out = { ok: true, data: (result.data as { teamTutors: CourseTutorRef[] }).teamTutors };
      },
      onError: (result) => {
        out = { ok: false, message: errorText(result), conflict: false };
      }
    });
    return out;
  }

  clearConflict() {
    this.emailConflict = false;
  }

  clearRevealed() {
    this.revealed = null;
  }
}

export const learnerManagementApi = new LearnerManagementApi();
