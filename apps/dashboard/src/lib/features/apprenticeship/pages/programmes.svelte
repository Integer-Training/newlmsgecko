<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import * as Page from '@cio/ui/base/page';
  import { Badge } from '@cio/ui/base/badge';
  import { Button } from '@cio/ui/base/button';
  import { Spinner } from '@cio/ui/base/spinner';
  import * as Table from '@cio/ui/base/table';
  import * as DropdownMenu from '@cio/ui/base/dropdown-menu';
  import * as Select from '@cio/ui/base/select';
  import * as Dialog from '@cio/ui/base/dialog';
  import { snackbar } from '$features/ui/snackbar/store';
  import { Search } from '@cio/ui/custom/search';
  import { Empty } from '@cio/ui/custom/empty';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import GraduationCapIcon from '@lucide/svelte/icons/graduation-cap';
  import ArchiveIcon from '@lucide/svelte/icons/archive';
  import ArchiveRestoreIcon from '@lucide/svelte/icons/archive-restore';
  import { currentOrg } from '$lib/utils/store/org';
  import {
    programmesApi,
    type ProgrammeRow,
    type ProgrammeStatus
  } from '$features/apprenticeship/api/programmes.svelte';
  import RowMenu from '$features/apprenticeship/components/shared/row-menu.svelte';
  import ProgrammeTypeChip from '$features/apprenticeship/components/shared/programme-type-chip.svelte';
  import type { ApprProgrammeType } from '@cio/utils/constants/apprenticeship';
  import NewProgrammeDialog from '$features/apprenticeship/components/programme/new-programme-dialog.svelte';

  // Admin programme catalogue (one programme per course). Loads every programme once; status / level / awarding body
  // filters and search are client-side.
  const ANY = '__any__';
  let search = $state('');
  let typeFilter = $state<ApprProgrammeType | 'ALL'>('ALL');
  const TYPE_SEGMENTS: { value: ApprProgrammeType | 'ALL'; label: string }[] = [
    { value: 'ALL', label: 'All' },
    { value: 'DIPLOMA', label: 'Diplomas' },
    { value: 'STANDARD', label: 'Standards' }
  ];
  let statusFilter = $state<ProgrammeStatus>('ACTIVE');
  let levelFilter = $state(ANY);
  let bodyFilter = $state(ANY);
  let showCreate = $state(false);
  let busyId = $state<string | null>(null);

  const STATUS_LABELS: Record<ProgrammeStatus, string> = { ACTIVE: 'Active', ARCHIVED: 'Archived' };

  onMount(() => {
    // Opened from the New course dialog (?new=1).
    if (page.url.searchParams.get('new') === '1') showCreate = true;
    programmesApi.load('ALL');
  });

  const rows = $derived(programmesApi.programmes);

  // Filter choices come from the programmes themselves (case-insensitive, trimmed), so there is nothing to maintain.
  const norm = (v: string | null) => (v ?? '').trim().toLowerCase();
  function distinct(values: (string | null)[]) {
    const seen = new Map<string, string>();
    for (const v of values) if (v?.trim() && !seen.has(norm(v))) seen.set(norm(v), v.trim());
    return [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  }
  const levelOptions = $derived(distinct((rows ?? []).map((p) => p.level)));
  const bodyOptions = $derived(distinct((rows ?? []).map((p) => p.awardingBody)));
  const levelLabel = $derived(levelOptions.find((o) => o.value === levelFilter)?.label ?? 'All levels');
  const bodyLabel = $derived(bodyOptions.find((o) => o.value === bodyFilter)?.label ?? 'All awarding bodies');

  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return (rows ?? []).filter((p) => {
      if (p.status !== statusFilter) return false;
      if (typeFilter !== 'ALL' && p.type !== typeFilter) return false;
      if (levelFilter !== ANY && norm(p.level) !== levelFilter) return false;
      if (bodyFilter !== ANY && norm(p.awardingBody) !== bodyFilter) return false;
      if (!q) return true;
      return [p.title, p.reference ?? '', p.level ?? '', p.awardingBody ?? '', p.pairedProgramme?.title ?? ''].some(
        (v) => v.toLowerCase().includes(q)
      );
    });
  });

  const base = $derived(`/org/${$currentOrg.siteName}/apprenticeships/programmes`);

  // Archive / Restore changes what learners, tutors and pickers see, so it is confirmed first.
  let confirmFor = $state<ProgrammeRow | null>(null);
  let confirmOpen = $state(false);
  let confirmError = $state('');

  function askToggle(p: ProgrammeRow) {
    confirmFor = p;
    confirmError = '';
    confirmOpen = true;
  }

  async function toggleArchive() {
    const p = confirmFor;
    if (!p || busyId) return;
    busyId = p.id;
    confirmError = '';
    try {
      const ok = await programmesApi.updateProgramme(p.id, { status: p.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' });
      if (ok) {
        confirmOpen = false;
        snackbar.success(p.status === 'ACTIVE' ? 'Programme archived' : 'Programme restored');
      } else {
        confirmError = 'Could not update the programme. Please try again.';
      }
    } catch (e) {
      confirmError = e instanceof Error ? e.message : 'Could not update the programme.';
    } finally {
      busyId = null;
    }
  }
</script>

<svelte:head><title>Programmes — Gecko Apprenticeships</title></svelte:head>

<Page.Root class="w-full">
  <Page.Header>
    <Page.HeaderContent>
      <Page.Title>Programmes</Page.Title>
      <Page.Subtitle>Apprenticeship qualifications · {$currentOrg.name}</Page.Subtitle>
    </Page.HeaderContent>
    <Page.Action>
      <Button onclick={() => (showCreate = true)}>
        <PlusIcon class="size-4" /> New programme
      </Button>
    </Page.Action>
  </Page.Header>

  <Page.Body>
    {#snippet child()}
      <div class="mb-4 flex flex-wrap items-end gap-3">
        <div class="flex flex-col gap-1">
          <span class="text-xs text-(--muted-foreground)" id="type-seg-label">Type</span>
          <div class="inline-flex rounded-md border p-0.5" role="group" aria-labelledby="type-seg-label">
            {#each TYPE_SEGMENTS as seg (seg.value)}
              <button
                type="button"
                aria-pressed={typeFilter === seg.value}
                class="rounded px-3 py-1.5 text-sm font-medium {typeFilter === seg.value
                  ? 'bg-(--primary) text-(--primary-foreground)'
                  : 'text-(--muted-foreground) hover:bg-(--muted)'}"
                onclick={() => (typeFilter = seg.value)}
              >
                {seg.label}
              </button>
            {/each}
          </div>
        </div>
        <div class="flex flex-col gap-1">
          <span class="text-xs text-(--muted-foreground)">Status</span>
          <Select.Root type="single" bind:value={statusFilter}>
            <Select.Trigger class="min-w-[130px]" aria-label="Filter by status">
              <p>{STATUS_LABELS[statusFilter]}</p>
            </Select.Trigger>
            <Select.Content>
              {#each Object.keys(STATUS_LABELS) as key (key)}
                <Select.Item value={key}>{STATUS_LABELS[key as ProgrammeStatus]}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="flex flex-col gap-1">
          <span class="text-xs text-(--muted-foreground)">Level</span>
          <Select.Root type="single" bind:value={levelFilter}>
            <Select.Trigger class="min-w-[130px]" aria-label="Filter by level">
              <p>{levelLabel}</p>
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ANY}>All levels</Select.Item>
              {#each levelOptions as o (o.value)}
                <Select.Item value={o.value}>{o.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="flex flex-col gap-1">
          <span class="text-xs text-(--muted-foreground)">Awarding body</span>
          <Select.Root type="single" bind:value={bodyFilter}>
            <Select.Trigger class="min-w-[170px]" aria-label="Filter by awarding body">
              <p>{bodyLabel}</p>
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ANY}>All awarding bodies</Select.Item>
              {#each bodyOptions as o (o.value)}
                <Select.Item value={o.value}>{o.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="flex flex-col gap-1">
          <span class="text-xs text-(--muted-foreground)">Search</span>
          <Search placeholder="Search programmes" bind:value={search} />
        </div>
      </div>

      {#if programmesApi.loadError && !rows}
        <div class="flex flex-col items-center gap-3 py-16" role="alert">
          <p class="text-sm text-red-600">{programmesApi.loadError}</p>
          <Button variant="outline" onclick={() => programmesApi.load('ALL')}>Try again</Button>
        </div>
      {:else if !rows}
        <div class="flex justify-center py-16"><Spinner /></div>
      {:else if filtered.length === 0}
        <Empty
          title={rows.length === 0 ? 'No programmes yet' : 'No programmes to show'}
          description={rows.length === 0
            ? 'Create a programme, then add its units and criteria or import them from a spreadsheet.'
            : 'No programmes match the current filters.'}
          icon={GraduationCapIcon}
          variant="page"
        >
          {#if rows.length === 0}
            <Button onclick={() => (showCreate = true)}><PlusIcon class="size-4" /> New programme</Button>
          {/if}
        </Empty>
      {:else}
        <div class="overflow-x-auto rounded-md border">
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.Head>Programme</Table.Head>
                <Table.Head>Type</Table.Head>
                <Table.Head>Paired with</Table.Head>
                <Table.Head class="hidden 2xl:table-cell">Reference</Table.Head>
                <Table.Head class="hidden 2xl:table-cell">Awarding body</Table.Head>
                <Table.Head class="hidden xl:table-cell">Level</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="hidden text-right lg:table-cell">Units</Table.Head>
                <Table.Head class="hidden text-right 2xl:table-cell">Criteria</Table.Head>
                <Table.Head class="text-right">Learners</Table.Head>
                <Table.Head class="hidden text-right xl:table-cell">Tutors</Table.Head>
                <Table.Head class="ui:sticky ui:right-0 ui:z-20 ui:bg-card text-right"
                  ><span class="sr-only">Actions</span></Table.Head
                >
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filtered as p (p.id)}
                <Table.Row>
                  <Table.Cell class="min-w-56 font-medium break-words whitespace-normal!">
                    <a href="{base}/{p.id}" class="hover:underline">{p.title}</a>
                  </Table.Cell>
                  <Table.Cell><ProgrammeTypeChip type={p.type} /></Table.Cell>
                  <Table.Cell class="break-words whitespace-normal!">
                    {#if p.type === 'DIPLOMA'}
                      {#if p.pairedProgramme}
                        <a href="{base}/{p.pairedProgramme.id}" class="hover:underline">{p.pairedProgramme.title}</a>
                      {:else}
                        <span class="text-amber-700 dark:text-amber-300">Not paired</span>
                      {/if}
                    {:else if (p.pairedDiplomas ?? []).length > 0}
                      <span title={(p.pairedDiplomas ?? []).map((d) => d.title).join(', ')}
                        >{p.pairedDiplomas?.length} apprenticeship {p.pairedDiplomas?.length === 1
                          ? 'diploma'
                          : 'diplomas'}</span
                      >
                    {:else}
                      —
                    {/if}
                  </Table.Cell>
                  <Table.Cell class="hidden max-w-[10rem] truncate 2xl:table-cell" title={p.reference ?? undefined}
                    >{p.reference ?? '—'}</Table.Cell
                  >
                  <Table.Cell class="hidden break-words whitespace-normal! 2xl:table-cell"
                    >{p.awardingBody ?? '—'}</Table.Cell
                  >
                  <Table.Cell class="hidden xl:table-cell">{p.level ?? '—'}</Table.Cell>
                  <Table.Cell>
                    <Badge variant={p.status === 'ACTIVE' ? 'success' : 'secondary'}>{STATUS_LABELS[p.status]}</Badge>
                  </Table.Cell>
                  <Table.Cell class="hidden text-right tabular-nums lg:table-cell">{p.unitCount}</Table.Cell>
                  <Table.Cell class="hidden text-right tabular-nums 2xl:table-cell">{p.criterionCount}</Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{p.learnerCount}</Table.Cell>
                  <Table.Cell
                    class="hidden text-right tabular-nums xl:table-cell"
                    title={(p.tutorNames ?? []).join(', ')}>{p.tutorNames?.length ?? 0}</Table.Cell
                  >
                  <Table.Cell
                    class="ui:sticky ui:right-0 ui:z-10 ui:bg-card ui:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)] text-right"
                  >
                    <div class="flex items-center justify-end gap-1 whitespace-nowrap">
                      <Button size="sm" variant="outline" href="{base}/{p.id}">Open</Button>
                      <RowMenu label="More actions for {p.title}">
                        <DropdownMenu.Item disabled={busyId === p.id} onSelect={() => askToggle(p)}>
                          {#if p.status === 'ACTIVE'}
                            <ArchiveIcon class="size-4" /> Archive
                          {:else}
                            <ArchiveRestoreIcon class="size-4" /> Restore
                          {/if}
                        </DropdownMenu.Item>
                      </RowMenu>
                    </div>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/if}
    {/snippet}
  </Page.Body>
</Page.Root>

<NewProgrammeDialog bind:open={showCreate} />

<Dialog.Root bind:open={confirmOpen}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{confirmFor?.status === 'ACTIVE' ? 'Archive' : 'Restore'} programme?</Dialog.Title>
      <Dialog.Description>
        {#if confirmFor?.status === 'ACTIVE'}
          <strong>{confirmFor.title}</strong> will no longer be offered for new apprentices and tutor assignment. It has
          {confirmFor.learnerCount} apprentice{confirmFor.learnerCount === 1 ? '' : 's'} enrolled; existing records are kept.
          You can restore it later.
        {:else if confirmFor}
          <strong>{confirmFor.title}</strong> will become active again and can be used for new apprentices and tutor assignment.
        {/if}
      </Dialog.Description>
    </Dialog.Header>
    {#if confirmError}<p class="text-sm text-red-600" role="alert">{confirmError}</p>{/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (confirmOpen = false)} disabled={!!busyId}>Cancel</Button>
      <Button onclick={toggleArchive} loading={!!busyId}
        >{confirmFor?.status === 'ACTIVE' ? 'Archive' : 'Restore'}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
