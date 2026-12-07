# ENV — environment surface (Phase 0 inventory)

Every env var the codebase reads, grouped by service, with its stock default and where the value
comes from **on our infra** (Supabase Postgres + Supabase Storage, Redis, SMTP; DigitalOcean in prod;
Mailpit locally). 🔒 = secret (never in git). Sources verified against the zod schemas
(`packages/core/src/config/env.ts`, `apps/jobs/src/config/env.ts`) and the `.env.example` files on
2026-08-11.

Env files are **per app** — there is no single root `.env` for local dev:
`apps/api/.env`, `apps/dashboard/.env`, `apps/jobs/.env`, `packages/db/.env` (root `.env` feeds
docker-compose interpolation only). Compose does not use `env_file:`; values interpolate from the
shell/root `.env`, and `BETTER_AUTH_SECRET` / `PRIVATE_SERVER_KEY` use `${VAR:?}` so the stack
refuses to start without them.

## 1. Core flags (read by API + dashboard + db)

| Var | Purpose | Stock default | Ours | 🔒 |
|---|---|---|---|---|
| `PUBLIC_IS_SELFHOSTED` | Master self-hosted switch (see §8) | `true` (root), `false` (dashboard example) | `true` everywhere. **Must match in API and dashboard env; build-time for the dashboard bundle** | |
| `NODE_ENV` | Runtime mode | `development` | per environment | |
| `DASHBOARD_ORIGIN` | Dashboard origin — auth baseURL (self-hosted), CSRF, email links | `http://localhost:3082` (docker) | local: `http://localhost:5173`; DO: our app URL | |
| `PUBLIC_SERVER_URL` | Direct API origin (browser-dev calls, SSR fallback) | `http://localhost:3081` (docker) | local: `http://localhost:3002`; DO: internal/api URL | |
| `PRIVATE_SERVER_URL` | SSR/proxy → API URL (internal network) | `http://api:3081` (docker) | local: `http://localhost:3002`; DO: internal service URL | |
| `PRIVATE_SERVER_KEY` | Dashboard↔API shared auth key (must match in both) | blank (script auto-generates) | generated once per env | 🔒 |
| `TRUSTED_ORIGINS` | Extra allowed origins for direct browser→API calls | empty | usually empty (proxy is same-origin) | |
| `PORT` | API listen port | 3002 (`apps/api/src/constants/index.ts:5`) | 3002 local; DO-assigned in prod | |

## 2. Database (Supabase Postgres for us)

Two connection strings, by design (Step 5). **Runtime** services use the Supabase
**transaction pooler (port 6543)** — the postgres-js client sets `prepare:false`
(the pooler runs in transaction mode, no prepared statements) and `ssl:'require'`.
**Migrations / DDL / admin scripts** use the **direct / session connection (port
5432)** — the transaction pooler can't run advisory locks, DDL, or drizzle-kit
migrate. Both come from the same Supabase project; only the port (and pooler vs
direct host) differ.

| Var | Purpose | Where read | Ours | 🔒 |
|---|---|---|---|---|
| `DATABASE_URL` | **Pooled** runtime conn string (6543) | `packages/db/src/drizzle.ts` (shared client → api, jobs, seed) | Supabase **transaction pooler** URL, port 6543 | 🔒 |
| `DIRECT_DATABASE_URL` | **Direct** conn string (5432) for migrations/DDL | `drizzle.config.ts`, `scripts/db-setup.ts`, `baseline.ts`, `db-reset.ts` (via `scripts/db-connection.ts`) | Supabase **direct or session pooler** URL, port 5432 | 🔒 |
| `DATABASE_SSL` | SSL escape hatch — default is SSL **required** | drizzle.ts + admin scripts | unset (SSL on); `disable` only for a plain local PG | |
| `PRIVATE_DATABASE_URL` | Legacy fallback read after DATABASE_URL | drizzle.ts, jobs, scripts | unused by us | 🔒 |
| `DATABASE_POOL_MAX` | postgres-js pool size | drizzle.ts | tune vs Supabase pooler client limit; compose passes `DATABASE_POOL_MAX` to the api and `JOBS_DATABASE_POOL_MAX` to jobs (both default 10; budget table in `docs/DEPLOY.md`) | |
| `POSTGRES_DB/USER/PASSWORD` | docker-compose local Postgres container only | compose | **unused** — the local Postgres container is retired (Supabase is external); see the flag comment atop `docker-compose.yaml` | 🔒 |

