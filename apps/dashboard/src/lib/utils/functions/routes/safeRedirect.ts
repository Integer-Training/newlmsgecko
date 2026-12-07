import { safeRedirect } from './needsPasswordChange';

/**
 * The post-login `?redirect=` target, kept on this site. Only a same-site path is honoured; anything else
 * (an absolute URL, a protocol-relative `//host`, a backslash trick, a control character, the change-password page,
 * or nothing) falls back to `/`, which the root load sends on to the caller's role home. Whether the caller may see
 * the page is still decided by that page's server guard; a wrong-role page bounces to `/` as well
 * (see $lib/server/guards). One parser only: this wraps `safeRedirect` from ./needsPasswordChange.
 */
export function safeRedirectPath(value: string | null | undefined): string {
  return safeRedirect(value) ?? '/';
}
