<script lang="ts">
  import { onMount } from 'svelte';
  import * as Page from '@cio/ui/base/page';
  import * as Table from '@cio/ui/base/table';
  import { Button } from '@cio/ui/base/button';
  import { Input } from '@cio/ui/base/input';
  import { Badge } from '@cio/ui/base/badge';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import SearchIcon from '@lucide/svelte/icons/search';
  import DownloadIcon from '@lucide/svelte/icons/download';
  import KeyIcon from '@lucide/svelte/icons/key-round';
  import LogInIcon from '@lucide/svelte/icons/log-in';
  import UsersIcon from '@lucide/svelte/icons/users';
  import BookIcon from '@lucide/svelte/icons/book-open';
  import GraduationCapIcon from '@lucide/svelte/icons/graduation-cap';
  import ArrowLeftRightIcon from '@lucide/svelte/icons/arrow-left-right';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import { loginAsMember } from '$lib/utils/functions/impersonation';
  import { currentOrg } from '$lib/utils/store/org';
  import { downloadCsv } from '$features/admin-dashboard/utils/export-csv';
  import { tutorManagementApi, type TutorMgmtRow } from '$features/tutor-management/api/tutor-management.svelte';
  import CreateTutorDialog from '$features/tutor-management/components/create-tutor-dialog.svelte';
  import ResetPasswordDialog from '$features/tutor-management/components/reset-password-dialog.svelte';
  import MoveLearnersDialog from '$features/allocation/components/move-learners-dialog.svelte';
  import EditDetailsDialog from '$features/users/components/edit-details-dialog.svelte';
  import ManageCoursesDialog from '$features/tutor-management/components/manage-courses-dialog.svelte';
  import ManageProgrammesDialog from '$features/apprenticeship/components/tutors/manage-programmes-dialog.svelte';

  // Admin Tutor-management. Roster of tutors with taught/caseload courses + learner counts, tutor creation,
  // course assignment, "Reset Password" (regenerate + reveal), and suspend/reactivate. Admin-only (API-enforced).

  let showCreate = $state(false);
  let showReveal = $state(false);
  let showCourses = $state(false);
  let coursesMemberId = $state<number | null>(null);
  let coursesTutorName = $state('');
  let search = $state('');
  // Gecko Apprenticeships: the programmes a tutor teaches (dialog lives in the apprenticeship feature).
  let showProgrammes = $state(false);
  let programmesTutorId = $state<string | null>(null);
  let programmesTutorName = $state('');

  function openProgrammes(row: TutorMgmtRow) {
    programmesTutorId = row.userId;
    programmesTutorName = row.name ?? 'this tutor';
    showProgrammes = true;
  }

  // Move learners + edit details (Admin).
  let showMove = $state(false);
  let moveRow = $state<TutorMgmtRow | null>(null);
  let showEdit = $state(false);
  let editRow = $state<TutorMgmtRow | null>(null);

  function openMove(row: TutorMgmtRow) {
    moveRow = row;
    showMove = true;
  }
  function openEdit(row: TutorMgmtRow) {
    editRow = row;
    showEdit = true;
  }

  function openCourses(row: TutorMgmtRow) {
    coursesMemberId = row.memberId;
    coursesTutorName = row.name ?? 'this tutor';
    showCourses = true;
  }

  onMount(() => {
    tutorManagementApi.load();
  });

  const rows = $derived<TutorMgmtRow[]>(tutorManagementApi.data?.rows ?? []);
  const count = $derived(tutorManagementApi.data?.count ?? 0);
  const loading = $derived(tutorManagementApi.isLoading && !tutorManagementApi.data);

  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => `${r.name ?? ''} ${r.email ?? ''}`.toLowerCase().includes(q));
  });

  // Split a display name into first / last on the first space; a single token goes entirely into first.
  function splitName(name: string | null): { first: string; last: string } {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return { first: 'Tutor', last: '' };
    const idx = trimmed.indexOf(' ');
    if (idx === -1) return { first: trimmed, last: '' };
    return { first: trimmed.slice(0, idx), last: trimmed.slice(idx + 1) };
  }

  function openCreate() {
    tutorManagementApi.clearRevealed();
    showCreate = true;
  }

  async function sendLogin(memberId: number) {
    const res = await tutorManagementApi.sendLogin(memberId);
    if (res) showReveal = true;
  }

  function toggleStatus(row: TutorMgmtRow) {
    tutorManagementApi.setStatus(row.memberId, row.status === 'DEACTIVATED' ? 'ACTIVE' : 'DEACTIVATED');
  }

  function exportCsv() {
    const headers = ['First name', 'Last name', 'Email', 'Caseloads', 'Learners', 'Status'];
    const data = filtered.map((r) => {
      const { first, last } = splitName(r.name);
      return [
        first,
        last,
        r.email ?? '',
        r.courses.map((c) => c.title).join('; '),
        r.learnerCount,
        r.status === 'DEACTIVATED' ? 'Suspended' : 'Active'
      ];
    });
    downloadCsv(`tutors-${new Date().toISOString().slice(0, 10)}`, headers, data);
  }
</script>

<svelte:head><title>Tutor Management</title></svelte:head>

