import { Context, Next } from 'hono';

import { ErrorCodes } from '@api/utils/errors';
import { isUserCourseMemberOrOrgAdmin } from '@cio/db/queries/group';
import { ensureProgramCourseAccess } from '@cio/core/services/course/course';
import { getLearnerCourseMembershipTx } from '@cio/db/queries/allocation';
import { db } from '@cio/db/drizzle';
import { ROLE } from '@cio/utils/constants';

/**
 * Middleware to check if the authenticated user is a member of a course's group
 * Requires authMiddleware to be applied first
 * Extracts courseId from request params, query, or body
 */
export const courseMemberMiddleware = async (c: Context, next: Next) => {
  try {
    const user = c.get('user');
    if (!user) {
      return c.json(
        {
          success: false,
          error: 'Unauthorized',
          code: 'UNAUTHORIZED'
        },
        401
      );
    }

    const courseId = c.req.param('courseId') || c.req.query('courseId');
    if (!courseId) {
      return c.json(
        {
          success: false,
          error: 'Course ID is required',
          code: 'COURSE_ID_REQUIRED'
        },
        400
      );
    }

    const isAllowed = await isUserCourseMemberOrOrgAdmin(courseId, user.id);
    if (isAllowed) {
      return next();
    }

    // A learner whose enrolment was withdrawn keeps their (role WITHDRAWN) membership row. Program backfill must not
    // quietly turn that into access, so refuse before it runs (only reached when the membership check above failed).
    const membership = await getLearnerCourseMembershipTx(db, user.id, courseId);
    if (membership && membership.roleId === ROLE.WITHDRAWN) {
      return c.json(
        {
          success: false,
          error: 'Your enrolment in this course was withdrawn. Please contact your administrator.',
          code: ErrorCodes.ORG_TEAM_NOT_AUTHORIZED
        },
        403
      );
    }

    const backfilledFromProgram = await ensureProgramCourseAccess(courseId, user.id);
    if (backfilledFromProgram) {
      return next();
    }

    return c.json(
      {
        success: false,
        error: 'You must be a member of this course to perform this action',
        code: ErrorCodes.ORG_TEAM_NOT_AUTHORIZED
      },
      403
    );
  } catch (error) {
    console.error('Error in courseMemberMiddleware:', error);
    return c.json(
      {
        success: false,
        error: 'Failed to verify course membership',
        code: 'COURSE_MEMBER_CHECK_FAILED'
      },
      500
    );
  }
};
