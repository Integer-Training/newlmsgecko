<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as Page from '@cio/ui/base/page';
  import * as Select from '@cio/ui/base/select';
  import * as Table from '@cio/ui/base/table';
  import * as DropdownMenu from '@cio/ui/base/dropdown-menu';
  import { Button } from '@cio/ui/base/button';
  import { Skeleton } from '@cio/ui/base/skeleton';
  import { Empty } from '@cio/ui/custom/empty';
  import { BackButton } from '@cio/ui/custom/back-button';
  import { goto } from '$app/navigation';
  import { page as appPage } from '$app/state';
  import { currentOrg, isOrgAdmin } from '$lib/utils/store/org';
  import { apprenticeshipsBase } from '../utils/paths';
  import { enrolmentsApi } from '../api/enrolments.svelte';
  import { evidenceApi, type ToMarkPage } from '../api/evidence.svelte';
  import EvidenceSheet from '../components/evidence/evidence-sheet.svelte';
  import ProgrammeTypeChip from '../components/shared/programme-type-chip.svelte';
  import ProgrammeName from '../components/shared/programme-name.svelte';
  import FeedbackChip from '../components/shared/feedback-chip.svelte';
  import TutorCell from '../components/shared/tutor-cell.svelte';
  import RowMenu from '../components/shared/row-menu.svelte';
  import { fmtDate, fmtHoursMinutes } from '../components/shared/format';
  import { otjApi, type OtjQueueRow, type OtjRow } from '../api/otj.svelte';
  import ReviewDialog from '../components/otj/review-dialog.svelte';

  // Gecko Apprenticeships — the marking queue: evidence waiting for a decision, oldest first. A row opens the
  // evidence sheet in review mode; after Pass / Refer the row leaves the queue and the count updates.

  const PAGE_SIZE = 25;

  // ?programmeId= / ?type= (Summary tile links) open the queue already filtered.
  const q0 = appPage.url.searchParams;
  let programmeId = $state(q0.get('programmeId') ?? '');
  let typeFilter = $state<'' | 'DIPLOMA' | 'STANDARD'>(
    q0.get('type') === 'DIPLOMA' || q0.get('type') === 'STANDARD' ? (q0.get('type') as 'DIPLOMA' | 'STANDARD') : ''
  );
  let page = $state(1);
  let data = $state<ToMarkPage | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(true);
  let reload = $state(0);
  let sheetOpen = $state(false);
  let selected = $state<{ id: string; learnerName: string | null } | null>(null);
  let reqId = 0;
  // Sub-tabs: evidence, and off-the-job logs waiting for validation (GET /apprenticeship/otj-logs?status=SUBMITTED).
  let otjRows = $state<OtjQueueRow[]>([]);
  let otjLoading = $state(false);
  let otjError = $state<string | null>(null);
  let otjLoaded = $state(false);
  let otjPage = $state(1);
  let otjTotal = $state(0);
  const otjTotalPages = $derived(Math.max(1, Math.ceil(otjTotal / PAGE_SIZE)));
  let reviewOpen = $state(false);
  let reviewRow = $state<OtjRow | null>(null);
  let reviewDecision = $state<'VALIDATE' | 'REJECT'>('VALIDATE');
  let queueTab = $state<'evidence' | 'otj'>('evidence');

  const base = $derived(apprenticeshipsBase(appPage.url.pathname, $currentOrg.siteName));
  const totalPages = $derived(data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1);

  // Tab counts: both totals up front (unfiltered counts via a 1-row page).
  let evidenceCount = $state<number | null>(null);
  let otjCount = $state<number | null>(null);

  onMount(() => {
    enrolmentsApi.loadOptions($isOrgAdmin === true);
    void otjApi.queuePage(1, 1, 'SUBMITTED').then((res) => {
      if (res.ok) otjCount = res.data.total;
    });
  });

  $effect(() => {
    const pid = programmeId;
    const ty = typeFilter;
    const p = page;
    reload;
    const id = ++reqId;
    untrack(() => (loading = data === null));
    evidenceApi.toMark(p, PAGE_SIZE, pid || undefined, ty || undefined).then((res) => {
      if (id !== reqId) return;
      loading = false;
      if (res.ok) {
        // A decision may have emptied the last page: step back instead of showing nothing.
        if (res.data.items.length === 0 && p > 1) {
          page = p - 1;
          return;
        }
        data = res.data;
        if (!pid && !ty) evidenceCount = res.data.total;
        error = null;
      } else {
        error = res.error;
      }
    });
  });

  // Server-paged (page / pageSize / total), oldest first — the queue can hold thousands of logs.
  let otjReqId = 0;
  async function loadOtj() {
    const p = otjPage;
    const id = ++otjReqId;
    otjLoading = !otjLoaded;
    const res = await otjApi.queuePage(p, PAGE_SIZE, 'SUBMITTED');
    if (id !== otjReqId) return;
    otjLoading = false;
    otjLoaded = true;
    if (res.ok) {
      // A decision may have emptied the last page: step back instead of showing nothing.
      if (res.data.items.length === 0 && p > 1) {
        otjPage = p - 1;
        return;
      }
      otjRows = res.data.items;
      otjTotal = res.data.total;
      otjCount = res.data.total;
      otjError = null;
    } else {
      otjError = res.error;
    }
  }

  $effect(() => {
    otjPage;
    if (queueTab === 'otj') untrack(() => void loadOtj());
  });

  function reviewOtj(row: OtjQueueRow, decision: 'VALIDATE' | 'REJECT') {
    reviewRow = {
      kind: 'LOG',
      id: row.id,
      title: row.title,
      minutes: row.minutes,
      isOtj: row.isOtj,
      date: row.logDate,
      status: row.status,
      byName: row.byName
    };
    reviewDecision = decision;
    reviewOpen = true;
  }

  const typeOf = (pid: string) => enrolmentsApi.programmes.find((p) => p.id === pid)?.type;
  const visibleItems = $derived(data?.items ?? []);

  function setType(v: typeof typeFilter) {
    typeFilter = v;
    page = 1;
  }

  function setProgramme(v: string) {
    programmeId = v;
    page = 1;
  }

  function openRow(row: { id: string; learnerName: string | null }) {
    selected = { id: row.id, learnerName: row.learnerName };
    sheetOpen = true;
  }

  // Whole days since the evidence was submitted; amber once it has waited more than a week.
  function waitingDays(row: { submittedAt?: string | null; createdAt: string }) {
    const t = new Date(row.submittedAt ?? row.createdAt).getTime();
    return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
  }

  const programmeLabel = $derived(
    programmeId ? (enrolmentsApi.programmes.find((p) => p.id === programmeId)?.title ?? 'Programme') : 'All programmes'
  );
