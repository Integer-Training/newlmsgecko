// Gecko Apprenticeships — one tiny wrapper for every RPC call in this feature: runs the request, unwraps the
// { success, data } envelope and turns any failure (API error, zod validation error, network) into a message the
// UI can show as-is. Never throws.

import { RATE_LIMIT_MESSAGE } from '$lib/utils/services/api/rate-limit';
import { GENERIC_ERROR_MESSAGE, normalizeErrorMessage } from '$lib/utils/services/api/error-message';

export type CallResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** Reason for a failed response body (zod issues, { error }, { message }, plain/JSON text) via the shared normaliser. */
export function failureText(body: unknown, fallback: string): string {
  const text = normalizeErrorMessage(body);
  return text === GENERIC_ERROR_MESSAGE ? fallback : text;
}

/** For raw (non-envelope) responses such as CSV downloads: a failed response still shows WHY it failed. */
export async function responseFailureText(res: Response, fallback: string): Promise<string> {
  if (res.status === 429) return RATE_LIMIT_MESSAGE;
  try {
    return failureText(await res.clone().json(), fallback);
  } catch {
    return fallback;
  }
}

export async function call<T>(fn: () => Promise<Response>, fallback = 'Something went wrong'): Promise<CallResult<T>> {
  try {
    const res = await fn();
    if (res.status === 429) return { ok: false, error: RATE_LIMIT_MESSAGE };
    const body = (await res.json()) as { success?: boolean; data?: unknown };
    if (body?.success === true) return { ok: true, data: body.data as T };
    return { ok: false, error: failureText(body, fallback) };
  } catch (error) {
    if ((error as { status?: number } | null)?.status === 429) return { ok: false, error: RATE_LIMIT_MESSAGE };
    return {
      ok: false,
      error: error instanceof Error && error.message ? failureText(error.message, fallback) : fallback
    };
  }
}