**Which Supabase value goes where.** From the project's *Connect* dialog, copy:
the **Transaction pooler** URI (`...pooler.supabase.com:6543`) → `DATABASE_URL`; the
**Direct connection** URI (`db.<ref>.supabase.co:5432`) or, on an IPv4-only network,
the **Session pooler** URI (`...pooler.supabase.com:5432`) → `DIRECT_DATABASE_URL`.
The DB password is embedded in those URIs. Set both in `apps/api/.env`;
`apps/jobs/.env` needs only `DATABASE_URL`; `packages/db/.env` needs
`DIRECT_DATABASE_URL`. **Local now, DigitalOcean later:** on DO set the same two
vars (plus `DATABASE_SSL` left unset) as service env — nothing else changes; the
image entrypoint's `db:setup` will migrate over `DIRECT_DATABASE_URL`.

## 3. Auth

| Var | Purpose | Stock default | Ours | 🔒 |
|---|---|---|---|---|
| `BETTER_AUTH_SECRET` | Session signing secret (stack refuses to start unset) | blank | generated per env | 🔒 |
| `AUTH_COOKIE_DOMAIN` | Cookie domain override (`apps/api/.env.example:9`) | blank | unset (host-only cookies) | |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth login (social login disabled when absent) | blank | unset for now | 🔒 |
| `LICENSE_KEY` | Enterprise license (SSO, token-auth, no-tracking) — sent to enterprise-api.classroomio.dev | blank | unset; the license call itself gets patched in Step 4 | 🔒 |

## 4. Storage (Supabase Storage, S3-compatible, for us)

Read by `packages/core/src/config/storage.ts` (API) and `apps/jobs/src/config/storage.ts`
(worker) — it's a generic `@aws-sdk/client-s3` client, so this is pure configuration (no
adapter). Preference: `OBJECT_STORAGE_*` → Cloudflare R2 fallback → throw.

**Bucket privacy (Step 6):** `documents` and `videos` are **private** — every read/write
goes through the app via S3 **presigned URLs** (`packages/core/src/utils/s3.ts`); an
unauthenticated direct object URL is denied. `media` is **public-read** (course images,
avatars, thumbnails, OG images) and served via `OBJECT_STORAGE_MEDIA_PUBLIC_BASE_URL` — this
mirrors the stock layout (stock MinIO also made only `media` public) and keeps image
rendering working without a signed-URL refactor. Coursework `.docx` and lesson attachments
live in the **private `documents`** bucket. *(Follow-up if avatar/image privacy is ever
required: route media through signed URLs too.)*

