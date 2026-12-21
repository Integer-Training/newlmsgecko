<script lang="ts">
  import { onMount } from 'svelte';
  import { page as appPage } from '$app/state';
  import { currentOrg } from '$lib/utils/store/org';
  import { apprenticeshipsBase } from '../../utils/paths';
  import * as Dialog from '@cio/ui/base/dialog';
  import { Badge } from '@cio/ui/base/badge';
  import { Button } from '@cio/ui/base/button';
  import { Checkbox } from '@cio/ui/base/checkbox';
  import { snackbar } from '$features/ui/snackbar/store';
  import { apprTutorsAdminApi, type ApprTutorRow, type ProgrammeTutorRef } from '../../api/tutors-admin.svelte';

  // Programme setup › Tutors: the programme tutors (see and mark every apprentice on it; the default marker). Admin.
  interface Props {
    programmeId: string;
  }
  let { programmeId }: Props = $props();

  let tutors = $state<ProgrammeTutorRef[] | null>(null);
  let error = $state('');
  let open = $state(false);
  let options = $state<ApprTutorRow[] | null>(null);
  let selected = $state<string[]>([]);
  let busy = $state(false);
  const tutorsHref = $derived(`${apprenticeshipsBase(appPage.url.pathname, $currentOrg.siteName)}/tutors`);

  async function load() {
    const res = await apprTutorsAdminApi.programmeTutors(programmeId);
    if (res.ok) {
      tutors = res.data.tutors;
      error = '';
    } else error = res.error;
  }
  async function loadOptions() {
    const res = await apprTutorsAdminApi.list();
    if (res.ok) options = res.data;
    else snackbar.error(res.error);
  }
  onMount(() => {
    void load();
    // A tutor added on the Tutors page (another tab) shows up when this window is back in front.
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      if (options) void loadOptions();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  });

  async function openPicker() {
    open = true;
    selected = (tutors ?? []).map((t) => t.id);
    if (!options) await loadOptions();
  }

  function toggle(id: string, checked: boolean) {
    selected = checked ? [...new Set([...selected, id])] : selected.filter((x) => x !== id);
  }

  async function save() {
    busy = true;
    const res = await apprTutorsAdminApi.setProgrammeTutors(programmeId, selected);
    busy = false;
    if (res.ok) {
      tutors = res.data.tutors;
      open = false;
      snackbar.success('Programme tutors updated');
    } else snackbar.error(res.error);
  }
</script>

<section class="rounded-lg border p-4" aria-labelledby="ptc-title">
  <div class="flex items-center justify-between gap-3">
    <h2 id="ptc-title" class="text-base font-semibold">Programme tutors</h2>
    <Button variant="outline" size="sm" onclick={openPicker} disabled={tutors === null}>Manage tutors</Button>
  </div>
  {#if error}
    <p class="mt-2 text-sm text-red-600" role="alert">
      {error}
      <Button variant="link" size="sm" onclick={load}>Retry</Button>
    </p>
  {/if}
  {#if tutors === null}
    {#if !error}<p class="mt-2 text-sm text-(--muted-foreground)">Loading…</p>{/if}
  {:else if tutors.length === 0}
    <p
      class="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
      role="status"
    >
      No programme tutor — apprentices' work has no default marker.
      <a class="underline" href={tutorsHref}>Add one on the Tutors page</a> or use Manage tutors.
    </p>
  {:else}
    <div class="mt-2 flex flex-wrap gap-1.5">
      {#each tutors as t (t.id)}<Badge variant="secondary">{t.name}</Badge>{/each}
    </div>
  {/if}
</section>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Programme tutors</Dialog.Title>
      <Dialog.Description>
        Tutors who can see and mark every apprentice on this programme. Alerts go to each apprentice's named tutor.
      </Dialog.Description>
    </Dialog.Header>
    {#if !options}
      <p class="py-6 text-center text-sm text-(--muted-foreground)">Loading…</p>
    {:else if options.length === 0}
      <p class="text-sm text-(--muted-foreground)">
        There are no tutors yet. <a class="underline" href={tutorsHref}>Add one on the Tutors page</a>.
      </p>
    {:else}
      <div class="max-h-60 divide-y overflow-y-auto rounded-md border" role="group" aria-label="Tutors">
        {#each options as t (t.id)}
          <label class="hover:bg-muted/50 flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
            <Checkbox
              disabled={busy}
              checked={selected.includes(t.id)}
              onCheckedChange={(v) => toggle(t.id, v === true)}
            />
            <span class="min-w-0 break-words">{t.name || t.email}</span>
          </label>
        {/each}
      </div>
    {/if}
    <Dialog.Footer class="mt-2">
      <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
      <Button onclick={save} loading={busy} disabled={!options}>Save tutors</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
