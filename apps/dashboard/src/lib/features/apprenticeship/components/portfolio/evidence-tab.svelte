<script lang="ts">
  import { onMount } from 'svelte';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import { isOrgTeamMember } from '$lib/utils/store/org';
  import * as Select from '@cio/ui/base/select';
  import * as Table from '@cio/ui/base/table';
  import { Button } from '@cio/ui/base/button';
  import { Empty } from '@cio/ui/custom/empty';
  import { APPR_EVIDENCE_STATUSES, APPR_EVIDENCE_STATUS_LABELS } from '@cio/utils/constants/apprenticeship';
  import { evidenceApi } from '../../api/evidence.svelte';
  import type { PortfolioStore } from '../../stores/portfolio.svelte';
  import AlsoCounts from '../evidence/also-counts.svelte';
  import ProgrammeName from '../shared/programme-name.svelte';
  import { mapsToEntries } from '../../utils/maps-to';
  import EvidenceStatusChip from '../shared/evidence-status-chip.svelte';
  import FeedbackChip from '../shared/feedback-chip.svelte';
  import { fmtDate, fmtMinutes } from '../shared/format';

  // Evidence tab: every piece for this learner with status / type filters; a row opens the evidence sheet. The list
  // itself lives in the portfolio store so it stays in step with the counts above.

  interface Props {
    store: PortfolioStore;
  }
  let { store }: Props = $props();

  let status = $state('all');
  let type = $state('all');

  onMount(() => {
    evidenceApi.loadTypes();
  });

  const staff = $derived($isOrgTeamMember === true);
  const rows = $derived(
    store.evidence.filter((e) => (status === 'all' || e.status === status) && (type === 'all' || e.typeKey === type))
  );
  const typeOptions = $derived(
    [...new Map(store.evidence.map((e) => [e.typeKey, e.typeLabel ?? e.typeKey])).entries()].map(([key, label]) => ({
      key,
      label
    }))
  );
</script>

<div class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="min-w-0">
      {#if store.evidenceBlocked}
        <span class="text-sm text-(--muted-foreground)">{store.blockedMessage}</span>
      {/if}
    </div>
    {#if !store.evidenceBlocked}
      <Button class="min-h-11" onclick={() => store.openNewEvidence()}>
        <PlusIcon size={16} class="mr-1" aria-hidden="true" /> Add evidence
      </Button>
    {:else}
      <Button class="min-h-11" disabled title={store.blockedMessage}>
        <PlusIcon size={16} class="mr-1" aria-hidden="true" /> Add evidence
      </Button>
    {/if}
  </div>
  <div class="flex flex-wrap items-end gap-3">
    <div class="flex flex-col gap-1">
      <span class="text-xs text-(--muted-foreground)" id="ev-f-status">Status</span>
      <Select.Root type="single" bind:value={status}>
        <Select.Trigger class="min-w-[140px]" aria-labelledby="ev-f-status">
          {status === 'all'
            ? 'All statuses'
            : APPR_EVIDENCE_STATUS_LABELS[status as keyof typeof APPR_EVIDENCE_STATUS_LABELS]}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value="all">All statuses</Select.Item>
          {#each APPR_EVIDENCE_STATUSES as s (s)}
            <Select.Item value={s}>{APPR_EVIDENCE_STATUS_LABELS[s]}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    <div class="flex flex-col gap-1">
      <span class="text-xs text-(--muted-foreground)" id="ev-f-type">Type</span>
      <Select.Root type="single" bind:value={type}>
        <Select.Trigger class="min-w-[180px]" aria-labelledby="ev-f-type">
          {type === 'all' ? 'All types' : (typeOptions.find((t) => t.key === type)?.label ?? type)}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value="all">All types</Select.Item>
          {#each typeOptions as t (t.key)}
            <Select.Item value={t.key}>{t.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  </div>

  {#if store.evidenceError && store.evidence.length === 0}
    <div class="rounded-lg border border-rose-200 p-6 text-center">
      <p role="alert" class="text-sm text-rose-600">{store.evidenceError}</p>
      <Button variant="outline" size="sm" class="mt-3" onclick={() => store.refresh()}>Try again</Button>
    </div>
  {:else if rows.length === 0}
    {#if store.evidence.length === 0}
      <Empty title="No evidence yet" description="Add your first piece of evidence.">
        {#if !store.evidenceBlocked}
          <Button class="min-h-11" onclick={() => store.openNewEvidence()}>
            <PlusIcon size={16} class="mr-1" aria-hidden="true" /> Add your first piece
          </Button>
        {/if}
      </Empty>
    {:else}
      <Empty title="No evidence" description="No evidence matches these filters." />
    {/if}
  {:else}
    <div class="overflow-x-auto rounded-lg border">
      <Table.Root>
        <Table.Header>
          <Table.Row>
            <Table.Head>Title</Table.Head>
            <Table.Head>Type</Table.Head>
            <Table.Head>Maps to</Table.Head>
            <Table.Head>Status</Table.Head>
            <Table.Head class="text-right">Criteria</Table.Head>
            <Table.Head class="text-right">Files</Table.Head>
            <Table.Head>OTJ time</Table.Head>
            <Table.Head>Created</Table.Head>
            {#if staff}
              <Table.Head>By</Table.Head>
              <Table.Head>Marked by</Table.Head>
              <Table.Head>Marked on</Table.Head>
            {/if}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each rows as e (e.id)}
            <Table.Row>
              <Table.Cell class="max-w-64 truncate font-medium">
                <button
                  type="button"
                  class="min-h-11 text-left hover:underline"
                  onclick={() => store.openEvidence(e.id)}
                >
                  {e.title}
                </button>
                <AlsoCounts
                  home={e.homeEnrolmentId ?? e.qualEnrolmentId}
                  mapped={e.mappedQualifications}
                  viewing={store.scoped ? store.enrolmentId : null}
                />
              </Table.Cell>
              <Table.Cell>{e.typeLabel ?? e.typeKey}</Table.Cell>

              {@const homeP = store.portfolioFor(e.homeEnrolmentId ?? e.qualEnrolmentId) ?? store.activePortfolio}
              {@const maps = mapsToEntries(
                e.mappedQualifications,
                {
                  enrolmentId: homeP?.enrolment.id ?? '',
                  type: homeP?.programme.type,
                  title: homeP?.programme.title
                },
                e.criteriaCount
              )}
              <Table.Cell class="max-w-64">
                {#if maps.length > 0}
                  <span class="flex flex-col gap-1">
                    {#each maps as m (m.enrolmentId)}
                      <ProgrammeName type={m.type} title={m.title} count={m.count} />
                    {/each}
                  </span>
                {:else}—{/if}
              </Table.Cell>
              <Table.Cell>
                <span class="flex flex-wrap items-center gap-1">
                  <EvidenceStatusChip status={e.status} />
                  <FeedbackChip count={e.feedbackCount} />
                </span>
              </Table.Cell>
              <Table.Cell class="text-right">{e.criteriaCount}</Table.Cell>
              <Table.Cell class="text-right">{e.fileCount}</Table.Cell>
              <Table.Cell>{e.includeOtj ? fmtMinutes(e.minutes) : '—'}</Table.Cell>
              <Table.Cell class="whitespace-nowrap">{fmtDate(e.createdAt)}</Table.Cell>
              {#if staff}
                <Table.Cell>{e.createdByName ?? '—'}</Table.Cell>
                <Table.Cell>{e.reviewedByName ?? '—'}</Table.Cell>
                <Table.Cell class="whitespace-nowrap">{fmtDate(e.reviewedAt)}</Table.Cell>
              {/if}
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </div>
  {/if}
</div>
