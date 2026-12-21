<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import * as Page from '@cio/ui/base/page';
  import { Button } from '@cio/ui/base/button';
  import { Spinner } from '@cio/ui/base/spinner';
  import FilePlusIcon from '@lucide/svelte/icons/file-plus';
  import UploadIcon from '@lucide/svelte/icons/upload';
  import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
  import { currentOrg } from '$lib/utils/store/org';
  import { resourcesAdminApi } from '$features/apprenticeship/api/resources-admin.svelte';
  import { programmesApi } from '$features/apprenticeship/api/programmes.svelte';
  import ProgrammeHeader from '$features/apprenticeship/components/programme/programme-header.svelte';
  import QualificationSection from '$features/apprenticeship/components/programme/qualification-section.svelte';
  import ImportDialog from '$features/apprenticeship/components/programme/import-dialog.svelte';
  import PairingCard from '$features/apprenticeship/components/programme/pairing-card.svelte';
  import ProgrammeTypeChip from '$features/apprenticeship/components/shared/programme-type-chip.svelte';
  import ResourcesSection from '$features/apprenticeship/components/resources/staff/resources-section.svelte';
  import ResourcesHost from '$features/apprenticeship/components/resources/staff/resources-host.svelte';
  import GatewayChecklist from '$features/apprenticeship/components/programme/gateway-checklist.svelte';
  import ProgrammeTutorsCard from '$features/apprenticeship/components/programme/programme-tutors-card.svelte';

  // Programme setup: details + units -> criteria editor + CSV import. One programme = one course (qualification);
  // older programmes holding several qualifications still list each one so nothing is hidden.
  const programmeId = $derived(page.params.programmeId ?? '');

  let showImport = $state(false);

  onMount(() => {
    // Drop a previously opened programme so its content never flashes before this one loads.
    programmesApi.tree = null;
  });

  $effect(() => {
    const id = programmeId;
    if (id) programmesApi.loadTree(id);
  });

  const tree = $derived(programmesApi.tree && programmesApi.tree.id === programmeId ? programmesApi.tree : null);
</script>

<svelte:head><title>{tree?.title ?? 'Programme'} — Gecko Apprenticeships</title></svelte:head>

<Page.Root class="w-full">
  <Page.Header>
    <Page.HeaderContent>
      <Page.Title>{tree?.title ?? 'Programme setup'}</Page.Title>
      <Page.Subtitle>
        <span class="inline-flex flex-wrap items-center gap-2">
          {#if tree}
            <ProgrammeTypeChip type={tree.type} size="md" />
            {#if tree.level}<span>{tree.levelNumber ? `Level ${tree.levelNumber}` : tree.level}</span> ·{/if}
          {/if}
          Set up units and criteria · {$currentOrg.name}
        </span>
      </Page.Subtitle>
    </Page.HeaderContent>
    <Page.Action>
      <div class="flex flex-wrap items-center gap-2">
        <Button variant="outline" href="/org/{$currentOrg.siteName}/apprenticeships/programmes">
          <ArrowLeftIcon class="size-4" /> All programmes
        </Button>
        <Button
          variant="outline"
          disabled={!tree}
          onclick={() => (resourcesAdminApi.dialog = { mode: 'add', unitId: null })}
        >
          <FilePlusIcon class="size-4" /> Add resource
        </Button>
        <Button onclick={() => (showImport = true)} disabled={!tree}>
          <UploadIcon class="size-4" /> Import
        </Button>
      </div>
    </Page.Action>
  </Page.Header>

  <Page.Body>
    {#snippet child()}
      {#if programmesApi.loadError && !tree}
        <div class="flex flex-col items-center gap-3 py-16" role="alert">
          <p class="text-sm text-red-600">{programmesApi.loadError}</p>
          <Button variant="outline" onclick={() => programmesApi.loadTree(programmeId)}>Try again</Button>
        </div>
      {:else if !tree}
        <div class="flex justify-center py-16"><Spinner /></div>
      {:else}
        <div class="flex max-w-7xl flex-col gap-4">
          <ProgrammeHeader programme={tree} />
          {#key tree.id}
            <PairingCard programme={tree} />
          {/key}
          {#key tree.id}
            <ProgrammeTutorsCard programmeId={tree.id} />
          {/key}
          <GatewayChecklist programmeId={tree.id} />
          <ResourcesSection unitId={null} variant="general" />

          {#each tree.qualifications as qualification, i (qualification.id)}
            <QualificationSection
              {programmeId}
              {qualification}
              index={i}
              total={tree.qualifications.length}
              onimport={() => (showImport = true)}
            />
          {/each}
        </div>
      {/if}
    {/snippet}
  </Page.Body>
</Page.Root>

{#if tree}
  <ResourcesHost programmeId={tree.id} />
  <ImportDialog bind:open={showImport} programmeId={tree.id} type={tree.type} />
{/if}
