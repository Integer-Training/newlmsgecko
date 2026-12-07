<script lang="ts">
  import * as Select from '@cio/ui/base/select';
  import { Button } from '@cio/ui/base/button';
  import type { CourseTutorRef } from '$features/learner-management/api/learner-management.svelte';

  // One "course + its tutor" row. The tutor choices are only that course's team (active ones selectable,
  // deactivated shown flagged), plus an "Add a tutor to this course…" action.

  interface Props {
    id: string;
    title: string;
    tutorId: string;
    teamTutors: CourseTutorRef[];
    /** The tutor already on this learner/course, kept even if no longer in the active team (unchanged rows stay saveable). */
    original?: CourseTutorRef | null;
    /** Tutor to offer adding to this course's team when they aren't on it (the learner's current tutor). */
    suggested?: { tutorId: string; name: string | null } | null;
    /** Extra note under the title, e.g. "previously enrolled — work will be restored". */
    note?: string;
    disabled?: boolean;
    onAddTutor: () => void;
    onAddSuggested?: () => void;
    onRemove?: () => void;
  }

  let {
    id,
    title,
    tutorId = $bindable(),
    teamTutors,
    original = null,
    suggested = null,
    note = '',
    disabled = false,
    onAddTutor,
    onAddSuggested,
    onRemove
  }: Props = $props();

  const ADD = '__add_tutor__';

  const inTeam = $derived(teamTutors.find((t) => t.tutorId === tutorId) ?? null);
  const kept = $derived(!inTeam && original && original.tutorId === tutorId ? original : null);
  const current = $derived(inTeam ?? kept);
  const tutorLabel = $derived(
    current
      ? `${current.name || 'Unnamed tutor'}${current.status === 'DEACTIVATED' ? ' (deactivated)' : ''}`
      : 'Select a tutor'
  );
  const currentDeactivated = $derived(current?.status === 'DEACTIVATED');
  const notInTeam = $derived(!!kept && !currentDeactivated);

  function onChange(v: string) {
    if (v === ADD) {
      onAddTutor();
      return;
    }
    tutorId = v;
  }
</script>

<div class="space-y-2 rounded-md border p-3">
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <p class="text-sm font-medium [overflow-wrap:anywhere]">{title}</p>
      {#if note}<p class="ui:text-muted-foreground text-xs">{note}</p>{/if}
    </div>
    {#if onRemove}
      <Button variant="ghost" size="sm" {disabled} onclick={onRemove} aria-label={`Remove ${title}`}>Remove</Button>
    {/if}
  </div>

  <div class="space-y-1">
    <label for={id} class="ui:text-muted-foreground text-xs font-medium">Tutor for this course</label>
    <Select.Root type="single" value={tutorId} onValueChange={onChange} {disabled}>
      <Select.Trigger {id} class="ui:w-full">{tutorLabel}</Select.Trigger>
      <Select.Content>
        {#each teamTutors as t (t.tutorId)}
          <Select.Item value={t.tutorId} disabled={t.status === 'DEACTIVATED'}>
            {t.name || 'Unnamed tutor'}{t.status === 'DEACTIVATED' ? ' (deactivated)' : ''}
          </Select.Item>
        {/each}
        {#if kept}
          <Select.Item value={kept.tutorId}>{kept.name || 'Unnamed tutor'} (current)</Select.Item>
        {/if}
        <Select.Item value={ADD}>Add a tutor to this course…</Select.Item>
      </Select.Content>
    </Select.Root>
    {#if currentDeactivated}
      <p class="text-xs text-amber-600 dark:text-amber-400">
        Deactivated. You can keep them as they are, or choose another tutor.
      </p>
    {/if}
    {#if notInTeam}
      <p class="ui:text-muted-foreground text-xs">Not in this course's team</p>
    {/if}
    {#if !tutorId && suggested}
      <p class="text-xs text-amber-600 dark:text-amber-400">
        {suggested.name || 'The current tutor'} isn't in this course's team.
        <button type="button" class="underline" {disabled} onclick={onAddSuggested}>Add them to this course</button>
      </p>
    {/if}
  </div>
</div>
