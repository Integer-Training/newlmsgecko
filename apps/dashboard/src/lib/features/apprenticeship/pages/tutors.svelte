<script lang="ts">
  import { onMount } from 'svelte';
  import * as Page from '@cio/ui/base/page';
  import { Badge } from '@cio/ui/base/badge';
  import { Button } from '@cio/ui/base/button';
  import { Spinner } from '@cio/ui/base/spinner';
  import * as Table from '@cio/ui/base/table';
  import * as DropdownMenu from '@cio/ui/base/dropdown-menu';
  import { Empty } from '@cio/ui/custom/empty';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import UsersIcon from '@lucide/svelte/icons/users';
  import { currentOrg } from '$lib/utils/store/org';
  import { apprTutorsAdminApi, type ApprTutorRow } from '$features/apprenticeship/api/tutors-admin.svelte';
  import RowMenu from '$features/apprenticeship/components/shared/row-menu.svelte';
  import AddTutorFlow from '$features/apprenticeship/components/tutors/add-tutor-flow.svelte';
  import ManageProgrammesDialog from '$features/apprenticeship/components/tutors/manage-programmes-dialog.svelte';

  // Apprenticeships › Tutors (admin): who teaches which programme and how many apprentices name them. The org-wide
  // Tutor Management page stays as it is; this is the apprenticeship view with the Add tutor flow.
  let rows = $state<ApprTutorRow[] | null>(null);
  let error = $state('');
  let showAdd = $state(false);
  let preset = $state<{ tutorId: string; step: 2 | 3 } | null>(null);
  let manage = $state<ApprTutorRow | null>(null);
  let showManage = $state(false);

  async function load() {
    const res = await apprTutorsAdminApi.list();
    if (res.ok) {
      rows = res.data;
      error = '';
    } else error = res.error;
  }
  onMount(load);

  function openAdd(p: { tutorId: string; step: 2 | 3 } | null = null) {
    preset = p;
    showAdd = true;
  }
  function editProgrammes(t: ApprTutorRow) {
    manage = t;
    showManage = true;
  }
  $effect(() => {
    if (!showManage && manage) {
      manage = null;
      void load();
    }
  });
  const tutorManagementHref = $derived(`/org/${$currentOrg.siteName}/tutors`);
</script>

<svelte:head><title>Tutors — Gecko Apprenticeships</title></svelte:head>

<Page.Root class="w-full">
  <Page.Header>
    <Page.HeaderContent>
      <Page.Title>Tutors</Page.Title>
      <Page.Subtitle>Who teaches each programme and who is named tutor · {$currentOrg.name}</Page.Subtitle>
    </Page.HeaderContent>
    <Page.Action>
      <Button onclick={() => openAdd()}><PlusIcon class="size-4" /> Add tutor</Button>
    </Page.Action>
  </Page.Header>

  <Page.Body>
    {#snippet child()}
      {#if error && rows}
        <div
          class="mb-3 flex items-center gap-2 rounded-md border border-rose-200 p-2 text-sm text-rose-600"
          role="alert"
        >
          {error}
          <Button variant="outline" size="sm" onclick={load}>Retry</Button>
        </div>
      {/if}
      {#if error && !rows}
        <div class="flex flex-col items-center gap-3 py-16" role="alert">
          <p class="text-sm text-red-600">{error}</p>
          <Button variant="outline" onclick={load}>Try again</Button>
        </div>
      {:else if !rows}
        <div class="flex justify-center py-16"><Spinner /></div>
      {:else if rows.length === 0}
        <Empty
          title="No tutors yet"
          description="Add a tutor, choose the programmes they teach and the apprentices they look after."
          icon={UsersIcon}
          variant="page"
        >
          <Button onclick={() => openAdd()}><PlusIcon class="size-4" /> Add tutor</Button>
        </Empty>
      {:else}
        <div class="overflow-x-auto rounded-md border">
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.Head>Tutor</Table.Head>
                <Table.Head>Programmes</Table.Head>
                <Table.Head class="text-right">Learners</Table.Head>
                <Table.Head class="ui:sticky ui:right-0 ui:z-20 ui:bg-card text-right"
                  ><span class="sr-only">Actions</span></Table.Head
                >
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each rows as t (t.id)}
                <Table.Row>
                  <Table.Cell class="min-w-44 break-words whitespace-normal!">
                    <span class="font-medium">{t.name || '—'}</span>
                    {#if t.email}<span class="block text-xs text-(--muted-foreground)">{t.email}</span>{/if}
                  </Table.Cell>
                  <Table.Cell class="min-w-48 whitespace-normal!">
                    {#if t.programmes.length === 0}
                      <span class="text-sm text-(--muted-foreground)">None</span>
                    {:else}
                      <div class="flex flex-wrap gap-1">
                        {#each t.programmes as p (p.id)}<Badge variant="secondary">{p.name}</Badge>{/each}
                      </div>
                    {/if}
                  </Table.Cell>
                  <Table.Cell class="text-right tabular-nums">{t.learnerCount}</Table.Cell>
                  <Table.Cell class="ui:sticky ui:right-0 ui:bg-card text-right">
                    <RowMenu label="Actions for {t.name || 'tutor'}">
                      <DropdownMenu.Item onclick={() => editProgrammes(t)}>Edit programmes</DropdownMenu.Item>
                      <DropdownMenu.Item onclick={() => openAdd({ tutorId: t.id, step: 3 })}>
                        Assign learners
                      </DropdownMenu.Item>
                      <DropdownMenu.Item>
                        {#snippet child({ props })}
                          <a {...props} href={tutorManagementHref}>Open in Tutor Management</a>
                        {/snippet}
                      </DropdownMenu.Item>
                    </RowMenu>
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

{#if showAdd}
  <AddTutorFlow bind:open={showAdd} tutors={rows ?? []} {preset} ondone={load} />
{/if}
<ManageProgrammesDialog bind:open={showManage} tutorId={manage?.id ?? null} tutorName={manage?.name ?? ''} />
