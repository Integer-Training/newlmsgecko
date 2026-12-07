// 429 handling for the dashboard fetch wrapper. Kept free of SvelteKit imports so it can be unit tested.

export const RATE_LIMIT_MESSAGE = "We're loading a lot at once — please try again in a moment.";
export const RATE_LIMIT_MAX_RETRIES = 2;
export const RATE_LIMIT_DEFAULT_WAIT_MS = 3000;
export const RATE_LIMIT_MAX_WAIT_MS = 15000;
/** Cap on the SUM of all 429 waits for one request, so retries can never stall a call for long. */
export const RATE_LIMIT_MAX_TOTAL_WAIT_MS = 20000;
const JITTER_MS = 500;

/** Only idempotent reads are ever retried automatically. */
export function isRetryableMethod(method?: string | null): boolean {
  const m = (method || 'GET').toUpperCase();
  return m === 'GET' || m === 'HEAD';
}

/** Retry-After (seconds) -> ms, capped at 15s, plus a little jitter. Default 3s when missing or invalid. */
export function retryAfterMs(res: Pick<Response, 'headers'>, random: () => number = Math.random): number {
  const raw = res.headers?.get?.('Retry-After');
  const secs = raw == null || raw === '' ? NaN : Number(raw);
  const base = Number.isFinite(secs) && secs >= 0 ? secs * 1000 : RATE_LIMIT_DEFAULT_WAIT_MS;
  return Math.min(base, RATE_LIMIT_MAX_WAIT_MS) + Math.floor(random() * JITTER_MS);
}

/**
 * Sends the request; on 429 for GET/HEAD waits Retry-After and retries (max 2). Returns the last response.
 * The total time spent waiting is capped at maxTotalWaitMs (20s); once the budget is used up the last 429 is returned.
 */
export async function sendWith429Retry(
  send: () => Promise<Response>,
  method: string | null | undefined,
  sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxTotalWaitMs: number = RATE_LIMIT_MAX_TOTAL_WAIT_MS
): Promise<Response> {
  let res = await send();
  if (!isRetryableMethod(method)) return res;
  let waited = 0;
  for (let i = 0; i < RATE_LIMIT_MAX_RETRIES && res.status === 429; i++) {
    const remaining = maxTotalWaitMs - waited;
    if (remaining <= 0) break;
    const wait = Math.min(retryAfterMs(res), remaining);
    await sleep(wait);
    waited += wait;
    res = await send();
  }
  return res;
}

/**
 * Wraps a fetch so EACH send gets its own timeout (instead of one timer for the whole call, which the 429 waits
 * used to eat up, turning a rate limit into a fake 408 'Request timeout'). timedOut() tells the caller whether an
 * AbortError came from our timer (-> 408) or from the caller's own signal (-> rethrow).
 */
export function createTimedSend(
  doFetch: (signal: AbortSignal | undefined) => Promise<Response>,
  timeoutMs: number,
  outerSignal?: AbortSignal | null,
  mergeSignals: (...s: Array<AbortSignal | null | undefined>) => AbortSignal | undefined = defaultMergeSignals
): { send: () => Promise<Response>; timedOut: () => boolean } {
  let didTimeOut = false;
  const send = async () => {
    const controller = new AbortController();
    const id = setTimeout(() => {
      didTimeOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await doFetch(mergeSignals(outerSignal, controller.signal));
    } finally {
      clearTimeout(id);
    }
  };
  return { send, timedOut: () => didTimeOut };
}

function defaultMergeSignals(...signals: Array<AbortSignal | null | undefined>): AbortSignal | undefined {
  const active = signals.filter((s): s is AbortSignal => Boolean(s));
  if (active.length <= 1) return active[0];
  const c = new AbortController();
  for (const s of active) {
    if (s.aborted) {
      c.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => c.signal.aborted || c.abort(s.reason), { once: true });
  }
  return c.signal;
}

/**
 * Account-load failure classification: only a real client error logs the user out. 408 (timeout), 429 (rate limit),
 * 0 / undefined (network) and 5xx are transient and must be retried, never treated as 'signed out'.
 */
export function isAuthFailureStatus(status: number | undefined | null): boolean {
  if (status == null) return false;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Shown on the sign-in page when the sign-in is blocked with a 429: either the per-account/IP failed-attempt throttle
 * (30 failed attempts / 15 min, packages/db/src/auth/login-throttle.ts) or the per-IP auth request bucket.
 */
export const SIGN_IN_RATE_LIMIT_MESSAGE = 'Too many sign-in attempts. Please wait a few minutes and try again.';