| Var | Purpose | Ours | 🔒 |
|---|---|---|---|
| `OBJECT_STORAGE_ENDPOINT` | S3 endpoint (server-side) | `https://<ref>.storage.supabase.co/storage/v1/s3` | |
| `OBJECT_STORAGE_PUBLIC_ENDPOINT` | Endpoint for presigned URLs (browser-reachable) | same Supabase S3 endpoint | |
| `OBJECT_STORAGE_ACCESS_KEY_ID` / `OBJECT_STORAGE_SECRET_ACCESS_KEY` | S3 creds | Supabase S3 access keys (Project Settings → Storage → S3 Access Keys) | 🔒 |
| `OBJECT_STORAGE_REGION` | S3 region (SigV4) | project region, e.g. `eu-west-1` | |
| `OBJECT_STORAGE_FORCE_PATH_STYLE` | Path-style addressing | **`true`** — required for Supabase S3 | |
| `OBJECT_STORAGE_BUCKET_VIDEOS/DOCUMENTS/MEDIA` | Bucket names | `videos`/`documents`/`media` (created in Supabase; videos+documents private, media public) | |
| `OBJECT_STORAGE_MEDIA_PUBLIC_BASE_URL` | Public base for the media bucket | `https://<ref>.storage.supabase.co/storage/v1/object/public/media` | |
| `MINIO_ROOT_USER/PASSWORD` | MinIO container only | unused — MinIO retired (see compose comment) | 🔒 |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_KEY`, `CLOUDFLARE_SECRET_ACCESS_KEY`, `CLOUDFLARE_BUCKET_DOMAIN`, `CLOUDFLARE_IMAGE_BUCKET_DOMAIN`, `CLOUDFLARE_BUCKET_ID` | R2 fallback storage | unset | unused | 🔒 |
| `CLOUDFLARE_RENDERING_API_KEY` | CF browser-rendering (certificate PDFs) | unset | unused (certificates out of scope) | 🔒 |
| `HLS_SIGNING_SECRET` | Signs `cio_hls` playback cookie (pairs with tenant-router) | blank | unset (HLS disabled when self-hosted anyway) | 🔒 |
| `HLS_COOKIE_FAST_PATH` | Phase I: a verified `cio_hls_<assetId>` cookie on GET/HEAD `/hls/:assetId/*` skips the session/Actor lookup and the per-user rate bucket (own asset+IP limiter). Set `false`/`0` to roll back | `true` | optional | |

## 5. Redis + jobs

| Var | Purpose | Stock default | Ours | 🔒 |
|---|---|---|---|---|
| `REDIS_URL` | BullMQ + cache. **Required by the worker (throws if unset); no default anywhere** | `redis://redis:6379` (docker) | local: `redis://localhost:6379`; DO: managed/droplet Redis | 🔒 |
| `MEDIA_WORKER_CONCURRENCY`, `TRANSCRIBE_WORKER_CONCURRENCY`, `EMAIL_WORKER_CONCURRENCY`, `AGENT_COURSE_GENERATION_WORKER_CONCURRENCY` | Per-worker tuning | unset (code default; docker-compose.deploy.yaml sets media to 1 for the 4 GB droplet) | defaults fine | |
| `QUEUE_DASHBOARD_PASSWORD` | Basic-auth for `/admin/queues` (core schema) | unset → dashboard hidden in prod | set if we want the queue UI | 🔒 |
| `QUEUE_DASHBOARD_ADMIN_EMAILS` / `QUEUE_DASHBOARD_TOKEN` | Alternative queue-dashboard access (api example) | unset | optional | 🔒 |

## 6. Email (SMTP; Mailpit locally)

Chosen at runtime: `ZOHO_TOKEN` set → ZeptoMail, else nodemailer SMTP (`packages/email/src/send.ts:132`).
API sends auth-flow emails itself; everything else goes through the jobs worker — both need the vars.

| Var | Purpose | Stock default | Ours | 🔒 |
|---|---|---|---|---|
| `SMTP_HOST` / `SMTP_PORT` | SMTP server (465 = implicit TLS, else STARTTLS enforced unless `SMTP_ALLOW_INSECURE`) | blank | local: Mailpit (**`127.0.0.1:1025`** — not `localhost`, which resolves to IPv6 `::1`); prod: real SMTP | |
| `SMTP_USER` / `SMTP_PASSWORD` | SMTP auth (optional when `SMTP_ALLOW_INSECURE=true`) | blank | empty for Mailpit; per provider in prod | 🔒 |
| `SMTP_SENDER` | **From** identity — full `"Name" <addr>` (env-driven; falls back to a ClassroomIO default only if unset) | blank | local `'"Pearl LMS" <noreply@pearl.local>'`; prod: `'"Pearl LMS" <noreply@yourdomain>'` | |
| `SMTP_REPLY_TO` | **Reply-To** identity — env-driven (Step 7; was hardcoded to `help@classroomio.com` before) | blank | local `'"Pearl LMS Support" <support@pearl.local>'`; prod: your support address | |
| `SMTP_ALLOW_INSECURE` | **Dev only.** `true` lets nodemailer use an unauthenticated, non-TLS catcher (Mailpit): auth optional, `requireTLS` dropped. Unset = stock behaviour, zero prod impact. Added on the fork (Step 3). | unset | `true` in local api+jobs; **unset on DigitalOcean** | |
| `ZOHO_TOKEN` | ZeptoMail switch — **leave unset or SMTP is ignored** | unset | unset | 🔒 |
| `COURSEWORK_EMAILS_ENABLED` | PearlLMS Phase 3 Step 6 — the two coursework notifications (submission → allocated tutor; result → learner). **Default ON**; set to the string `"false"` to disable BOTH. Read at call time, so it flips without a rebuild. | n/a (fork) | leave unset (on); set `false` to silence both | |

**Production SMTP (to decide / placeholders).** All mail is env-driven, so real
credentials slot in unchanged at deploy time — set `SMTP_HOST`, `SMTP_PORT`
(587 STARTTLS or 465 implicit TLS), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SENDER`,
`SMTP_REPLY_TO` on the DigitalOcean services and leave `SMTP_ALLOW_INSECURE` unset.
Provider not yet chosen — any SMTP provider works (Zoho ZeptoMail, AWS SES,
Postmark, Resend SMTP, etc.); `ZOHO_TOKEN` additionally switches `@cio/email` to
ZeptoMail's HTTP API instead of SMTP. Email branding is still ClassroomIO — see
`docs/TODO-BRANDING.md` (deferred; not functionally broken).

## 7. Optional integrations (all off-by-default; keep unset unless we opt in)

| Var | Purpose | 🔒 |
|---|---|---|
| `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, `MOONSHOT_API_KEY` | AI assistant / course-gen / Whisper transcription | 🔒 |
| `UNSPLASH_API_KEY` | Cover-image search | 🔒 |
| `SENTRY_DSN` + `SENTRY_ENABLED=true`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` (API) / `PUBLIC_SENTRY_DSN` + `PUBLIC_SENTRY_ENABLED=true`, `PUBLIC_SENTRY_ENVIRONMENT`, `PUBLIC_SENTRY_TRACES_SAMPLE_RATE`, `PUBLIC_SENTRY_REPLAYS_SESSION_SAMPLE_RATE`, `PUBLIC_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE` (dashboard) | Error tracking, **off unless both the DSN and the opt-in flag are set** (K6; self-hosting alone no longer blocks it). `sendDefaultPii=false`; traces default 0.05; replay rates default 0 (session and on-error). The browser also needs the Sentry ingest host in `CSP_CONNECT_SRC_DOMAINS` | 🔒 |
| `TINYBIRD_TOKEN`, `TINYBIRD_BASE_URL` | AI-agent observability (skipped when unset) | 🔒 |
| `JINA_API_KEY`, `AGENT_MAX_FETCHES_PER_CONVERSATION` (def 15), `AGENT_MAX_FETCHES_PER_ORG_PER_DAY` (def 500) | Agent URL-reader limits | 🔒 |
| `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_TOKEN_PACK_PRODUCT_ID`, `POLAR_SERVER` | Vendor billing (moot: self-hosted auto-gets ENTERPRISE plan) | 🔒 |
| `PUBLIC_GOOGLE_PICKER_CLIENT_ID` / `PUBLIC_GOOGLE_PICKER_API_KEY` | Drive video picker | 🔒 |
| `APPROXIMATED_*` (API_KEY, TARGET_ADDRESS, DNS_TARGET_IP, DNS_TARGET_CNAME) | Vendor custom-domain edge (cloud only) | 🔒 |
| `PROJECT_ID_VERCEL` / `TEAM_ID_VERCEL` | Legacy vendor domain mgmt | 🔒 |
| `SSO_ENCRYPTION_KEY` | Future SAML SSO | 🔒 |
| `OPENAPI_URL`, `PUBLIC_API_OPENAPI_URL` | OpenAPI spec publishing/fetch (vendor docs) | |
| `PUBLIC_EMBED_BASE_URL` | Embeds base URL | |

## 8. Dashboard-only (SvelteKit `$env`)

| Var | Purpose | Ours |
|---|---|---|
| `PRIVATE_APP_HOST` / `PRIVATE_APP_SUBDOMAINS` | Tenant domain routing (cloud); self-hosted skips subdomain resolution | stock (`localhost`/`app`) — irrelevant when self-hosted |
| `PUBLIC_SOURCE_REPO_URL` | **AGPL-3.0** — repo shown by the visible "Source code (AGPL-3.0)" link (login page + logged-in sidebar footer). Runtime-config via `$env/dynamic/public`; defaults to the LMSclassroom fork | `https://github.com/Integer-Training/LMSclassroom` |
| `PUBLIC_APP_TITLE`, `PUBLIC_APP_DESCRIPTION`, `PUBLIC_OG_IMAGE_URL` | Custom branding meta tags | set to Pearl branding later |
| `PUBLIC_MEDIA_CDN_URL` | Public CDN base for media/OG | unset |
| `ALLOWED_EXTERNAL_DOMAINS`, `CSP_SCRIPT_SRC_DOMAINS`, `CSP_STYLE_SRC_DOMAINS`, `CSP_CONNECT_SRC_DOMAINS`, `CSP_FRAME_SRC_DOMAINS`, `CSP_FONT_SRC_DOMAINS`, `CSP_MEDIA_SRC_DOMAINS`, `CSP_FRAME_ANCESTORS_DOMAINS` | Runtime CSP allowlists (self-hosted starts from `'self'` only — `csp-domains.js:63-73`) | add Supabase Storage host so media loads |
| `UPLOAD_MAX_{DOCUMENT,IMAGE,VIDEO,EXERCISE_FILE,AGENT_DOCUMENT,LANDING_IMAGE,THUMBNAIL}_MB` | Upload caps (defaults **50**/5/800/2/5/0.5/5; DOCUMENT is 50MB for learner coursework) — set on BOTH api and dashboard. NB the Supabase `documents` bucket has no per-file limit set, so this app cap governs. | stock for now |
| `CI_ENVIRONMENT` | `cloudflare` switches the SvelteKit adapter | unset (adapter-node) |
| `CIO_VERSION` | docker-compose.images tag | unused (we build from source) |
| `SKIP_DB_SETUP` | Skips db:setup in the api container entrypoint (`docker/entrypoint-api.sh`) | default false; `docker-compose.deploy.yaml` sets it `true` on the api because the one-shot `migrate` service runs db:setup first |

