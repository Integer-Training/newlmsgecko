<script lang="ts">
  import * as Dialog from '@cio/ui/base/dialog';
  import * as Select from '@cio/ui/base/select';
  import { Button } from '@cio/ui/base/button';
  import { Input } from '@cio/ui/base/input';
  import { learnerManagementApi } from '$features/learner-management/api/learner-management.svelte';
  import RevealPanel from './reveal-panel.svelte';
  import AddTutorToCourseDialog from './add-tutor-to-course-dialog.svelte';
  import { enrolmentsApi } from '$features/apprenticeship/api/enrolments.svelte';
  import type { LearnerCheckResult } from '$features/apprenticeship/api/overview.types';

  // Create-learner dialog. First/last name + email + at least one course-with-tutor row are REQUIRED — a learner
  // is always enrolled in a course and assigned a tutor for it. On success the dialog switches to a reveal panel
  // showing the temporary password.

  interface Props {
    open: boolean;
  }

  interface Row {
    key: number;
    courseId: string;
    tutorId: string;
  }

  const MAX_ROWS = 20;

  let { open = $bindable() }: Props = $props();

  let firstName = $state('');
  let lastName = $state('');
  let email = $state('');
  // One row per course, each with its own tutor (at least one row).
  let rows = $state<Row[]>([{ key: 0, courseId: '', tutorId: '' }]);
  let nextKey = 1;
  let createError = $state('');
  // Tutors added to a course's team from this dialog (merged over the server's teamTutorIds).
  let addedTeam = $state<Record<string, string[]>>({});
  let addTutorRowKey = $state<number | null>(null);
  let showAddTutor = $state(false);
  const ADD = '__add_tutor__';

  // Phase 6: when the email already has an account, look up (admin-only, after the 409) whether that person is an
  // apprentice. Both choices are non-blocking: warn only, or use a different email for a separate profile.
  let conflictCheck = $state<LearnerCheckResult | null>(null);
  let keepAccountNote = $state(false);

  $effect(() => {
    if (!learnerManagementApi.emailConflict) {
      conflictCheck = null;
      keepAccountNote = false;
      return;
    }
    const addr = email.trim();
    enrolmentsApi.learnerCheck({ email: addr }).then((res) => {
      if (res.ok && learnerManagementApi.emailConflict && addr === email.trim()) conflictCheck = res.data;
    });
  });

  function useDifferentEmail() {
    email = '';
    learnerManagementApi.clearConflict();
    document.getElementById('nl-email')?.focus();
  }

  const hasCourses = $derived(learnerManagementApi.options.courses.length > 0);
  const hasTutors = $derived(learnerManagementApi.options.tutors.length > 0);

  const rowsValid = $derived(
    rows.length > 0 &&
      rows.every((r) => !!r.courseId && !!r.tutorId) &&
      new Set(rows.map((r) => r.courseId)).size === rows.length
  );
  const canSubmit = $derived(
    !!firstName.trim() && !!lastName.trim() && !!email.trim() && rowsValid && !learnerManagementApi.creating
  );

  const courseLabel = (id: string) =>
    id ? (learnerManagementApi.options.courses.find((c) => c.courseId === id)?.title ?? 'Course') : 'Select a course';
  const tutorLabel = (id: string) =>
    id ? (learnerManagementApi.options.tutors.find((t) => t.id === id)?.name ?? 'Tutor') : 'Select a tutor';

  function teamFor(courseId: string) {
    const base = learnerManagementApi.options.courses.find((c) => c.courseId === courseId)?.teamTutorIds ?? [];
    const ids = new Set([...base, ...(addedTeam[courseId] ?? [])]);
    return learnerManagementApi.options.tutors.filter((t) => ids.has(t.id));
  }
  const addTutorRow = $derived(rows.find((r) => r.key === addTutorRowKey) ?? null);
  function openAddTutor(rowKey: number) {
    addTutorRowKey = rowKey;
    showAddTutor = true;
  }
  // Same tutor pre-selected: a new row takes the FIRST row's tutor when they're on the chosen course's team.
  function onCourseChange(row: Row, courseId: string) {
    row.courseId = courseId;
    if (row.tutorId && teamFor(courseId).some((t) => t.id === row.tutorId)) return;
    const first = rows[0];
    row.tutorId =
      first && first.key !== row.key && teamFor(courseId).some((t) => t.id === first.tutorId) ? first.tutorId : '';
  }
  // The first row's tutor, offered for adding when the row's course team doesn't include them.
  function suggestedFor(row: Row) {
    const first = rows[0];
    if (!first || first.key === row.key || !row.courseId || row.tutorId || !first.tutorId) return null;
    return learnerManagementApi.options.tutors.find((t) => t.id === first.tutorId) ?? null;
  }
  async function addSuggested(row: Row) {
    const t = suggestedFor(row);
    if (!t) return;
    const res = await learnerManagementApi.addTutorToCourse(row.courseId, t.id);
    if (!res.ok) {
      createError = res.message;
      return;
    }
    createError = '';
    addedTeam = { ...addedTeam, [row.courseId]: res.data.map((x) => x.tutorId) };
    row.tutorId = t.id;
  }
  function onTutorChange(row: Row, v: string) {
    if (v === ADD) openAddTutor(row.key);
    else row.tutorId = v;
  }
  function onTutorAdded(courseId: string, team: { tutorId: string }[], tutorId: string) {
    addedTeam = { ...addedTeam, [courseId]: team.map((t) => t.tutorId) };
    const row = rows.find((r) => r.key === addTutorRowKey);
    if (row) row.tutorId = tutorId;
  }

  // A course can only be picked once.
  function coursesFor(rowKey: number) {
    const taken = new Set(rows.filter((r) => r.key !== rowKey).map((r) => r.courseId));
    return learnerManagementApi.options.courses.filter((c) => !taken.has(c.courseId));
  }

  function addRow() {
    if (rows.length >= MAX_ROWS) return;
    rows = [...rows, { key: nextKey++, courseId: '', tutorId: '' }];
  }
  function removeRow(key: number) {
    if (rows.length > 1) rows = rows.filter((r) => r.key !== key);
  }

  function resetForm() {
    firstName = '';
    lastName = '';
    email = '';
    rows = [{ key: nextKey++, courseId: '', tutorId: '' }];
    createError = '';
    addedTeam = {};
    keepAccountNote = false;
    learnerManagementApi.clearConflict();
  }

  async function submit() {
    if (!canSubmit) return;
    createError = '';
    await learnerManagementApi.createLearner({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
      enrolments: rows.map((r) => ({ courseId: r.courseId, tutorId: r.tutorId }))
    });
  }

  function done() {
    open = false;
  }

  // When the dialog closes (via Done, overlay, or escape) clear the reveal + form so the next open starts fresh.
  function onOpenChange(next: boolean) {
    if (!next) {
      learnerManagementApi.clearRevealed();
      resetForm();
    }
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Content class="max-h-[90vh] w-full overflow-y-auto sm:max-w-md [&>*]:min-w-0">
    {#if learnerManagementApi.revealed}
      <Dialog.Header>
        <Dialog.Title>Learner created</Dialog.Title>
      </Dialog.Header>

      <RevealPanel name={learnerManagementApi.revealed.name} password={learnerManagementApi.revealed.password} />

      <Dialog.Footer class="mt-4">
        <Button onclick={done}>Done</Button>
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title>New learner</Dialog.Title>
        <Dialog.Description>Create a learner account and reveal a temporary password.</Dialog.Description>
      </Dialog.Header>

      <div class="flex flex-col gap-3">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="space-y-1">
            <label for="nl-first" class="text-sm font-medium">First name</label>
            <Input id="nl-first" bind:value={firstName} placeholder="Jane" maxlength={100} />
          </div>
          <div class="space-y-1">
            <label for="nl-last" class="text-sm font-medium">Last name</label>
            <Input id="nl-last" bind:value={lastName} placeholder="Doe" maxlength={100} />
          </div>
        </div>

        <div class="space-y-1">
          <label for="nl-email" class="text-sm font-medium">Email</label>
          <Input
            id="nl-email"
            type="email"
            bind:value={email}
            placeholder="jane@example.com"
            autocomplete="off"
            oninput={() => learnerManagementApi.clearConflict()}
          />
        </div>

        {#if learnerManagementApi.emailConflict}
          <div
            class="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
            aria-live="polite"
          >
            <p>A person with this email already has an account.</p>
            {#if conflictCheck && conflictCheck.apprenticeship.length > 0}
              <p>
                Already an apprentice on
                <strong>{[...new Set(conflictCheck.apprenticeship.map((a) => a.programmeTitle))].join(', ')}</strong>.
                Apprenticeship records are kept separate from their courses.
              </p>
            {/if}
            {#if keepAccountNote}
              <p>
                To enrol this existing account on a course, open the course and add them from its People tab. No new
                account has been created.
              </p>
            {/if}
            <div class="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onclick={() => (keepAccountNote = true)}>
                Continue with this account
              </Button>
              <Button type="button" size="sm" variant="outline" onclick={useDifferentEmail}>
                Use a different email for a separate profile
              </Button>
            </div>
          </div>
        {/if}

        <div class="space-y-2">
          <span class="text-sm font-medium">Courses and tutors <span class="text-red-500">*</span></span>
          {#each rows as row, i (row.key)}
            <div class="space-y-2 rounded-md border p-3">
              <div class="space-y-1">
                <label for={`nl-course-${row.key}`} class="ui:text-muted-foreground text-xs font-medium">Course</label>
                <Select.Root type="single" value={row.courseId} onValueChange={(v) => onCourseChange(row, v)}>
                  <Select.Trigger id={`nl-course-${row.key}`} class="ui:w-full">
                    {courseLabel(row.courseId)}
                  </Select.Trigger>
                  <Select.Content>
                    {#each coursesFor(row.key) as course (course.courseId)}
                      <Select.Item value={course.courseId}>{course.title ?? 'Untitled course'}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              </div>
              <div class="space-y-1">
                <label for={`nl-tutor-${row.key}`} class="ui:text-muted-foreground text-xs font-medium"
                  >Tutor for this course</label
                >
                <Select.Root
                  type="single"
                  value={row.tutorId}
                  onValueChange={(v) => onTutorChange(row, v)}
                  disabled={!row.courseId}
                >
                  <Select.Trigger id={`nl-tutor-${row.key}`} class="ui:w-full">
                    {tutorLabel(row.tutorId)}
                  </Select.Trigger>
                  <Select.Content>
                    {#each teamFor(row.courseId) as tutor (tutor.id)}
                      <Select.Item value={tutor.id}>{tutor.name ?? tutor.email ?? 'Tutor'}</Select.Item>
                    {/each}
                    <Select.Item value={ADD}>Add a tutor to this course…</Select.Item>
                  </Select.Content>
                </Select.Root>
                {#if suggestedFor(row)}
                  <p class="text-xs text-amber-600 dark:text-amber-400">
                    {suggestedFor(row)?.name || 'The current tutor'} isn't in this course's team.
                    <button type="button" class="underline" onclick={() => addSuggested(row)}
                      >Add them to this course</button
                    >
                  </p>
                {:else if row.courseId && teamFor(row.courseId).length === 0}
                  <p class="text-xs text-amber-600 dark:text-amber-400">
                    No tutors in this course's team yet —
                    <button type="button" class="underline" onclick={() => openAddTutor(row.key)}
                      >Add a tutor to this course</button
                    >
                  </p>
                {/if}
              </div>
              {#if rows.length > 1}
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => removeRow(row.key)}
                  aria-label={`Remove course ${i + 1}`}
                >
                  Remove course
                </Button>
              {/if}
            </div>
          {/each}
          <Button variant="outline" size="sm" onclick={addRow} disabled={rows.length >= MAX_ROWS}>
            Add another course
          </Button>
          {#if !hasCourses}
            <p class="text-xs text-red-500">Create a published course first — a learner must be enrolled in one.</p>
          {/if}
          {#if !hasTutors}
            <p class="text-xs text-red-500">Create a tutor first — a learner must be assigned to one.</p>
          {/if}
          {#if createError}
            <p class="text-sm text-red-600" role="alert">{createError}</p>
          {/if}
        </div>
      </div>

      <Dialog.Footer class="mt-4">
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button onclick={submit} loading={learnerManagementApi.creating} disabled={!canSubmit}>Create learner</Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<AddTutorToCourseDialog
  bind:open={showAddTutor}
  courseId={addTutorRow?.courseId || null}
  courseTitle={addTutorRow ? courseLabel(addTutorRow.courseId) : ''}
  onAdded={onTutorAdded}
/>
