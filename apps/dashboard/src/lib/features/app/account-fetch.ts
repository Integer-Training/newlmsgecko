import { isAuthFailureStatus } from '../../utils/services/api/rate-limit';

export type AccountFetchOutcome<T> =
  | { kind: 'ok'; result: T }
  | { kind: 'unauthenticated'; detail: string }
  | { kind: 'error'; detail: string };

/**
 * Backoff (ms) between /account retries after a rate limit (429), timeout (408), server error (5xx) or network error;
 * 3 retries, then give up WITHOUT signing out. Long enough for a per-IP rate-limit window to clear (this is what fixed
 * the 429 -> sign-out -> login -> /account 429 loop), so keep it at 5s / 10s / 20s.
 */
export const ACCOUNT_RETRY_DELAYS_MS = [5_000, 10_000, 20_000];

export const ACCOUNT_LOAD_FAILED_MESSAGE = 'We could not load your account. Please refresh the page in a moment.';

type RawAccountResponse = { status: number; body: { success?: boolean; code?: string } | null | undefined };

/**
 * Loads /account, retrying transient failures. The only outcome where the caller should sign the user out is
 * 'unauthenticated': a real client error (any 4xx except 408 and 429 - e.g. 401, or 404 for a deleted account), or a
 * 200 whose body says `success: false`. Network errors, 408, 429 and 5xx are retried with backoff, then reported as
 * 'error' so the session is kept (see isAuthFailureStatus in services/api/rate-limit).
 */
export async function fetchAccountWithRetry<T extends { success: true }>(
  fetchOnce: () => Promise<RawAccountResponse>,
  delays: number[] = ACCOUNT_RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<AccountFetchOutcome<T>> {
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const { status, body } = await fetchOnce();

      if (body?.success) return { kind: 'ok', result: body as unknown as T };

      const detail = JSON.stringify(body ?? { status });
      if (isAuthFailureStatus(status)) return { kind: 'unauthenticated', detail };
      // A 200 that is not a success is a definite rejection too (the old behaviour); 429/408/5xx are transient.
      if (status >= 200 && status < 300) return { kind: 'unauthenticated', detail };
      console.error('Error fetching account: HTTP', status);
    } catch (error) {
      console.error('Error fetching account:', error);
    }

    if (attempt < delays.length) await sleep(delays[attempt]);
  }

  return { kind: 'error', detail: ACCOUNT_LOAD_FAILED_MESSAGE };
}
