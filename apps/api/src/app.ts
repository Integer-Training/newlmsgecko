import 'dotenv/config';

import * as Sentry from '@sentry/node';
import { consumeHandoffPayload, storeHandoffPayload } from '@api/utils/redis/oauth-handoff';
import { isPublicCorsPath, sessionCors } from '@api/middlewares/cors';
import { randomBytes } from 'crypto';

import { API_SERVER_URL } from '@api/constants';
import {
  resolveOAuthBrowserOrigin,
  rewriteAuthRequestUrl,
  rewriteOAuthProxyCallbackLocation,
  shouldRewriteOAuthProxyCallbackLocation
} from '@api/utils/oauth-proxy-redirect';
import { Hono } from '@api/utils/hono';
import { AppError, ErrorCodes, handleError } from '@api/utils/errors';
import { accountRouter } from '@api/routes/account';
import { agentRouter } from '@api/routes/agent';
import { auth } from '@cio/db/auth';
import { resolveActor, ANONYMOUS_ACTOR } from '@cio/db/actor';
import { communityRouter } from '@api/routes/community';
import { courseRouter } from '@api/routes/course';
import { dashAnalyticsRouter } from '@api/routes/dash';
import { reportsRouter } from '@api/routes/reports/reports';
import { notificationsRouter } from '@api/routes/comms/notifications';
import { messagesRouter } from '@api/routes/comms/messages';
import { announcementsRouter } from '@api/routes/comms/announcements';
import { domainRouter } from '@api/routes/domain/domain';
import { internalRouter } from '@api/routes/internal';
import { inviteRouter } from '@api/routes/invite';
import { jobsRouter } from '@api/routes/jobs';
import { licenseRouter } from '@api/routes/license';
import { lmsRouter } from '@api/routes/lms/lms';
import { logger } from 'hono/logger';
import type { Context } from 'hono';
import { recordSystemEvent } from '@cio/db';
import { extractClientIp } from '@api/utils/redis/key-generators';
import { logRouter } from '@api/routes/log';
// ROUTES
import { hlsRouter } from '@api/routes/hls';
import { mailRouter } from '@api/routes/mail';
import { mediaRouter } from '@api/routes/media';
import { transcriptsRouter } from '@api/routes/transcripts';
import { mountQueueDashboard } from '@api/routes/admin/queues';
import { onboardingRouter } from '@api/routes/onboarding';
import { organizationRouter } from '@api/routes/organization';
import { organizationSsoRouter } from '@api/routes/organization/sso';
import { organizationTokenAuthRouter } from '@api/routes/organization/token-auth';
import { prettyJSON } from 'hono/pretty-json';
import { cohortRouter } from '@api/routes/cohort';
import { caseloadRouter } from '@api/routes/caseload/caseload';
import { apprenticeshipRouter } from '@api/routes/apprenticeship';
import { registrationRouter } from '@api/routes/registration/registration';
import { publicCourseRouter, orgSiteOgRouter } from '@api/routes/org-site';
import { publicWidgetsRouter } from '@api/routes/widgets';
import rateLimiter from '@api/middlewares/rate-limiter';
import { correlationId } from '@api/middlewares/correlation-id';
import { secureHeaders } from 'hono/secure-headers';
import { signupGuard } from '@api/middlewares/signup-guard';
import { ssoDiscoveryRouter } from '@api/routes/sso/discovery';
import { unsplashRouter } from '@api/routes/unsplash/unsplash';
import { v1Router } from '@api/routes/v1';

// PearlLMS Phase 10 — best-effort 'api.error' capture for the system event log. Fire-and-forget; must never
// throw or alter the error response. recordSystemEvent masks the IP and caps message/stack.
function recordApiError(c: Context, err: unknown, httpStatus: number, severity: 'warn' | 'error') {
  try {
    const user = c.get('user');
    const actor = c.get('actor');
    const e = err as { message?: string; stack?: string } | undefined;
    void Promise.resolve(
      recordSystemEvent({
        eventType: 'api.error',
        severity,
        httpStatus,
        path: c.req.path,
        method: c.req.method,
        message: e?.message ?? String(err),
        stack: e?.stack,
        correlationId: (c.get('correlationId') as string | undefined) ?? undefined,
        userId: user?.id ?? undefined,
        userEmail: user?.email ?? undefined,
        organizationId: actor?.orgId ?? undefined,
        ip: extractClientIp(c)
      })
    ).catch(() => {});
  } catch {
    // never throw from error handling
  }
}

const accessLogger = logger();

