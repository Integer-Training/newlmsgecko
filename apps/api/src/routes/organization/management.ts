import { Hono } from '@api/utils/hono';
import type { Actor } from '@cio/db/actor';
import { handleError } from '@api/utils/errors';
import { requireAdmin } from '@api/middlewares/guards';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  ZCourseTeamAdd,
  ZLearnerCoursesParam,
  ZLearnerEnrolments,
  ZSetLearnerCourses
} from '@cio/utils/validation/coursework/allocation';
import { setCookie, setSignedCookie } from 'hono/cookie';
import {
  createAdmin,
  createLearner,
  createTutor,
  getAdminManagement,
  getLearnerManagement,
  getOrgSummary,
  getTutorCourses,
  getTutorManagement,
  listAssignableCourses,
  setTutorCourses,
  startImpersonation
} from '@api/services/organization/management';
import { addTutorToCourseTeam, getLearnerCourses, setLearnerCourses } from '@api/services/organization/learner-courses';
import { resetUserPassword } from '@api/services/organization/users';
import { getOrgProgression, getProgressionDetail } from '@api/services/progression/progression';
import { listPublishedCoursesForOrg } from '@cio/db/queries/onboarding';
import { listCourseTeamTutors } from '@cio/db/queries/allocation';
import { listOrgTutors } from '@cio/db/queries/comms';

// Secret for signing the "return to admin" cookie (tamper-proof so a non-admin can't forge it).
const IMP_COOKIE_SECRET = process.env.BETTER_AUTH_SECRET ?? 'insecure-dev-secret-change-me';
function loginLinkPath(token: string): string {
  return `/api/auth/login-link?token=${encodeURIComponent(token)}&redirect=/`;
}

// Admin Learner-/Tutor-management. All endpoints requireAdmin (the services also assert ADMIN). Mounted at
// /organization/management.
const ZName = z.string().trim().min(1).max(100);
const ZCreateLearner = z
  .object({
    firstName: ZName,
    lastName: ZName,
    email: z.string().email(),
    // A learner is always enrolled in at least one course with a tutor: either the new `enrolments` list (1–20,
    // each course with its tutor; the first one's tutor is the primary) or the legacy single courseId + tutorId.
    enrolments: ZLearnerEnrolments.optional(),
    courseId: z.string().uuid().optional(),
    tutorId: z.string().uuid().optional()
  })
  .refine((v) => (v.enrolments?.length ?? 0) > 0 || (!!v.courseId && !!v.tutorId), {
    message: 'Choose at least one course and its tutor',
    path: ['enrolments']
  });
const ZCourseIdParam = z.object({ courseId: z.string().uuid() });
const ZCourseIds = z.array(z.string().uuid()).max(200);
const ZCreateTutor = z.object({
  firstName: ZName,
  lastName: ZName,
  email: z.string().email(),
  courseIds: ZCourseIds.optional()
});
const ZCreateAdmin = z.object({ firstName: ZName, lastName: ZName, email: z.string().email() });
const ZMemberParam = z.object({ memberId: z.coerce.number().int().positive() });
const ZSetTutorCourses = z.object({ courseIds: ZCourseIds });

