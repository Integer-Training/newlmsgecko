<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';

  import { UpgradeModal, PageLoadProgress, PageRestricted } from '$features/ui';
  import ImpersonationBanner from '$features/ui/impersonation-banner.svelte';
  import { VerifyEmailModal } from '$features/onboarding/components';
  import { CommandPalette, KeyboardShortcutListener } from '$features/search';
  import { isPublicRoute } from '$lib/utils/functions/routes/isPublicRoute';
  import { currentOrg } from '$lib/utils/store/org';
  import { authClient } from '$lib/utils/services/auth/client';
  import { classroomio } from '$lib/utils/services/api';
  import { profile } from '$lib/utils/store/user';
  import { needsPasswordChange, changePasswordUrl } from '$lib/utils/functions/routes/needsPasswordChange';
  import { readImpersonatingName } from '$lib/utils/functions/impersonation';
  import { Spinner } from '@cio/ui/base/spinner';
  import { appInitApi } from '$features/app/init.svelte';
  import { createVisiblePoll } from '$lib/utils/functions/visible-poll';

  interface Props {
    children?: import('svelte').Snippet;
    data: {
      isOrgSite: boolean;
      orgSiteName: string;
      org: import('$features/app/types').AccountOrg | null;
      skipAuth: boolean;
      locals: import('$lib/utils/services/auth/public-locals').PublicLocals;
    };
  }

  let { children, data }: Props = $props();

  let path = $derived(page.url.pathname);

  const session = authClient.useSession();
  let authed = $derived(!!$session.data);

  // Backoff schedule (ms) for re-checking the session after a failed (not "signed out") check.
  const SESSION_RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 20_000, 45_000];
  let sessionRetries = 0;

  // Live-presence heartbeat: while signed in AND the tab is visible, ping every 60s (+-20% jitter) so "Online now"
  // reflects real activity (the panel counts sessions refreshed within 5 minutes, so the cadence stays 60s). A
  // hidden tab stops pinging and drops out of "Online now" after 5 minutes — intended; it pings again as soon as
  // the tab is visible. Best-effort: failures only back the poll off (the shared helper), nothing is surfaced.
  onMount(() => {
    const poll = createVisiblePoll({
      intervalMs: 60_000,
      isEnabled: () => authed,
      task: async () => {
        try {
          await classroomio.account.heartbeat.$post();
          return true;
        } catch {
          return false;
        }
      }
    });
    poll.start();
    return () => poll.stop();
  });

  // First-login password change: while an admin-provisioned account still has its temporary password, every app
  // page is replaced by a spinner and sent to /change-password (the requested page is kept as ?redirect=). Reactive,
  // so it also catches client-side navigation and typed URLs. Skipped while an admin is impersonating ("Login As").
  let impersonating = $state(false);
  onMount(() => {
    impersonating = !!readImpersonatingName();
  });
  let mustChangePassword = $derived(authed && !impersonating && needsPasswordChange($profile, path));
  // While the signed-in account is still loading we don't know the flag yet: show the spinner instead of an empty
  // shell (prevents a brief flash of the dashboard before the password page). `loading` always ends, so no hang.
  // Covers the whole gap: session still resolving after login, and /account not yet loaded. Safety net: after 10s the
  // page renders anyway, so a stalled load can never leave anyone stuck on a spinner.
  let gateTimedOut = $state(false);
  onMount(() => {
    const t = setTimeout(() => (gateTimedOut = true), 10_000);
    return () => clearTimeout(t);
  });
  let accountLoading = $derived(
    !gateTimedOut &&
      !data.skipAuth &&
      !isPublicRoute(path) &&
      ($session.isPending || (authed && !appInitApi.isInitializedAndReady && !appInitApi.error))
  );
  $effect(() => {
    if (mustChangePassword) goto(changePasswordUrl(path + page.url.search), { replaceState: true });
  });

  $effect(() => {
    if ($session.data) sessionRetries = 0;

    if ($session.isPending || $session.isRefetching || !!$session.data) {
      return;
    }

    // The session check itself failed (network blip / API 5xx): that is NOT "signed out". Stay put (no redirect) and
    // retry with backoff, bounded, so the app finishes initialising once the API is back instead of waiting for a
    // tab refocus. The server guards and the API still reject a genuinely invalid session.
    if ($session.error) {
      if (sessionRetries >= SESSION_RETRY_DELAYS_MS.length) return;
      const timer = setTimeout(() => {
        sessionRetries += 1;
        void $session.refetch({ query: { disableCookieCache: true } });
      }, SESSION_RETRY_DELAYS_MS[sessionRetries]);
      return () => clearTimeout(timer);
    }

    if (data.skipAuth) return;

    if (isPublicRoute(path) && (path !== '/' || data.isOrgSite)) {
      return;
    }

    if (!$session.data && !path.startsWith('/login')) {
      window.location.href = '/login';
    }
  });
</script>

<UpgradeModal />
<VerifyEmailModal />
<ImpersonationBanner />
<CommandPalette />
<KeyboardShortcutListener />

{#if data.org?.isRestricted || $currentOrg.isRestricted}
  <PageRestricted />
{:else if mustChangePassword || accountLoading}
  <div class="flex min-h-dvh items-center justify-center"><Spinner /></div>
{:else}
  <PageLoadProgress zIndex={10000} />

  {@render children?.()}
{/if}