## 9. `PUBLIC_IS_SELFHOSTED` — where it's read and what it changes

Declared `packages/core/src/config/env.ts:48`. API/db read via `@cio/core/config/env` or
`process.env`; dashboard via `$env/static/public` (**inlined at build time**).

**API** (`apps/api/src/`): `services/onboarding.ts:28` (the one-org 403) and `:64` (auto-ENTERPRISE
plan); `middlewares/license.ts:15` (cloud skips license checks); `middlewares/signup-guard.ts:46`
(org-context signup rules); `services/account/profile.ts:37,53` (license fetch; auto-enrol org-less
users as STUDENT); `services/license.ts:19` (the enterprise-api call only fires when selfhosted);
`services/course/completion.ts:276` (certificates always enabled); `services/organization/student-limit.ts:63`
(exempt from plan caps); `services/organization/automation-usage.ts:64`; `services/org/og.ts:14`;
`instrument.ts:11` (Sentry skip).

**Dashboard** (`apps/dashboard/src/`): `lib/features/app/layout-setup.ts:26` (single org via
`getFirstOrg`, skips ALL subdomain/custom-domain tenant resolution); `init.svelte.ts:396,427`
(onboarding redirect + LMS routing); `lib/utils/store/org.ts:102,115,159,165,175` (origins;
`isEnterprisePlan` always true; API access); `store/app.ts:29` (student experience by role);
`services/auth/client.ts:29` (auth baseURL = `<origin>/api/auth`); `features/license/api/license.svelte.ts:20`;
`org-switcher.svelte:22,51` (hides org switching/creation UI); `lms-navigation.ts:71` (certificates
nav); `functions/appSetup.ts:24` (cloud-analytics path skip); `services/sentry/index.ts:5` +
`hooks.client.ts:7` (Sentry off); `services/userjot/index.ts:12` (UserJot off);
`functions/metaTags.server.ts:8`; `routes/+layout.server.ts:37`;
`routes/(app)/org/[slug]/+layout.server.ts:17` and `+layout.svelte:38`;
`upload-video.svelte:37` (HLS disabled); `automation/pages/api.svelte:39` (copy);
`svelte.config.js:11-12` (build-time CSP domains).

