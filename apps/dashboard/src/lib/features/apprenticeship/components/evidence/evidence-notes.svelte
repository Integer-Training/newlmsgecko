<script lang="ts">
  import CharCount from '../shared/char-count.svelte';
  import { Button } from '@cio/ui/base/button';
  import { Switch } from '@cio/ui/base/switch';
  import { Textarea } from '@cio/ui/base/textarea';
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import { APPR_FEEDBACK_MAX } from '@cio/utils/constants/apprenticeship';
  import { evidenceApi, type EvidenceNote } from '../../api/evidence.svelte';
  import { fmtDate } from '../shared/format';

  // "History & comments" for one piece of evidence: comments by learner and staff (GENERAL) with the system status
  // changes (AUDIT) hidden behind a toggle. Collapsed by default for learners, open for staff. Comments are always GENERAL.

  interface Props {
    evidenceId: string;
    notes: EvidenceNote[];
    onAdded: (note: EvidenceNote) => void;
    /** Staff see the section open; learners get it collapsed. */
    defaultOpen?: boolean;
  }
  let { evidenceId, notes, onAdded, defaultOpen = false }: Props = $props();

  // svelte-ignore state_referenced_locally
  let open = $state(defaultOpen);
  let showChanges = $state(false);
  let body = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);

  const shown = $derived(showChanges ? notes : notes.filter((n) => n.kind === 'GENERAL'));
  const commentCount = $derived(notes.filter((n) => n.kind === 'GENERAL').length);

  async function add() {
    if (!body.trim() || saving) return;
    saving = true;
    error = null;
    const res = await evidenceApi.addNote(evidenceId, { body: body.trim(), kind: 'GENERAL' });
    saving = false;
    if (!res.ok) {
      error = res.error;
      return;
    }
    body = '';
    onAdded(res.data);
  }
</script>

<section class="space-y-3" aria-label="History and comments">
  <button
    type="button"
    class="flex min-h-11 w-full items-center justify-between gap-2 text-left"
    aria-expanded={open}
    aria-controls="notes-panel-{evidenceId}"
    onclick={() => (open = !open)}
  >
    <h3 class="text-sm font-semibold">
      History &amp; comments
      {#if commentCount > 0}<span class="font-normal text-(--muted-foreground)">({commentCount})</span>{/if}
    </h3>
    <ChevronDownIcon size={16} class="shrink-0 transition-transform {open ? 'rotate-180' : ''}" aria-hidden="true" />
  </button>

  {#if open}
    <div id="notes-panel-{evidenceId}" class="space-y-3">
      <label class="flex min-h-11 items-center gap-2 text-sm">
        <Switch bind:checked={showChanges} aria-label="Show status changes" />
        Show status changes
      </label>

      {#if shown.length === 0}
        <p class="text-sm text-(--muted-foreground)">No comments yet.</p>
      {:else}
        <ol class="space-y-2">
          {#each shown as n (n.id)}
            <li class="rounded-md border p-2.5 text-sm {n.kind === 'AUDIT' ? 'bg-(--muted)/40' : ''}">
              <div class="mb-1 flex flex-wrap items-center gap-2 text-xs text-(--muted-foreground)">
                <span class="font-medium">{n.authorName ?? 'System'}</span>
                <span>{fmtDate(n.createdAt)}</span>
                {#if n.kind === 'AUDIT'}<span class="rounded bg-(--muted) px-1.5 py-0.5">Status change</span>{/if}
              </div>
              <p class="break-words whitespace-pre-wrap">{n.body}</p>
            </li>
          {/each}
        </ol>
      {/if}

      <div class="space-y-1.5">
        <label for="note-body-{evidenceId}" class="sr-only">Add a comment</label>
        <Textarea
          id="note-body-{evidenceId}"
          class="min-h-[64px]!"
          placeholder="Add a comment…"
          maxlength={APPR_FEEDBACK_MAX}
          bind:value={body}
        />
        <CharCount value={body} max={APPR_FEEDBACK_MAX} />
        <div class="flex justify-end">
          <Button
            type="button"
            size="sm"
            class="min-h-11"
            loading={saving}
            disabled={!body.trim() || saving}
            onclick={add}>Add comment</Button
          >
        </div>
        {#if error}<p role="alert" class="text-sm text-rose-600">{error}</p>{/if}
      </div>
    </div>
  {/if}
</section>
