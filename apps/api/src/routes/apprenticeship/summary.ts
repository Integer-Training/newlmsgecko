import { ZEnrolmentIdParam, ZSummaryQuery } from '@cio/utils/validation/apprenticeship';
import { getPortfolioReport } from '@api/services/apprenticeship/report';
import { getSummary, getToMarkCount } from '@api/services/apprenticeship/summary';

import { Hono } from '@api/utils/hono';
import type { Actor } from '@cio/db/actor';
import { handleError } from '@api/utils/errors';
import { requireRole, requireStaff } from '@api/middlewares/guards';
import { zValidator } from '@hono/zod-validator';

// Gecko Apprenticeships — the Summary dashboard (ADMIN: org, TUTOR: their reach) and the PDF portfolio report data
// (the portfolio's own readers: admin, tutor in reach, the apprentice). Mounted at /apprenticeship.
export const summaryRouter = new Hono()
  .get('/summary', requireStaff, zValidator('query', ZSummaryQuery), async (c) => {
    try {
      const data = await getSummary(c.get('actor') as Actor, c.req.valid('query'));
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load summary');
    }
  })
  // The To mark badge on its own (ADMIN: org, TUTOR: their reach), cached ~30s per user — the shell no longer needs
  // the whole summary just for this number. Same value as /summary's `toMark`.
  .get('/summary/to-mark-count', requireStaff, async (c) => {
    try {
      const data = await getToMarkCount(c.get('actor') as Actor);
      return c.json({ success: true, data }, 200);
    } catch (error) {
      return handleError(c, error, 'Failed to load the To mark count');
    }
  })
  .get(
    '/enrolments/:id/portfolio-report',
    requireRole('ADMIN', 'TUTOR', 'LEARNER'),
    zValidator('param', ZEnrolmentIdParam),
    async (c) => {
      try {
        const data = await getPortfolioReport(c.get('actor') as Actor, c.req.valid('param').id);
        c.header('Cache-Control', 'no-store');
        return c.json({ success: true, data }, 200);
      } catch (error) {
        return handleError(c, error, 'Failed to build portfolio report');
      }
    }
  );