**db package**: `packages/db/src/auth.ts:34` (skip oAuthProxy plugin); `constants.ts:3,37` (auth
baseURL from `DASHBOARD_ORIGIN`); `auth/hooks/create-profile.ts:16` (first-signup auto-verify).

**Gotcha (upstream AGENTS.md:667):** setting it only in the dashboard env leaves the API in cloud
mode (second orgs allowed, no license gating) while the UI renders self-hosted. Set it in BOTH.
Read at process start — restart after changing. Dashboard value is baked into the built bundle.

## 10. Deploy-only (DigitalOcean droplet — `.env.deploy.example`)

Set on the droplet only (see `docs/DEPLOY.md`); not used in local dev.

| Var | Purpose | Ours |
|---|---|---|
| `APP_DOMAIN` | Bare domain Caddy issues the TLS cert for | `learn.epearlacademy.com` |
| `PUBLIC_APP_URL` | Public `https://` app URL — API `PUBLIC_SERVER_URL`/`DASHBOARD_ORIGIN`/`TRUSTED_ORIGINS` and the dashboard `ORIGIN` all derive from it | `https://learn.epearlacademy.com` |

The Supabase, storage, SMTP, secrets, and `PUBLIC_SOURCE_REPO_URL` values on the droplet
are the same vars documented in §1–§9 above.