// Create Hono app with chaining for RPC support
export const app = new Hono()
  // Middleware
  // Skip the docker healthcheck (`/`, every 10s) and `/health` so the access log is not flooded with probes.
  .use('*', async (c, next) => {
    if (c.req.path === '/' || c.req.path === '/health') return next();

    return accessLogger(c, next);
  })
  // HP/SA-5 — assign a correlation id first so every downstream log line + error response can reference it.
  .use('*', correlationId())
  .use('*', prettyJSON())
  // `Cross-Origin-Resource-Policy: same-origin` (Hono's default) blocks the
  // dashboard from embedding api-served media (e.g. HLS segments via
  // `<video>`) when the dashboard and api live on different origins in
  // local dev / self-hosted. We're an API server — every response is
  // designed for cross-origin consumption, so the right value is
  // `cross-origin`. CORS still gates which origins can read the bytes.
  .use('*', secureHeaders({ crossOriginResourcePolicy: 'cross-origin' }))
  .use('*', async (c, next) => {
    if (isPublicCorsPath(c.req.path)) return next();

    return sessionCors(c, next);
  })
  .use('*', async (c, next) => {
    if (isPublicCorsPath(c.req.path)) {
      c.set('user', null);
      c.set('session', null);
      c.set('orgRoles', {});
      c.set('actor', ANONYMOUS_ACTOR);

      return next();
    }

    let session: Awaited<ReturnType<typeof auth.api.getSession>> | null = null;

    try {
      session = await auth.api.getSession({ headers: c.req.raw.headers });
    } catch (error) {
      console.error('auth.api.getSession error:', error);
    }

    if (!session) {
      c.set('user', null);
      c.set('session', null);
      c.set('orgRoles', {});
      c.set('actor', ANONYMOUS_ACTOR);
      await next();

      return;
    }

    c.set('user', session.user);
    c.set('session', session.session);
    c.set('orgRoles', (session as { orgRoles?: Record<string, number> }).orgRoles ?? {});
    // Single authorization identity — resolved FRESH (role + status) from the DB so
    // role changes and deactivations take effect on the next request. Route guards
    // consult c.get('actor') (Steps 4–5).
    c.set('actor', await resolveActor(session.user.id, c.req.header('cio-org-id') ?? null));

    Sentry.setUser({
      id: session.user.id,
      ...(session.user.email && { email: session.user.email }),
      ...(session.user.name && { username: session.user.name })
    });

    await next();
  })
  .use('*', rateLimiter)

  // Routes
  // HP/RUN-2 — unauthenticated liveness probe for the DO uptime check. 200 = the api process is up and serving.
  // Deliberately dependency-free (no DB/Redis call) so a transient dep blip doesn't page on liveness; readiness
  // of Supabase/Redis is covered by their own dashboards. No PII, no secrets. See docs/RUNBOOK.md §Health.
  .get('/health', (c) => c.json({ status: 'ok', service: 'api', timestamp: new Date().toISOString() }))
  .get('/', (c) =>
    c.json({
      message: `"Welcome to the Gecko Programmes API - docs are at ${API_SERVER_URL}/docs"`
    })
  )
  .use('/api/auth/sign-up/*', signupGuard)
  .on(['POST', 'GET'], '/api/auth/*', async (c) => {
    // Behind the Cloudflare Worker proxy the raw Request URL points at the
    // upstream `.onrender.com` host. Better Auth (and the oauth-proxy plugin)
    // need the original tenant/admin host to construct correct OAuth callback
    // URLs and to decide whether to engage the proxy flow. Rebuild from
    // X-Forwarded-Host / X-Forwarded-Proto when present.
    let request = c.req.raw;
    const fwdHost = c.req.header('x-forwarded-host');
    const fwdProto = c.req.header('x-forwarded-proto');
    const browserOrigin = resolveOAuthBrowserOrigin({
      forwardedHost: fwdHost,
      forwardedProto: fwdProto
    });

    if (fwdHost) {
      request = rewriteAuthRequestUrl(request, {
        forwardedHost: fwdHost,
        forwardedProto: fwdProto
      });
    }

    // Inbound: if the browser is hitting `/oauth-proxy-callback?token=…`
    // (our short handoff token), swap the token back to the original
    // encrypted `cookies=…` payload before handing the request to Better
    // Auth — the oauth-proxy plugin expects the cookies query param.
    {
      const inUrl = new URL(request.url);
      if (inUrl.pathname.endsWith('/oauth-proxy-callback')) {
        const token = inUrl.searchParams.get('token');
        if (token && !inUrl.searchParams.has('cookies')) {
          const cookies = await consumeHandoffPayload(token);
          if (cookies) {
            inUrl.searchParams.set('cookies', cookies);
            inUrl.searchParams.delete('token');
            request = new Request(inUrl, request);
          }
        }
      }
    }

    // Check if the social auth provider is configured before forwarding
    // to Better Auth, which returns a confusing generic 500 otherwise.
    if (c.req.method === 'POST' && c.req.path === '/api/auth/sign-in/social') {
      if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
        return c.json(
          {
            success: false,
            error: "This auth provider isn't enabled.",
            code: ErrorCodes.SOCIAL_AUTH_NOT_ENABLED
          },
          400
        );
      }
    }

    const response = await auth.handler(request);

    // Outbound: if the OAuth callback redirected to
    // `/oauth-proxy-callback?cookies=…<huge>`, stash the cookies payload
    // in Redis under a short token and rewrite the Location header so the
    // browser only carries the token across hosts. The companion swap on
    // the inbound side restores the cookies before Better Auth's plugin
    // tries to decrypt them. Without this, the encrypted cookies blob
    // pushes the Location header past Render's response size ceiling and
    // the redirect silently never reaches the browser.
    if (response.status >= 300 && response.status < 400) {
      let location = response.headers.get('location');

      if (location?.includes('/oauth-proxy-callback') && location.includes('cookies=')) {
        try {
          const outUrl = new URL(location);
          const cookies = outUrl.searchParams.get('cookies');
          if (cookies && cookies.length > 500) {
            const token = randomBytes(16).toString('hex');
            await storeHandoffPayload(token, cookies);
            outUrl.searchParams.delete('cookies');
            outUrl.searchParams.set('token', token);
            location = outUrl.toString();
          }
        } catch (error) {
          console.error('[auth-handler] failed to swap cookies → token, falling back to inline cookies:', error);
        }
      }

      if (location && browserOrigin && shouldRewriteOAuthProxyCallbackLocation(location, browserOrigin)) {
        location = rewriteOAuthProxyCallbackLocation(location, browserOrigin);
      }

      if (location && location !== response.headers.get('location')) {
        const headers = new Headers(response.headers);
        headers.set('location', location);
        return new Response(response.body, { status: response.status, headers });
      }
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') ?? '';
      console.log(
        '[auth-handler]',
        c.req.method,
        c.req.path,
        '→',
        response.status,
        `location.length=${location.length}`
      );
    }

    return response;
  })
  .get('/session', async (c) => {
    const session = c.get('session');
    const user = c.get('user');

    if (!user) return c.body(null, 401);

    return c.json({
      session,
      user
    });
  })
  .route('/onboarding', onboardingRouter)
  .route('/account', accountRouter)
  .route('/course', courseRouter)
  .route('/domain', domainRouter)
  .route('/hls', hlsRouter)
  .route('/transcripts', transcriptsRouter)
  .route('/mail', mailRouter)
  .route('/media', mediaRouter)
  .route('/jobs', jobsRouter)
  .route('/license', licenseRouter)
  .route('/organization', organizationRouter)
  .route('/organization/sso', organizationSsoRouter)
  .route('/organization/token-auth', organizationTokenAuthRouter)
  .route('/sso', ssoDiscoveryRouter)
  .route('/dash', dashAnalyticsRouter)
  .route('/reports', reportsRouter)
  .route('/notifications', notificationsRouter)
  .route('/messages', messagesRouter)
  .route('/announcements', announcementsRouter)
  .route('/community', communityRouter)
  .route('/invite', inviteRouter)
  .route('/org-site/course', publicCourseRouter)
  .route('/org-site/og', orgSiteOgRouter)
  .route('/public-api/v1', v1Router)
  .route('/cohort', cohortRouter)
  .route('/caseload', caseloadRouter)
  .route('/apprenticeship', apprenticeshipRouter)
  .route('/lms', lmsRouter)
  .route('/register', registrationRouter)
  .route('/unsplash', unsplashRouter)
  .route('/widgets', publicWidgetsRouter)
  .route('/internal', internalRouter)
  .route('/agent', agentRouter)
  .route('/log', logRouter)

  // Error handling — HP/SA-5: the client gets a GENERIC message + the correlation id only; the full error
  // (stack/path/query) stays server-side in the log, keyed by the same id so support can trace it.
  .onError((err, c) => {
    // A deliberate 4xx AppError carries its own status + a safe, user-facing message (e.g. "wrong current
    // password") — honour it via handleError instead of masking every one as a generic 500. Genuinely
    // unexpected errors and 5xx AppErrors still get Sentry + the generic 500 + correlation id (HP/SA-5).
    if (err instanceof AppError && err.statusCode < 500) {
      recordApiError(c, err, err.statusCode, 'warn');
      return handleError(c, err);
    }
    Sentry.captureException(err);
    const correlationId = (c.get('correlationId') as string | undefined) ?? 'unknown';
    recordApiError(c, err, 500, 'error');
    console.error('[error]', { correlationId, error: err });
    return c.json({ success: false, error: 'Internal Server Error', code: 'INTERNAL_ERROR', correlationId }, 500);
  });

// Dev-only BullMQ dashboard at /admin/queues. Mounted after the typed RPC
// chain so it doesn't pollute the client type.
mountQueueDashboard(app);