</script>

<svelte:head>
  <title>To mark — Apprenticeships</title>
</svelte:head>

<Page.Root class="w-full">
  <Page.Header>
    <Page.HeaderContent>
      <BackButton href={base} label="All learners" />
      <Page.Title>To mark</Page.Title>
      <Page.Subtitle>
        {data
          ? `${data.total} piece${data.total === 1 ? '' : 's'} of evidence waiting`
          : 'Evidence waiting for a decision'}
      </Page.Subtitle>
    </Page.HeaderContent>
  </Page.Header>

  <Page.Body>
    {#snippet child()}
      <div class="mb-4 flex gap-2" role="tablist" aria-label="Marking queues">
        <Button
          role="tab"
          aria-selected={queueTab === 'evidence'}
          variant={queueTab === 'evidence' ? 'default' : 'outline'}
          size="sm"
          onclick={() => (queueTab = 'evidence')}>Evidence{evidenceCount !== null ? ` (${evidenceCount})` : ''}</Button
        >
        <Button
          role="tab"
          aria-selected={queueTab === 'otj'}
          variant={queueTab === 'otj' ? 'default' : 'outline'}
          size="sm"
          onclick={() => (queueTab = 'otj')}>OTJ logs{otjCount !== null ? ` (${otjCount})` : ''}</Button
        >
      </div>

      {#if queueTab === 'otj'}
        {#if otjLoading}
          <div class="space-y-2" role="status" aria-label="Loading off-the-job logs">
            {#each Array(4) as _, i (i)}<Skeleton class="h-12 w-full" />{/each}
          </div>
        {:else if otjError && otjRows.length === 0}
          <div class="rounded-lg border border-rose-200 p-6 text-center">
            <p role="alert" class="text-sm text-rose-600">{otjError}</p>
            <Button variant="outline" size="sm" class="mt-3" onclick={loadOtj}>Try again</Button>
          </div>
        {:else if otjRows.length === 0}
          <Empty title="No off-the-job logs to validate" description="There are no logs waiting for validation." />
        {:else}
          {#if otjError}
            <p role="alert" class="mb-2 rounded-md border border-rose-200 p-2 text-sm text-rose-600">
              {otjError}
              <Button variant="link" size="sm" onclick={loadOtj}>Try again</Button>
            </p>
          {/if}
          <p class="mb-2 text-sm text-(--muted-foreground)" aria-live="polite">
            {otjTotal} log{otjTotal === 1 ? '' : 's'} waiting for validation
          </p>
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Learner</Table.Head>
                  <Table.Head>Programme</Table.Head>
                  <Table.Head>Log</Table.Head>
                  <Table.Head class="hidden lg:table-cell">Time</Table.Head>
                  <Table.Head class="hidden xl:table-cell">Date</Table.Head>
                  <Table.Head class="hidden lg:table-cell">Waiting</Table.Head>
                  <Table.Head class="ui:sticky ui:right-0 ui:z-20 ui:bg-card"
                    ><span class="sr-only">Actions</span></Table.Head
                  >
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each otjRows as row (row.id)}
                  {@const days = waitingDays(row)}
                  <Table.Row>
                    <Table.Cell class="font-medium">
                      <a class="hover:underline" href="{base}/learners/{row.enrolmentId}?tab=otj"
                        >{row.learnerName ?? '—'}</a
                      >
                    </Table.Cell>
                    <Table.Cell>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span>{row.programmeTitle}</span>
                        {#if typeOf(row.programmeId)}<ProgrammeTypeChip type={typeOf(row.programmeId)!} />{/if}
                      </div>
                    </Table.Cell>
                    <Table.Cell class="max-w-72 break-words whitespace-normal!">
                      {row.title}
                      {#if row.feedbackCount}<span class="mt-1 block"><FeedbackChip count={row.feedbackCount} /></span
                        >{/if}
                    </Table.Cell>
                    <Table.Cell class="hidden whitespace-nowrap lg:table-cell"
                      >{fmtHoursMinutes(row.minutes)}</Table.Cell
                    >
                    <Table.Cell class="hidden whitespace-nowrap xl:table-cell">{fmtDate(row.logDate)}</Table.Cell>
                    <Table.Cell class="hidden whitespace-nowrap lg:table-cell">
                      <span class={days > 7 ? 'font-medium text-amber-700 dark:text-amber-300' : ''}
                        >{days} day{days === 1 ? '' : 's'}</span
                      >
                    </Table.Cell>
                    <Table.Cell
                      class="ui:sticky ui:right-0 ui:z-10 ui:bg-card ui:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)]"
                    >
                      <div class="flex items-center justify-end gap-1 whitespace-nowrap">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label="Validate {row.title}"
                          onclick={() => reviewOtj(row, 'VALIDATE')}>Validate</Button
                        >
                        <RowMenu label="More actions for {row.title}">
                          <DropdownMenu.Item onSelect={() => reviewOtj(row, 'REJECT')}>Reject</DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => goto(`${base}/learners/${row.enrolmentId}?tab=otj`)}>
                            Open learner's log
                          </DropdownMenu.Item>
                        </RowMenu>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>

          {#if otjTotalPages > 1}
            <div class="mt-3 flex items-center justify-end gap-2 text-sm">
              <Button variant="outline" size="sm" disabled={otjPage <= 1} onclick={() => (otjPage -= 1)}
                >Previous</Button
              >
              <span aria-live="polite">Page {otjPage} of {otjTotalPages}</span>
              <Button variant="outline" size="sm" disabled={otjPage >= otjTotalPages} onclick={() => (otjPage += 1)}
                >Next</Button
              >
            </div>
          {/if}
        {/if}
      {:else}
        <div class="mb-4 flex flex-wrap items-end gap-4">
          <div class="flex flex-col gap-1">
            <span class="text-xs text-(--muted-foreground)">Type</span>
            <div class="flex gap-1" role="group" aria-label="Programme type">
              {#each [['', 'All'], ['DIPLOMA', 'Diploma'], ['STANDARD', 'Standard']] as [v, l] (v)}
                <Button
                  size="sm"
                  variant={typeFilter === v ? 'default' : 'outline'}
                  aria-pressed={typeFilter === v}
                  onclick={() => setType(v as typeof typeFilter)}>{l}</Button
                >
              {/each}
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <span class="text-xs text-(--muted-foreground)" id="tm-prog">Programme</span>
            <Select.Root type="single" value={programmeId} onValueChange={setProgramme}>
              <Select.Trigger class="ui:w-fit min-w-[220px]" aria-labelledby="tm-prog"
                ><p class="truncate">{programmeLabel}</p></Select.Trigger
              >
              <Select.Content>
                <Select.Item value="">All programmes</Select.Item>
                {#each enrolmentsApi.programmes as p (p.id)}
                  <Select.Item value={p.id}>{p.title}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </div>
        </div>

        {#if loading}
          <div class="space-y-2" role="status" aria-label="Loading the marking queue">
            {#each Array(6) as _, i (i)}<Skeleton class="h-12 w-full" />{/each}
          </div>
        {:else if error && !data}
          <div class="rounded-lg border border-rose-200 p-6 text-center">
            <p role="alert" class="text-sm text-rose-600">{error}</p>
            <Button variant="outline" size="sm" class="mt-3" onclick={() => (reload += 1)}>Try again</Button>
          </div>
        {:else if !data || visibleItems.length === 0}
          <Empty title="All caught up" description="There is no evidence waiting to be marked." />
        {:else}
          {#if error}
            <p role="alert" class="mb-2 rounded-md border border-rose-200 p-2 text-sm text-rose-600">
              {error}
              <Button variant="link" size="sm" onclick={() => (reload += 1)}>Try again</Button>
            </p>
          {/if}
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Learner</Table.Head>
                  <Table.Head class="hidden 2xl:table-cell">Tutor</Table.Head>
                  <Table.Head>Programme</Table.Head>
                  <Table.Head>Evidence</Table.Head>
                  <Table.Head class="hidden xl:table-cell">Task</Table.Head>
                  <Table.Head class="hidden 2xl:table-cell">Type</Table.Head>
                  <Table.Head class="hidden text-right 2xl:table-cell">Criteria</Table.Head>
                  <Table.Head class="hidden xl:table-cell">Submitted</Table.Head>
                  <Table.Head class="hidden lg:table-cell">Waiting</Table.Head>
                  <Table.Head class="ui:sticky ui:right-0 ui:z-20 ui:bg-card"
                    ><span class="sr-only">Actions</span></Table.Head
                  >
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each visibleItems as row (row.id)}
                  <Table.Row class="cursor-pointer" onclick={() => openRow(row)}>
                    <Table.Cell class="font-medium">{row.learnerName ?? '—'}</Table.Cell>
                    <Table.Cell class="hidden 2xl:table-cell"><TutorCell tutors={row.tutors} /></Table.Cell>
                    <Table.Cell class="max-w-64"
                      ><ProgrammeName type={typeOf(row.programmeId)} title={row.programmeTitle} /></Table.Cell
                    >
                    <Table.Cell class="max-w-72 break-words whitespace-normal!">{row.title}</Table.Cell>
                    <Table.Cell class="hidden max-w-56 text-sm break-words whitespace-normal! xl:table-cell">
                      {#if row.taskTitle}
                        <p>{row.taskTitle}</p>
                        {#if row.taskDueDate}
                          <p class="text-xs text-(--muted-foreground)">Due {fmtDate(row.taskDueDate)}</p>
                        {/if}
                      {:else}
                        <span class="text-(--muted-foreground)">—</span>
                      {/if}
                    </Table.Cell>
                    <Table.Cell class="hidden text-sm text-(--muted-foreground) 2xl:table-cell"
                      >{row.typeLabel ?? '—'}</Table.Cell
                    >
                    <Table.Cell class="hidden text-right 2xl:table-cell">{row.criteriaCount}</Table.Cell>
                    <Table.Cell class="hidden whitespace-nowrap xl:table-cell"
                      >{fmtDate(row.submittedAt ?? row.createdAt)}</Table.Cell
                    >
                    <Table.Cell class="hidden whitespace-nowrap lg:table-cell">
                      {@const days = waitingDays(row)}
                      <span class={days > 7 ? 'font-medium text-amber-700 dark:text-amber-300' : ''}
                        >{days} day{days === 1 ? '' : 's'}</span
                      >
                    </Table.Cell>
                    <Table.Cell
                      class="ui:sticky ui:right-0 ui:z-10 ui:bg-card ui:shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)]"
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label="Review {row.title}"
                        onclick={(e: MouseEvent) => {
                          e.stopPropagation();
                          openRow(row);
                        }}
                      >
                        Review
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>

          {#if totalPages > 1}
            <div class="mt-3 flex items-center justify-end gap-2 text-sm">
              <Button variant="outline" size="sm" disabled={page <= 1} onclick={() => (page -= 1)}>Previous</Button>
              <span aria-live="polite">Page {page} of {totalPages}</span>
              <Button variant="outline" size="sm" disabled={page >= totalPages} onclick={() => (page += 1)}>Next</Button
              >
            </div>
          {/if}
        {/if}
      {/if}
    {/snippet}
  </Page.Body>
</Page.Root>

<ReviewDialog bind:open={reviewOpen} row={reviewRow} decision={reviewDecision} onDone={loadOtj} />

<EvidenceSheet
  bind:open={sheetOpen}
  mode="view"
  evidenceId={selected?.id ?? null}
  enrolmentId={null}
  learnerName={selected?.learnerName ?? null}
  closeOnReview
  onChanged={() => (reload += 1)}
/>