## 11. Operational / build vars (Phase-10 HP/SW-24 — were used in code but undocumented)

| Var | Purpose | Ours |
|---|---|---|
| `AI_TUTOR_CAP_ENFORCED` | Enforces the AI-tutor per-org usage cap (`services/agent/tutor-usage.ts:28`). AI is off by default here, so this is inert until AI features are enabled. | _unset (AI disabled)_ |
| `FFMPEG_PATH` / `FFPROBE_PATH` | Absolute paths to the ffmpeg/ffprobe binaries the media worker shells out to (`packages/jobs/src/utils/ffmpeg.ts:14`). Only needed on the host running the media/HLS worker; falls back to the binaries on `PATH`. | _unset (uses PATH)_ |
| `CLOUDFLARE_API_TOKEN` | **Secret.** Used only by the one-off embed-upload build script (`apps/embeds/scripts/upload-embeds.ts:54`) to publish the embed bundle to Cloudflare — a build/release tool, NOT read by the running app. Keep out of the runtime env. | _not set in app runtime_ |

## 11a. Deploy / runtime knobs added by the Pearl port (all optional; unset = default)

| Var | Default | Purpose |
|---|---|---|
| `MIGRATION_LOCK_TIMEOUT` / `MIGRATION_STATEMENT_TIMEOUT` | `5s` / `60s` | `lock_timeout` / `statement_timeout` of the one-shot `migrate` service (`db-setup.ts`); raise per run for a heavy migration. |
| `MIGRATE_MEM_LIMIT`, `API_MEM_LIMIT`, `DASHBOARD_MEM_LIMIT`, `REDIS_MEM_LIMIT`, `CADDY_MEM_LIMIT` | 512m / 768m / 768m / 512m / 128m | compose `mem_limit` ceilings (4 GB droplet + swap). |
| `JOBS_MEM_LIMIT` | `1000m` | jobs container ceiling (ffmpeg/Whisper children need the headroom). |
| `MEDIA_WORKER_CONCURRENCY` | compose `1` (code `2`) | parallel media (HLS) jobs. |
| `DASH_CACHE_TTL_MS` | `60000` | fresh window of the dashboard report caches (single-flight + stale-while-revalidate); `0` disables them. |
| `HLS_COOKIE_FAST_PATH` | on | `false`/`0`/`off` re-enables the full session lookup on every HLS segment. |
| `PROGRESS_BATCHED` | on | see §14. |
| `DASHBOARD_BODY_SIZE_LIMIT` | `26214400` (25 MiB) | adapter-node `BODY_SIZE_LIMIT` for server-proxied uploads; the apprenticeship presign path (512 MiB) goes straight to storage. |
| `RETENTION_PURGES_ENABLED`, `COMPLIANCE_EXPIRY_SCAN_ENABLED`, `COMPLIANCE_REMINDER_SCAN_ENABLED`, `APPR_UPLOAD_CLEANUP_ENABLED` | all `false` | destructive / data-changing jobs stay OFF until the owner approves (see the Resilience table). |
| `SENTRY_DSN` + `SENTRY_ENABLED` (api), `PUBLIC_SENTRY_DSN` + `PUBLIC_SENTRY_ENABLED` (browser) | off | error tracking needs BOTH a DSN and the opt-in flag. |

## 12. Web & auth hardening baseline (Phase 10 Step 4) — which control lives at which layer

The baseline controls and where each is enforced (so a future maintainer edits the right layer):

