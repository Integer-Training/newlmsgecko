<script lang="ts">
  import * as Dialog from '@cio/ui/base/dialog';
  import * as Select from '@cio/ui/base/select';
  import { Button } from '@cio/ui/base/button';
  import { Checkbox } from '@cio/ui/base/checkbox';
  import { Input } from '@cio/ui/base/input';
  import { snackbar } from '$features/ui/snackbar/store';
  import RevealPanel from '$features/learner-management/components/reveal-panel.svelte';
  import { programmesApi } from '$features/apprenticeship/api/programmes.svelte';
  import { apprTutorsApi } from '$features/apprenticeship/api/tutors.svelte';
  import {
    apprTutorsAdminApi,
    type ApprTutorRow,
    type AssignableEnrolment
  } from '$features/apprenticeship/api/tutors-admin.svelte';
  import ProgrammeTypeChip from '$features/apprenticeship/components/shared/programme-type-chip.svelte';

  // Apprenticeships › Tutors › Add tutor. Three skippable steps: 1 Details (new account, or pick an existing tutor),
  // 2 Programmes (programme tutor), 3 Learners (named tutor of record). Email is off, so a new tutor's temporary
  // password is shown once (never logged) before moving on.

  interface Props {
    open: boolean;
    tutors: ApprTutorRow[];
    /** Open on this tutor (existing) at the Programmes step, e.g. from the row menu "Edit programmes". */
    preset?: { tutorId: string; step: 2 | 3 } | null;
    ondone?: () => void;
  }
  let { open = $bindable(), tutors, preset = null, ondone }: Props = $props();

  type Mode = 'new' | 'existing';
  let step = $state<1 | 2 | 3 | 4>(1);
  let mode = $state<Mode>('new');
  let firstName = $state('');
  let lastName = $state('');
  let email = $state('');
  let existingId = $state('');
  let busy = $state(false);
  let error = $state('');
  let created = $state<{ userId: string; name: string; password: string } | null>(null);
  let tutorId = $state('');
  let tutorName = $state('');
  let selectedProgrammes = $state<string[]>([]);
  let assignable = $state<AssignableEnrolment[] | null>(null);
  let selectedEnrolments = $state<string[]>([]);
  let search = $state('');
  let assignedCount = $state(0);
  let failedCount = $state(0);
  let failedNames = $state<string[]>([]);
  // The temporary password is shown once: the dialog cannot be dismissed until it has been copied.
  let ack = $state(false);
  let doneNotified = false;
  let changedProgrammes = $state(false);

  const locked = $derived(!!created && step === 1 && !ack);
  const activeProgrammes = $derived((programmesApi.programmes ?? []).filter((p) => p.status === 'ACTIVE'));
  const STEPS = ['Details', 'Programmes', 'Learners'];
  const existingLabel = $derived(tutors.find((t) => t.id === existingId)?.name || 'Select a tutor');
  const canCreate = $derived(!!firstName.trim() && !!lastName.trim() && !!email.trim() && !busy);
  const visible = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return (assignable ?? []).filter((r) => !q || `${r.learnerName} ${r.programmeTitle}`.toLowerCase().includes(q));
  });

  let initialised = $state(false);
  $effect(() => {
    if (open && !initialised) {
      initialised = true;
      reset();
      if (!programmesApi.programmes) void programmesApi.load('ALL', 'ALL');
      if (preset) {
        const t = tutors.find((x) => x.id === preset.tutorId);
        if (t) {
          mode = 'existing';
          existingId = t.id;
          useTutor(
            t.id,
            t.name,
            t.programmes.map((p) => p.id)
          );
          if (preset.step === 3) void goLearners();
          else step = 2;
        }
      }
    }
    if (!open) initialised = false;
  });

  function reset() {
    step = 1;
    mode = 'new';
    firstName = lastName = email = existingId = search = error = tutorId = tutorName = '';
    busy = false;
    created = null;
    selectedProgrammes = [];
    assignable = null;
    selectedEnrolments = [];
    assignedCount = failedCount = 0;
    failedNames = [];
    ack = false;
    doneNotified = false;
    changedProgrammes = false;
  }

  function useTutor(id: string, name: string, programmeIds: string[]) {
    tutorId = id;
    tutorName = name;
    selectedProgrammes = [...programmeIds];
  }

  async function createAccount() {
    if (!canCreate) return;
    busy = true;
    error = '';
    const res = await apprTutorsAdminApi.createTutor({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim()
    });
    busy = false;
    if (!res.ok) {
      error = res.error;
      return;
    }
    created = { userId: res.data.userId, name: res.data.name, password: res.data.temporaryPassword };
    useTutor(res.data.userId, res.data.name, []);
    changedProgrammes = true;
  }

  function continueExisting() {
    const t = tutors.find((x) => x.id === existingId);
    if (!t) return;
    useTutor(
      t.id,
      t.name,
      t.programmes.map((p) => p.id)
    );
    step = 2;
  }

  function toggleProgramme(id: string, checked: boolean) {
    selectedProgrammes = checked
      ? [...new Set([...selectedProgrammes, id])]
      : selectedProgrammes.filter((x) => x !== id);
  }

  async function saveProgrammes() {
    busy = true;
    error = '';
    const res = await apprTutorsApi.setTutorProgrammes(tutorId, selectedProgrammes);
    busy = false;
    if (!res.ok) {
      error = res.error;
      return;
    }
    changedProgrammes = true;
    await goLearners();
  }

  async function goLearners() {
    step = 3;
    assignable = null;
    selectedEnrolments = [];
    if (selectedProgrammes.length === 0) {
      assignable = [];
      return;
    }
    const res = await apprTutorsAdminApi.assignableLearners(selectedProgrammes);
    if (res.ok) assignable = res.data;
    else {
      assignable = [];
      error = res.error;
    }
  }

  function toggleEnrolment(id: string, checked: boolean) {
    selectedEnrolments = checked
      ? [...new Set([...selectedEnrolments, id])]
      : selectedEnrolments.filter((x) => x !== id);
  }

  async function assign() {
    busy = true;
    error = '';
    assignedCount = failedCount = 0; // per run
    failedNames = [];
    for (const id of selectedEnrolments) {
      const res = await apprTutorsApi.addNamed(id, tutorId);
      if (res.ok) assignedCount += 1;
      else {
        failedCount += 1;
        const r = (assignable ?? []).find((x) => x.enrolmentId === id);
        failedNames = [...failedNames, r?.learnerName ?? 'Unknown apprentice'];
      }
    }
    busy = false;
    if (assignedCount > 0) changedProgrammes = true;
    if (failedCount > 0) snackbar.error(`${failedCount} learner${failedCount === 1 ? '' : 's'} could not be assigned`);
    step = 4;
  }

  // Refresh the Tutors list once when anything changed, whichever way the dialog closes.
  function notifyDone() {
    if (changedProgrammes && !doneNotified) {
      doneNotified = true;
      ondone?.();
    }
  }

  function close() {
    if (locked) return;
    notifyDone();
    open = false;
  }

  function onOpenChange(next: boolean) {
    if (!next) notifyDone();
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Content
    class="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
    showCloseButton={!locked}
    onEscapeKeydown={(e) => locked && e.preventDefault()}
    onInteractOutside={(e) => locked && e.preventDefault()}
  >
    <Dialog.Header>
      <Dialog.Title>{step === 4 ? 'Tutor set up' : 'Add tutor'}</Dialog.Title>
      <Dialog.Description>
        {#if step < 4}Step {step} of 3 · {STEPS[step - 1]}{:else}Here is what was set up.{/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if step < 4}
      <ol class="flex gap-1.5" aria-label="Progress">
        {#each STEPS as s, i (s)}
          <li
            class="h-1.5 flex-1 rounded-full {i + 1 <= step ? 'bg-(--primary)' : 'bg-(--muted)'}"
            aria-current={i + 1 === step ? 'step' : undefined}
          >
            <span class="sr-only">{s}</span>
          </li>
        {/each}
      </ol>
    {/if}

    {#if error}
      <p class="text-sm text-red-600" role="alert">{error}</p>
    {/if}

    {#if step === 1}
      {#if created}
        <RevealPanel subject="Tutor" name={created.name} password={created.password} />
        <p class="text-xs text-(--muted-foreground)">
          Email is off, so share this password with the tutor yourself. It is shown only once.
        </p>
        <label class="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={ack} onCheckedChange={(v) => (ack = v === true)} />
          I've copied the password
        </label>
        <Dialog.Footer class="mt-2">
          <Button onclick={() => (step = 2)} disabled={!ack}>Continue to programmes</Button>
        </Dialog.Footer>
      {:else}
        <div class="inline-flex w-fit rounded-md border p-0.5" role="group" aria-label="Tutor">
          {#each [['new', 'New tutor'], ['existing', 'Existing tutor']] as [value, label] (value)}
            <button
              type="button"
              aria-pressed={mode === value}
              class="rounded px-3 py-1.5 text-sm font-medium {mode === value
                ? 'bg-(--primary) text-(--primary-foreground)'
                : 'text-(--muted-foreground) hover:bg-(--muted)'}"
              onclick={() => (mode = value as Mode)}>{label}</button
            >
          {/each}
        </div>

        {#if mode === 'new'}
          <div class="flex flex-col gap-3">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div class="space-y-1">
                <label for="at-first" class="text-sm font-medium">First name</label>
                <Input id="at-first" bind:value={firstName} placeholder="Jane" maxlength={100} />
              </div>
              <div class="space-y-1">
                <label for="at-last" class="text-sm font-medium">Last name</label>
                <Input id="at-last" bind:value={lastName} placeholder="Doe" maxlength={100} />
              </div>
            </div>
            <div class="space-y-1">
              <label for="at-email" class="text-sm font-medium">Email</label>
              <Input id="at-email" type="email" bind:value={email} placeholder="jane@example.com" autocomplete="off" />
            </div>
          </div>
          <Dialog.Footer class="mt-2">
            <Button variant="outline" onclick={close}>Cancel</Button>
            <Button onclick={createAccount} loading={busy} disabled={!canCreate}>Create tutor</Button>
          </Dialog.Footer>
        {:else}
          <div class="space-y-1">
            <label for="at-existing" class="text-sm font-medium">Tutor</label>
            <Select.Root type="single" bind:value={existingId}>
              <Select.Trigger id="at-existing" class="ui:w-full">{existingLabel}</Select.Trigger>
              <Select.Content>
                {#each tutors as t (t.id)}
                  <Select.Item value={t.id}>{t.name || t.email}</Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
            {#if tutors.length === 0}
              <p class="text-xs text-(--muted-foreground)">There are no tutors yet. Create a new one.</p>
            {/if}
          </div>
          <Dialog.Footer class="mt-2">
            <Button variant="outline" onclick={close}>Cancel</Button>
            <Button onclick={continueExisting} disabled={!existingId}>Next</Button>
          </Dialog.Footer>
        {/if}
      {/if}
    {:else if step === 2}
      <p class="text-sm">
        Programmes <strong>{tutorName}</strong> teaches. They can see and mark every apprentice on a ticked programme.
      </p>
      {#if !programmesApi.programmes}
        <p class="py-4 text-center text-sm text-(--muted-foreground)">Loading…</p>
      {:else if activeProgrammes.length === 0}
        <p class="text-sm text-(--muted-foreground)">No active programmes yet.</p>
      {:else}
        <div class="max-h-60 divide-y overflow-y-auto rounded-md border" role="group" aria-label="Programmes">
          {#each activeProgrammes as p (p.id)}
            <label class="hover:bg-muted/50 flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
              <Checkbox
                disabled={busy}
                checked={selectedProgrammes.includes(p.id)}
                onCheckedChange={(v) => toggleProgramme(p.id, v === true)}
              />
              <ProgrammeTypeChip type={p.type} />
              <span class="min-w-0 break-words">{p.title}</span>
            </label>
          {/each}
        </div>
      {/if}
      <Dialog.Footer class="mt-2">
        <Button variant="outline" onclick={goLearners} disabled={busy}>Skip</Button>
        <Button onclick={saveProgrammes} loading={busy} disabled={!programmesApi.programmes}>Save and continue</Button>
      </Dialog.Footer>
    {:else if step === 3}
      <p class="text-sm">
        Make <strong>{tutorName}</strong> the named tutor (alerts and review sign-off) of these apprentices.
      </p>
      {#if assignable === null}
        <p class="py-4 text-center text-sm text-(--muted-foreground)">Loading…</p>
      {:else if assignable.length === 0}
        <p class="text-sm text-(--muted-foreground)">
          {selectedProgrammes.length === 0
            ? 'Choose programmes in the previous step to see their apprentices.'
            : 'There are no active apprentices on the chosen programmes.'}
        </p>
      {:else}
        <Input bind:value={search} placeholder="Search apprentices" aria-label="Search apprentices" />
        <div class="max-h-60 divide-y overflow-y-auto rounded-md border" role="group" aria-label="Apprentices">
          {#each visible as r (r.enrolmentId)}
            <label class="hover:bg-muted/50 flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
              <Checkbox
                disabled={busy}
                checked={selectedEnrolments.includes(r.enrolmentId)}
                onCheckedChange={(v) => toggleEnrolment(r.enrolmentId, v === true)}
              />
              <span class="min-w-0 flex-1 break-words">
                {r.learnerName}
                <span class="block text-xs text-(--muted-foreground)">{r.programmeTitle}</span>
              </span>
              <span
                class="shrink-0 text-xs {r.hasNamedTutor
                  ? 'text-(--muted-foreground)'
                  : 'text-amber-700 dark:text-amber-300'}"
              >
                {r.hasNamedTutor ? 'Has another named tutor' : 'No named tutor'}
              </span>
            </label>
          {:else}
            <p class="px-3 py-4 text-center text-sm text-(--muted-foreground)">No apprentices match.</p>
          {/each}
        </div>
      {/if}
      <Dialog.Footer class="mt-2">
        <Button variant="outline" onclick={() => (step = 4)} disabled={busy}>Skip</Button>
        <Button onclick={assign} loading={busy} disabled={selectedEnrolments.length === 0}>
          Assign {selectedEnrolments.length || ''} apprentice{selectedEnrolments.length === 1 ? '' : 's'}
        </Button>
      </Dialog.Footer>
    {:else}
      <ul class="space-y-1.5 text-sm">
        <li><strong>{tutorName}</strong>{created ? ' (new account)' : ''}</li>
        <li>{selectedProgrammes.length} programme{selectedProgrammes.length === 1 ? '' : 's'}</li>
        <li>
          {assignedCount} apprentice{assignedCount === 1 ? '' : 's'} assigned as named tutor{failedCount > 0
            ? `, ${failedCount} failed`
            : ''}
        </li>
      </ul>
      {#if failedNames.length > 0}
        <p class="text-sm text-red-600" role="alert">Could not assign: {failedNames.join(', ')}</p>
      {/if}
      <Dialog.Footer class="mt-2">
        <Button onclick={close}>Done</Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