export const managementRouter = new Hono()
  // Lightweight org summary (counts + online) for the per-view header context bar.
  .get('/summary', requireAdmin, async (c) => {
    try {
      const data = await getOrgSummary(c.get('actor') as Actor);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load summary');
    }
  })
  .get('/learners', requireAdmin, async (c) => {
    try {
      const data = await getLearnerManagement(c.get('actor') as Actor);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load learners');
    }
  })
  .get('/tutors', requireAdmin, async (c) => {
    try {
      const data = await getTutorManagement(c.get('actor') as Actor);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load tutors');
    }
  })
  .get('/admins', requireAdmin, async (c) => {
    try {
      const data = await getAdminManagement(c.get('actor') as Actor);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load admins');
    }
  })
  // Create an admin — SUPER-ADMIN ONLY (the service asserts it). No course association.
  .post('/admins', requireAdmin, zValidator('json', ZCreateAdmin), async (c) => {
    try {
      const data = await createAdmin(c.get('actor') as Actor, c.req.valid('json'));
      return c.json({ success: true, data }, 201);
    } catch (error) {
      return handleError(c, error, 'Failed to create admin');
    }
  })
  // Every assignable org course (for the create-tutor course picker).
  .get('/course-options', requireAdmin, async (c) => {
    try {
      const courses = await listAssignableCourses(c.get('actor') as Actor);
      return c.json({ success: true, data: { courses } }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load courses');
    }
  })
  // Org-wide learner progression (admin). Same shape as the tutor /caseload/progression.
  .get(
    '/progression',
    requireAdmin,
    zValidator('query', z.object({ courseId: z.string().uuid().optional() })),
    async (c) => {
      try {
        const { courseId } = c.req.valid('query');
        const data = await getOrgProgression(c.get('actor') as Actor, courseId);
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to load progression');
      }
    }
  )
  .get(
    '/progression/:learnerId',
    requireAdmin,
    zValidator('param', z.object({ learnerId: z.string().uuid() })),
    async (c) => {
      try {
        const { learnerId } = c.req.valid('param');
        const data = await getProgressionDetail(c.get('actor') as Actor, learnerId);
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to load learner progression');
      }
    }
  )
  // Course + tutor options for the Create-Learner form.
  .get('/options', requireAdmin, async (c) => {
    try {
      const actor = c.get('actor') as Actor;
      const orgId = actor.authenticated ? actor.orgId : '';
      const [published, tutors] = await Promise.all([listPublishedCoursesForOrg(orgId), listOrgTutors(orgId)]);
      // Each course carries its ACTIVE team tutor ids, so the form offers only that course's tutors (owner rule).
      const teams = await listCourseTeamTutors(published.map((course) => course.courseId));
      const courses = published.map((course) => ({
        ...course,
        teamTutorIds: (teams.get(course.courseId) ?? []).filter((t) => t.status !== 'DEACTIVATED').map((t) => t.tutorId)
      }));
      return c.json({ success: true, data: { courses, tutors } }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load options');
    }
  })
  .post('/learners', requireAdmin, zValidator('json', ZCreateLearner), async (c) => {
    try {
      const data = await createLearner(c.get('actor') as Actor, c.req.valid('json'));
      return c.json({ success: true, data }, 201);
    } catch (error) {
      return handleError(c, error, 'Failed to create learner');
    }
  })
  .post('/tutors', requireAdmin, zValidator('json', ZCreateTutor), async (c) => {
    try {
      const data = await createTutor(c.get('actor') as Actor, c.req.valid('json'));
      return c.json({ success: true, data }, 201);
    } catch (error) {
      return handleError(c, error, 'Failed to create tutor');
    }
  })
  // A tutor's taught courses (assigned ids + every assignable org course) for the manage-courses dialog.
  .get('/tutors/:memberId/courses', requireAdmin, zValidator('param', ZMemberParam), async (c) => {
    try {
      const { memberId } = c.req.valid('param');
      const data = await getTutorCourses(c.get('actor') as Actor, memberId);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load tutor courses');
    }
  })
  // Set a tutor's taught courses to exactly the provided list (org-scoped reconcile).
  .put(
    '/tutors/:memberId/courses',
    requireAdmin,
    zValidator('param', ZMemberParam),
    zValidator('json', ZSetTutorCourses),
    async (c) => {
      try {
        const { memberId } = c.req.valid('param');
        const { courseIds } = c.req.valid('json');
        const data = await setTutorCourses(c.get('actor') as Actor, memberId, courseIds);
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to update tutor courses');
      }
    }
  )
  // Manage courses for ONE learner (admin; :memberId = the learner's organizationmember id). GET = current courses
  // + tutor of each + addable courses + a `version`; PUT = the full desired list (declarative, idempotent, 409 on a
  // stale version). Cross-org / non-learner member = 404.
  .get('/learners/:memberId/courses', requireAdmin, zValidator('param', ZLearnerCoursesParam), async (c) => {
    try {
      const { memberId } = c.req.valid('param');
      const data = await getLearnerCourses(c.get('actor') as Actor, memberId);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load learner courses');
    }
  })
  .put(
    '/learners/:memberId/courses',
    requireAdmin,
    zValidator('param', ZLearnerCoursesParam),
    zValidator('json', ZSetLearnerCourses),
    async (c) => {
      try {
        const { memberId } = c.req.valid('param');
        const data = await setLearnerCourses(c.get('actor') as Actor, memberId, c.req.valid('json'));
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to update learner courses');
      }
    }
  )
  // Add an existing active tutor to a course's team (idempotent) — the "Add a tutor to this course" action.
  .post(
    '/courses/:courseId/team',
    requireAdmin,
    zValidator('param', ZCourseIdParam),
    zValidator('json', ZCourseTeamAdd),
    async (c) => {
      try {
        const { courseId } = c.req.valid('param');
        const { tutorId } = c.req.valid('json');
        const data = await addTutorToCourseTeam(c.get('actor') as Actor, courseId, tutorId);
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to add the tutor to the course');
      }
    }
  )
  // "Send login" — regenerate a temp password + reveal it (email delivery is dormant).
  .post('/members/:memberId/reset-password', requireAdmin, zValidator('param', ZMemberParam), async (c) => {
    try {
      const actor = c.get('actor') as Actor;
      if (!actor.authenticated) return c.json({ success: false }, 401);
      const { memberId } = c.req.valid('param');
      const data = await resetUserPassword(actor.orgId, actor, memberId);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to reset password');
    }
  })
  // "Login as" — impersonate a learner/tutor. Sets a signed cookie remembering the admin (for return), a
  // readable flag cookie (drives the "you are impersonating" banner), and returns a login-link path the
  // client navigates to. Only a learner/tutor can be impersonated (enforced in the service).
  .post('/members/:memberId/login-as', requireAdmin, zValidator('param', ZMemberParam), async (c) => {
    try {
      const { memberId } = c.req.valid('param');
      const { token, adminUserId, adminEmail, targetName } = await startImpersonation(
        c.get('actor') as Actor,
        memberId
      );
      await setSignedCookie(c, 'imp_admin', JSON.stringify({ adminUserId, adminEmail }), IMP_COOKIE_SECRET, {
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 60 * 60
      });
      setCookie(c, 'impersonating', targetName ? encodeURIComponent(targetName) : '1', {
        httpOnly: false,
        secure: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 60 * 60
      });
      return c.json({ success: true, data: { loginLinkPath: loginLinkPath(token) } }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to start impersonation');
    }
  });