<Page.Root class="w-full">
  <Page.Header>
    <Page.HeaderContent>
      <Page.Title>Tutor Management</Page.Title>
      <Page.Subtitle>Manage all tutors · {$currentOrg.name}</Page.Subtitle>
    </Page.HeaderContent>
    <Page.Action>
      <Button onclick={openCreate}>
        <PlusIcon class="size-4" /> New Tutor
      </Button>
    </Page.Action>
  </Page.Header>

  <Page.Body>
    {#snippet child()}
      <div class="bg-card rounded-xl border p-4">
        <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex items-center gap-2">
            <h2 class="text-lg font-semibold tracking-tight">Tutor Accounts</h2>
            <Badge variant="secondary" class="tabular-nums">{count}</Badge>
          </div>
          <div class="flex items-center gap-2">
            <div class="relative flex-1 sm:w-64 sm:flex-none">
              <SearchIcon
                class="ui:text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
              />
              <Input bind:value={search} placeholder="Name or email…" class="ui:pl-9" autocomplete="off" />
            </div>
            <Button variant="outline" size="sm" onclick={exportCsv} disabled={filtered.length === 0}>
              <DownloadIcon class="size-4" /> Export CSV
            </Button>
          </div>
        </div>

        <div class="overflow-x-auto rounded-md border">
          <Table.Root>
            <Table.Header>
              <Table.Row>
                <Table.Head>First name</Table.Head>
                <Table.Head>Last name</Table.Head>
                <Table.Head>Email</Table.Head>
                <Table.Head>Courses</Table.Head>
                <Table.Head class="text-right">Learners</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head class="text-right">Actions</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#if loading}
                <Table.Row>
                  <Table.Cell colspan={7} class="ui:text-muted-foreground py-10 text-center text-sm"
                    >Loading…</Table.Cell
                  >
                </Table.Row>
              {:else if filtered.length === 0}
                <Table.Row>
                  <Table.Cell colspan={7} class="py-10 text-center">
                    <UsersIcon class="ui:text-muted-foreground mx-auto mb-2 size-6" />
                    <p class="text-sm font-medium">No tutors found</p>
                    <p class="ui:text-muted-foreground mt-1 text-xs">
                      {rows.length === 0 ? 'No tutors yet — create one to get started.' : 'Try a different search.'}
                    </p>
                  </Table.Cell>
                </Table.Row>
              {:else}
                {#each filtered as row (row.memberId)}
                  {@const parts = splitName(row.name)}
                  <Table.Row>
                    <Table.Cell class="font-medium [overflow-wrap:anywhere] whitespace-normal!"
                      >{parts.first}</Table.Cell
                    >
                    <Table.Cell class="whitespace-nowrap">{parts.last}</Table.Cell>
                    <Table.Cell class="ui:text-muted-foreground [overflow-wrap:anywhere] whitespace-normal!"
                      >{row.email ?? ''}</Table.Cell
                    >
                    <Table.Cell>
                      {#if row.courses.length === 0}
                        <span class="ui:text-muted-foreground">—</span>
                      {:else}
                        <div class="flex flex-wrap gap-1.5">
                          {#each row.courses as c (c.courseId)}
                            <Badge variant="outline">{c.title}</Badge>
                          {/each}
                        </div>
                      {/if}
                    </Table.Cell>
                    <Table.Cell class="text-right tabular-nums">{row.learnerCount}</Table.Cell>
                    <Table.Cell>
                      {#if row.status === 'DEACTIVATED'}
                        <Badge variant="destructive">Suspended</Badge>
                      {:else}
                        <Badge variant="secondary" class="text-emerald-600 dark:text-emerald-400">Active</Badge>
                      {/if}
                    </Table.Cell>
                    <Table.Cell class="text-right whitespace-normal!">
                      <div class="ml-auto flex w-[17.5rem] flex-wrap items-center justify-end gap-1">
                        <Button variant="outline" size="sm" onclick={() => openCourses(row)}>
                          <BookIcon class="size-4" /> Courses
                        </Button>
                        <Button variant="outline" size="sm" onclick={() => openProgrammes(row)}>
                          <GraduationCapIcon class="size-4" /> Apprenticeships
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={row.learnerCount === 0}
                          onclick={() => openMove(row)}
                        >
                          <ArrowLeftRightIcon class="size-4" /> Move learners
                        </Button>
                        <Button variant="outline" size="sm" onclick={() => openEdit(row)}>
                          <PencilIcon class="size-4" /> Edit details
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={tutorManagementApi.busyMemberId === row.memberId}
                          onclick={() => loginAsMember(row.memberId)}
                        >
                          <LogInIcon class="size-4" /> Login As
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          loading={tutorManagementApi.busyMemberId === row.memberId}
                          disabled={tutorManagementApi.busyMemberId === row.memberId}
                          onclick={() => sendLogin(row.memberId)}
                        >
                          <KeyIcon class="size-4" /> Reset Password
                        </Button>
                        <Button
                          variant={row.status === 'DEACTIVATED' ? 'default' : 'ghost'}
                          size="sm"
                          disabled={tutorManagementApi.busyMemberId === row.memberId}
                          onclick={() => toggleStatus(row)}
                        >
                          {row.status === 'DEACTIVATED' ? 'Reactivate' : 'Suspend'}
                        </Button>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              {/if}
            </Table.Body>
          </Table.Root>
        </div>
      </div>
    {/snippet}
  </Page.Body>
</Page.Root>

<CreateTutorDialog bind:open={showCreate} />
<ResetPasswordDialog bind:open={showReveal} />
<MoveLearnersDialog
  bind:open={showMove}
  tutorId={moveRow?.userId ?? null}
  tutorName={moveRow?.name ?? 'this tutor'}
  onDone={() => tutorManagementApi.load()}
/>
<EditDetailsDialog
  bind:open={showEdit}
  memberId={editRow?.memberId ?? null}
  name={editRow?.name ?? ''}
  email={editRow?.email ?? ''}
  isLearner={false}
  onDone={() => tutorManagementApi.load()}
/>
<ManageCoursesDialog bind:open={showCourses} memberId={coursesMemberId} tutorName={coursesTutorName} />
<ManageProgrammesDialog bind:open={showProgrammes} tutorId={programmesTutorId} tutorName={programmesTutorName} />