| Control | Layer / file | Notes |
|---|---|---|
| **HSTS** | **Caddy** (`docker/Caddyfile`) | Only the TLS-terminating proxy should assert HSTS. 2y + `includeSubDomains; preload`. |
| **X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy** | Caddy (`docker/Caddyfile`) + dashboard `hooks.server.ts` (`security-headers.ts`, set-if-absent) | Defense-in-depth: Caddy in prod, the SvelteKit hook covers dev / any non-Caddy path. |
| **CSP** | dashboard `svelte.config.js` (build-time base) + `hooks.server.ts` (`applyCspExtensions`, runtime env allow-lists) | Self-hosted base = `default-src 'self'` + empty external lists; operators add real hosts via the `CSP_*_DOMAINS` vars (§8). Enforced `script-src` = `'self' … 'unsafe-eval'` (PDF.js-forced), `style-src` = `'self' 'unsafe-inline'` (Svelte-forced). `unsafe-hashes` removed. A **report-only canary** (stricter: no `unsafe-eval`) runs alongside → `/csp-report`. |
| **API response headers** | api `app.ts` (Hono `secureHeaders()`) | The api sets its own `X-Content-Type-Options`/frame headers; `crossOriginResourcePolicy: 'cross-origin'` is deliberate (it's an API consumed cross-origin; CORS gates readers). |
| **Cookies** | Better Auth (`packages/db/src/auth.ts`) | `useSecureCookies` pinned in production; session cookie httpOnly + SameSite=Lax (better-auth defaults — SameSite=Lax is the primary CSRF defense for the cookie-authed JSON API). |
| **CSRF** | SvelteKit `kit.csrf` (default `checkOrigin: true`, not disabled) + Better Auth `trustedOrigins`/`csrf_token` for `/api/auth/*` + `sessionCors` | Native form POSTs → SvelteKit origin check; auth endpoints → better-auth token; app JSON API → SameSite=Lax cookie + CORS. Verified, no gap. |
| **Rate limits** | api (`middlewares/rate-limiter.ts`, prod-only Redis) + better-auth `rateLimit.customRules` | Values config-driven from `@cio/utils` (`LOGIN_RATE_LIMIT` etc.). Login 10/15min, reset 5/hr, upload 30/hr, unauth email 5/hr, proxy 20/hr. |
| **Session / token policy** | Better Auth (`auth.ts`, `email-password.ts`) | Session 7d rolling; email-verify 24h; reset 1h; invite 7d; minPasswordLength 10. |
| **Error hygiene** | api (`middlewares/correlation-id.ts`, `utils/errors.ts`, `app.ts` onError) + dashboard `hooks.server.ts` handleError | Client gets a generic message + `correlationId` (echoed in `x-correlation-id`); full detail stays in the server log keyed by the same id. |

**CSP click-through checklist (owner, browser + console open — the SA-1b tightening evidence).** Load a production build; with DevTools console open, exercise: login → dashboard → a course → a lesson with **rich text + an uploaded file + a video** (HLS and an external embed if used) → coursework upload → PDF/docx preview → admin authoring (create/edit a lesson) → org settings. Watch for **`Content-Security-Policy-Report-Only` violation** lines (the strict canary). If the ONLY report-only violations are `script-src`/`eval` from PDF.js, `unsafe-eval` can later be moved behind a worker-scoped exception; if there are **zero** report-only violations, remove `unsafe-eval` from the enforced `script-src` too. Any **enforced** (not report-only) CSP error means a real break — capture the directive + URL and it becomes a register entry.

## 13. Per-request lookup caches (scalability Phase C) — kill switches

None of these cache authorization. Roles, status and allocation are always read fresh (one query per request).

| Var | Read by | Purpose | Default |
|---|---|---|---|
| `ORG_CACHE_TTL_MS` | API + dashboard | Shared kill switch / TTL for the in-process org caches: first-org reads (API, 30s), the dashboard root-layout org lookup (60s), the OG CDN HEAD memo and OG render cache. `0` disables them all. Empty/missing org answers are cached ~2s at most. | _unset (30s API / 60s dashboard)_ |
| `COURSE_ORG_CACHE_TTL_MS` | API | courseId -> orgId binding cache for `requireCourseInOrg` (evicted on course delete). `0` disables. | _unset (10 min)_ |
| `ORG_OG_CACHE_TTL_MS` | API | In-memory OG image render cache per siteName. `0` disables. | _unset (5 min)_ |
| `SSR_SESSION_MEMO_TTL_MS` | dashboard | OPTIONAL cross-request memo of the SSR get-session result (clamped to 5s; `none`/`error` at most 1s). **Off by default** — it would let a deactivation/role change lag by that long on SSR pages (the API still re-checks every call). Concurrent identical lookups are always coalesced. | _unset (off)_ |

## 14. Learner progress batching (scalability Phase F) — kill switch

| Var | Read by | Purpose | Default |
|---|---|---|---|
| `PROGRESS_BATCHED` | API | `false`/`0`/`off`/`no` switches the learner-progress readers (course progress, the completion rule inside the marking transaction, the outline unlock map and the material-download unlock check) back to the per-unit `hasLearnerPassedUnit` helper (~2 queries per unit). The default batched path (`getPassedLessonIdsForLearnerCourse`, 2–3 queries per course) is proven result-identical by `apps/api/src/__tests__/perf-f/progress-equivalence.test.ts`. Read per call; nothing is cached, so deactivation/allocation/role rules are unaffected. | _unset (on)_ |

## Resilience, retention and scans (scalability Phase J)

All optional; unset = the default shown. Flags read `false`, `0`, `off` or `no` as OFF.

| Var | Default | Purpose | Read by |
|---|---|---|---|
| `SHUTDOWN_TIMEOUT` | api 25 (s), jobs 270 (s), dashboard 30 (s) | Seconds in-flight requests / jobs may finish after SIGTERM before connections are cut. Keep it below the compose `stop_grace_period` (api 60s, dashboard 60s, jobs 300s). | `apps/api/src/shutdown.ts`, `apps/jobs/src/utils/shutdown.ts`, adapter-node |
| `REPORT_STATEMENT_TIMEOUT_MS` | `20000` | Transaction-local `statement_timeout` on the known heavy org report reads only (`0` = off). Never set on the shared role. | `packages/db/src/drizzle.ts` |
| `SYSTEM_EVENT_THROTTLE_WINDOW_MS` | `60000` | One `api.error` / `client.error` row per (type, path, status) per window, with a suppressed count (`0` = off). Security events are never throttled. | `packages/db/src/system-events.ts` |
| `FFMPEG_TIMEOUT_MS` | 30 min + 10 min/GiB, max 60 min | Hard ceiling for one ffmpeg run. | `apps/jobs/src/utils/ffmpeg.ts` |
| `RETENTION_PURGES_ENABLED` | `false` | Master switch for the nightly (03:30 UTC) batched purges. OFF until the owner explicitly approves deleting existing data; the per-table flags below only apply once this is `true`. `audit_event` is never purged. | `apps/jobs/src/workers/maintenance.ts` |
| `RETENTION_SESSIONS_ENABLED` | `true` | Delete sessions expired for more than 1 day, keeping each user's newest session unless a login event is at least as recent (so "last seen" never changes). | same |
| `RETENTION_VERIFICATIONS_ENABLED` | `true` | Delete expired verification tokens. | same |
| `RETENTION_NOTIFICATIONS_ENABLED` | `true` | Delete READ notifications older than 90 days (unread are kept forever). | same |
| `RETENTION_DEAD_LETTER_ENABLED` | `true` | Delete `dead_letter_job` rows older than 90 days. | same |
| `RETENTION_ANALYTICS_EVENTS_ENABLED` | `true` | Delete raw `analytics_page_event` rows older than 180 days AND already rolled up. | same |
| `RETENTION_JOB_RECORDS_ENABLED` | `true` | Delete finished `job_step` / `media_job` rows older than 90 days (the newest media job per asset is kept). | same |
| `COMPLIANCE_EXPIRY_SCAN_ENABLED` | `false` | Schedule the daily (02:00 UTC) compliance expiry scan in the jobs worker. OFF until the owner approves it (it rolls lapsed compliance cycles, changing existing data). | same |
| `COMPLIANCE_REMINDER_SCAN_ENABLED` | `false` | Schedule the daily (02:30 UTC) compliance status/reminder-event scan. Changes learner compliance statuses, so it needs an explicit go-ahead. | same |
| `APPR_UPLOAD_CLEANUP_ENABLED` | `false` | Gecko only. The daily apprenticeship upload clean-up deletes abandoned / removed apprenticeship files from object storage; the scheduler stays registered but the run is a no-op until this is `true`. | `apps/jobs/src/workers/maintenance.ts` |
| `COHORT_GOAL_REMINDER_EMAILS_ENABLED` | `false` | Lets `POST /internal/compliance/send-cohort-goal-reminders` actually enqueue emails. | `apps/api/src/utils/feature-flags.ts` |
