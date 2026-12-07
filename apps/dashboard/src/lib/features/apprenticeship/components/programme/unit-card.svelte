<script lang="ts">
  import * as Table from '@cio/ui/base/table';
  import { Badge } from '@cio/ui/base/badge';
  import { Button } from '@cio/ui/base/button';
  import { Input } from '@cio/ui/base/input';
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import Trash2Icon from '@lucide/svelte/icons/trash-2';
  import FilePlusIcon from '@lucide/svelte/icons/file-plus';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import CheckIcon from '@lucide/svelte/icons/check';
  import XIcon from '@lucide/svelte/icons/x';
  import { resourcesAdminApi } from '$features/apprenticeship/api/resources-admin.svelte';
  import { snackbar } from '$features/ui/snackbar/store';
  import { programmesApi, type Criterion, type Unit } from '$features/apprenticeship/api/programmes.svelte';
  import { APPR_STANDARD_GROUPS } from '@cio/utils/constants/apprenticeship';
  import ConfirmDeleteDialog from './confirm-delete-dialog.svelte';
  import ResourcesSection from '../resources/staff/resources-section.svelte';

  // One unit: collapsible row (code, title, criteria count) with unit edit/delete/move, and inside it a compact
  // criteria table with inline add / edit / delete / move up-down.
  interface Props {
    programmeId: string;
    qualificationId: string;
    unit: Unit;
    index: number;
    total: number;
    onmove: (dir: -1 | 1) => void | Promise<void>;
  }

  let { programmeId, qualificationId, unit, index, total, onmove }: Props = $props();

  // Standards group criteria as Knowledge / Skills / Behaviours; diplomas keep a free-form group.
  const isStandard = $derived(programmesApi.tree?.id === programmeId && programmesApi.tree.type === 'STANDARD');
  const groupHint = $derived(isStandard ? `Group (${APPR_STANDARD_GROUPS.join(' / ')})` : 'Group');

  let expanded = $state(false);
  const resourceCount = $derived(resourcesAdminApi.activeCount(unit.id));

  // A resource was just added to this unit: open the card so its resource list (and the new row) is visible.
  $effect(() => {
    if (resourcesAdminApi.justAdded?.unitId === unit.id) expanded = true;
  });
  let editingUnit = $state(false);
  let unitCode = $state('');
  let unitTitle = $state('');
  let unitGlh = $state('');
  let busy = $state(false);

  // Criterion editing: a draft keyed by criterion id, or the "new" draft row.
  interface Draft {
    code: string;
    text: string;
    groupLabel: string;
    requiredCount: number;
  }
  const blank = (): Draft => ({ code: '', text: '', groupLabel: '', requiredCount: 1 });
  let editingId = $state<string | null>(null);
  let adding = $state(false);
  let draft = $state<Draft>(blank());

  type Target = { kind: 'unit' } | { kind: 'criterion'; criterion: Criterion };
  let deleteTarget = $state<Target | null>(null);
  let deleteOpen = $state(false);

  const draftValid = $derived(
    !!draft.code.trim() &&
      !!draft.text.trim() &&
      Number.isInteger(draft.requiredCount) &&
      draft.requiredCount >= 1 &&
      draft.requiredCount <= 50
  );

  // GLH (guided learning hours): blank = not set, otherwise a whole number 0–2000.
  const glhValid = $derived(
    unitGlh.trim() === '' || (Number.isInteger(Number(unitGlh)) && Number(unitGlh) >= 0 && Number(unitGlh) <= 2000)
  );

  function startEditUnit() {
    unitCode = unit.code ?? '';
    unitTitle = unit.title;
    unitGlh = unit.glh === null || unit.glh === undefined ? '' : String(unit.glh);
    editingUnit = true;
  }

  async function saveUnit(e: Event) {
    e.preventDefault();
    if (!unitTitle.trim() || !glhValid || busy) return;
    busy = true;
    const ok = await programmesApi.updateUnit(programmeId, qualificationId, unit.id, {
      code: unitCode.trim() || null,
      title: unitTitle.trim(),
      glh: unitGlh.trim() === '' ? null : Number(unitGlh)
    });
    busy = false;
    if (ok) editingUnit = false;
  }

  function startAdd() {
    expanded = true;
    editingId = null;
    draft = blank();
    adding = true;
  }

  function startEdit(c: Criterion) {
    adding = false;
    editingId = c.id;
    draft = { code: c.code, text: c.text, groupLabel: c.groupLabel ?? '', requiredCount: c.requiredCount };
  }

  function cancelDraft() {
    adding = false;
    editingId = null;
  }

  async function saveDraft(e: Event) {
    e.preventDefault();
    if (!draftValid || busy) return;
    busy = true;
    const payload = {
      code: draft.code.trim(),
      text: draft.text.trim(),
      groupLabel: draft.groupLabel.trim() || null,
      requiredCount: draft.requiredCount
    };
    const ok = editingId
      ? await programmesApi.updateCriterion(programmeId, qualificationId, unit.id, editingId, payload)
      : await programmesApi.createCriterion(programmeId, qualificationId, unit.id, payload);
    busy = false;
    if (!ok) return;
    if (editingId) {
      editingId = null;
    } else {
      // Stay in add mode so several criteria can be keyed in a row.
      draft = blank();
    }
  }

  async function moveCriterion(i: number, dir: -1 | 1) {
    const ids = unit.criteria.map((c) => c.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    busy = true;
    await programmesApi.reorder(programmeId, 'criterion', unit.id, ids);
    busy = false;
  }

  function askDelete(target: Target) {
    deleteTarget = target;
    deleteOpen = true;
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    busy = true;
    const removed =
      deleteTarget.kind === 'unit'
        ? await programmesApi.deleteUnit(programmeId, qualificationId, unit.id)
        : await programmesApi.deleteCriterion(programmeId, qualificationId, unit.id, deleteTarget.criterion.id);
    busy = false;
    if (removed === undefined) return;
    deleteOpen = false;
    if (removed > 0) {
      snackbar.info(
        `Deleted. ${removed} piece${removed === 1 ? '' : 's'} of evidence ${removed === 1 ? 'was' : 'were'} unlinked from it.`
      );
    } else {
      snackbar.success('Deleted');
    }
  }

  const deleteText = $derived(
    deleteTarget?.kind === 'criterion'
      ? `Delete criterion ${deleteTarget.criterion.code}? Any evidence mapped to it is unlinked and learner progress is recalculated.`
      : `Delete unit ${unit.code ? unit.code + ' ' : ''}${unit.title} and its ${unit.criteria.length} criteri${unit.criteria.length === 1 ? 'on' : 'a'}? Any evidence mapped to them is unlinked and learner progress is recalculated.`
  );
</script>

{#snippet draftRow()}
  <Table.Row class="bg-(--muted)/30">
    <Table.Cell>
      <Input aria-label="Criterion code" bind:value={draft.code} maxlength={100} placeholder="1.1" class="h-8 w-full" />
    </Table.Cell>
    <Table.Cell>
      <Input
        aria-label="Criterion text"
        bind:value={draft.text}
        maxlength={5000}
        placeholder="What the learner must show"
        class="h-8 w-full"
      />
    </Table.Cell>
    <Table.Cell>
      <Input
        aria-label={groupHint}
        bind:value={draft.groupLabel}
        maxlength={200}
        placeholder={groupHint}
        list={isStandard ? `groups-${unit.id}` : undefined}
        class="h-8 w-full"
      />
      {#if isStandard}
        <datalist id="groups-{unit.id}">
          {#each APPR_STANDARD_GROUPS as g (g)}<option value={g}></option>{/each}
        </datalist>
      {/if}
    </Table.Cell>
    <Table.Cell>
      <Input
        aria-label="Evidence required"
        type="number"
        min={1}
        max={50}
        bind:value={draft.requiredCount}
        class="h-8 w-16"
      />
    </Table.Cell>
    <Table.Cell class="text-right">
      <div class="flex justify-end gap-1">
        <Button type="submit" size="icon-sm" aria-label="Save criterion" disabled={!draftValid || busy}>
          <CheckIcon class="size-4" />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Cancel" onclick={cancelDraft}>
          <XIcon class="size-4" />
        </Button>
      </div>
    </Table.Cell>
  </Table.Row>
{/snippet}

<div class="rounded-md border bg-(--background)">
  <div class="flex flex-wrap items-center gap-2 p-2">
    <button
      type="button"
      class="flex size-7 items-center justify-center rounded hover:bg-(--muted)"
      aria-expanded={expanded}
      aria-label="{expanded ? 'Collapse' : 'Expand'} unit {unit.code ?? unit.title}"
      onclick={() => (expanded = !expanded)}
    >
      {#if expanded}<ChevronDownIcon size={16} />{:else}<ChevronRightIcon size={16} />{/if}
    </button>

    {#if editingUnit}
      <form onsubmit={saveUnit} class="flex flex-1 flex-wrap items-center gap-2">
        <Input aria-label="Unit code" bind:value={unitCode} maxlength={100} placeholder="Code" class="h-8 w-24" />
        <Input
          aria-label="Unit title"
          bind:value={unitTitle}
          maxlength={300}
          placeholder="Unit title"
          class="h-8 min-w-48 flex-1"
          required
        />
        <Input
          aria-label="GLH (hours)"
          type="number"
          min={0}
          max={2000}
          step={1}
          bind:value={unitGlh}
          placeholder="GLH (hours)"
          class="h-8 w-32"
          aria-invalid={!glhValid}
        />
        <Button type="submit" size="icon-sm" aria-label="Save unit" disabled={!unitTitle.trim() || !glhValid || busy}>
          <CheckIcon class="size-4" />
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Cancel" onclick={() => (editingUnit = false)}>
          <XIcon class="size-4" />
        </Button>
      </form>
    {:else}
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 text-left"
        onclick={() => (expanded = !expanded)}
        tabindex="-1"
      >
        {#if unit.code}<Badge variant="outline" class="shrink-0">{unit.code}</Badge>{/if}
        <span class="line-clamp-2 font-medium break-words">{unit.title}</span>
        <span class="shrink-0 text-xs text-(--muted-foreground)">
          {unit.criteria.length} criteri{unit.criteria.length === 1 ? 'on' : 'a'}
        </span>
        {#if unit.glh !== null && unit.glh !== undefined}
          <span class="shrink-0 text-xs text-(--muted-foreground)">GLH {unit.glh} h</span>
        {/if}
      </button>
      {#if resourceCount > 0}
        <button
          type="button"
          class="shrink-0 rounded-full border px-2 py-0.5 text-xs text-(--muted-foreground) hover:bg-(--muted)"
          title="Show resources"
          onclick={() => (expanded = true)}
        >
          {resourceCount} resource{resourceCount === 1 ? '' : 's'}
        </button>
      {/if}
      <div class="flex items-center gap-1">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Move unit up"
          disabled={index === 0}
          onclick={() => onmove(-1)}
        >
          <ArrowUpIcon class="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Move unit down"
          disabled={index === total - 1}
          onclick={() => onmove(1)}
        >
          <ArrowDownIcon class="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Add resource to {unit.title}"
          title="Add resource"
          onclick={() => (resourcesAdminApi.dialog = { mode: 'add', unitId: unit.id })}
        >
          <FilePlusIcon class="size-4" />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Add criterion" title="Add criterion" onclick={startAdd}>
          <PlusIcon class="size-4" />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Edit unit" title="Edit unit" onclick={startEditUnit}>
          <PencilIcon class="size-4" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Delete unit"
          title="Delete unit"
          onclick={() => askDelete({ kind: 'unit' })}
        >
          <Trash2Icon class="size-4" />
        </Button>
      </div>
    {/if}
  </div>

  {#if expanded}
    <form onsubmit={saveDraft} class="border-t">
      <!-- Fixed layout: the criterion column takes the leftover width and wraps, so the actions always fit. -->
      <div>
        <Table.Root class="table-fixed">
          <Table.Header>
            <Table.Row>
              <Table.Head class="w-16">Code</Table.Head>
              <Table.Head>Criterion</Table.Head>
              <Table.Head class="w-28">{isStandard ? 'Group (K / S / B)' : 'Group'}</Table.Head>
              <Table.Head class="w-20">Required</Table.Head>
              <Table.Head class="w-36 text-right"><span class="sr-only">Actions</span></Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each unit.criteria as c, i (c.id)}
              {#if editingId === c.id}
                {@render draftRow()}
              {:else}
                <Table.Row>
                  <Table.Cell class="font-mono text-xs break-all whitespace-normal!">{c.code}</Table.Cell>
                  <Table.Cell class="text-sm break-words whitespace-normal!">{c.text}</Table.Cell>
                  <Table.Cell class="text-sm break-words whitespace-normal! text-(--muted-foreground)">
                    {c.groupLabel ?? '—'}
                  </Table.Cell>
                  <Table.Cell class="tabular-nums">{c.requiredCount}</Table.Cell>
                  <Table.Cell class="text-right">
                    <div class="flex justify-end gap-1">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Move {c.code} up"
                        disabled={i === 0 || busy}
                        onclick={() => moveCriterion(i, -1)}
                      >
                        <ArrowUpIcon class="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Move {c.code} down"
                        disabled={i === unit.criteria.length - 1 || busy}
                        onclick={() => moveCriterion(i, 1)}
                      >
                        <ArrowDownIcon class="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Edit {c.code}"
                        onclick={() => startEdit(c)}
                      >
                        <PencilIcon class="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Delete {c.code}"
                        onclick={() => askDelete({ kind: 'criterion', criterion: c })}
                      >
                        <Trash2Icon class="size-4" />
                      </Button>
                    </div>
                  </Table.Cell>
                </Table.Row>
              {/if}
            {:else}
              {#if !adding}
                <Table.Row>
                  <Table.Cell colspan={5} class="text-(--muted-foreground) py-4 text-center text-sm">
                    No criteria yet. Add one below, or import them from a spreadsheet.
                  </Table.Cell>
                </Table.Row>
              {/if}
            {/each}
            {#if adding}
              {@render draftRow()}
            {/if}
          </Table.Body>
        </Table.Root>
      </div>
      {#if !adding}
        <div class="border-t p-2">
          <Button type="button" size="sm" variant="ghost" onclick={startAdd}>
            <PlusIcon class="size-4" /> Add criterion
          </Button>
        </div>
      {/if}
    </form>
    <ResourcesSection unitId={unit.id} variant="unit" />
  {/if}
</div>

<ConfirmDeleteDialog
  bind:open={deleteOpen}
  title={deleteTarget?.kind === 'criterion' ? 'Delete criterion' : 'Delete unit'}
  description={deleteText}
  {busy}
  onconfirm={confirmDelete}
/>
