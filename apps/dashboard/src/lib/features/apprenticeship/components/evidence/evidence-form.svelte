<script lang="ts">
  import CharCount from '../shared/char-count.svelte';
  import { isOrgTeamMember } from '$lib/utils/store/org';
  import { onMount } from 'svelte';
  import { Button } from '@cio/ui/base/button';
  import { Input } from '@cio/ui/base/input';
  import { Switch } from '@cio/ui/base/switch';
  import { Textarea } from '@cio/ui/base/textarea';
  import * as Select from '@cio/ui/base/select';
  import FileIcon from '@lucide/svelte/icons/file';
  import UploadIcon from '@lucide/svelte/icons/upload';
  import XIcon from '@lucide/svelte/icons/x';
  import {
    APPR_EVIDENCE_DETAILS_MAX,
    APPR_EVIDENCE_TITLE_MAX,
    APPR_NOTE_MAX
  } from '@cio/utils/constants/apprenticeship';
  import { snackbar } from '$features/ui/snackbar/store';
  import BookOpenIcon from '@lucide/svelte/icons/book-open';
  import type { TaskItem } from '../../api/tasks.svelte';
  import type { SheetResource } from '../../stores/portfolio.svelte';
  import {
    evidenceApi,
    type EvidenceDetail,
    type EvidenceFile,
    type PickerQualification
  } from '../../api/evidence.svelte';
  import CriteriaPicker from './criteria-picker.svelte';
  import { fmtBytes } from '../shared/format';

  // Add / edit one piece of evidence. Files upload as soon as they are chosen (presign → PUT) and are attached on
  // save. Staff can pick the starting status (Submitted / Passed) when adding. Buttons disable while saving and the
  // API's message is shown inline.

  interface Props {
    /** Set when editing an existing piece. */
    initial?: EvidenceDetail | null;
    enrolmentId: string | null;
    tree: PickerQualification[];
    metIds?: Set<string> | null;
    preCriteria?: string[];
    /** This learner's tasks, so a new piece of evidence can answer one; `preTaskId` opens it pre-filled from that task. */
    tasks?: TaskItem[];
    preTaskId?: string | null;
    /** A workbook being completed: prefills title and type and links the evidence to it (resourceId). */
    preResource?: SheetResource | null;
    onSaved: () => void;
    onCancel: () => void;
  }
  let {
    initial = null,
    enrolmentId,
    tree,
    metIds = null,
    preCriteria = [],
    tasks = [],
    preTaskId = null,
    preResource = null,
    onSaved,
    onCancel
  }: Props = $props();

  const ev = initial?.evidence;
  // svelte-ignore state_referenced_locally
  const preTask = !initial && preTaskId ? (tasks.find((t) => t.id === preTaskId) ?? null) : null;
  let taskId = $state<string>(preTask?.id ?? '');
  // The workbook this evidence completes (from the workbook being uploaded, or kept as-is when editing).
  // svelte-ignore state_referenced_locally
  const resourceId = ev?.resourceId ?? (!initial ? (preResource?.id ?? null) : null);
  // svelte-ignore state_referenced_locally
  const resourceTitle = ev?.resourceTitle ?? preResource?.title ?? null;
  let title = $state(
    ev?.title ??
      (!initial && preResource ? preResource.title.trim().slice(0, APPR_EVIDENCE_TITLE_MAX) : null) ??
      preTask?.title ??
      ''
  );
  let details = $state(ev?.details ?? '');
  let hours = $state(ev ? String(Math.floor(ev.minutes / 60)) : '0');
  let mins = $state(ev ? String(ev.minutes % 60) : '0');
  let includeOtj = $state(ev?.includeOtj ?? false);
  let typeKey = $state(ev?.typeKey ?? preResource?.typeKey ?? preTask?.typeKey ?? '');
  let criterionIds = $state<string[]>(
    initial ? initial.criteria.flatMap((q) => q.units.flatMap((u) => u.criteria.map((c) => c.id))) : [...preCriteria]
  );
  let files = $state<EvidenceFile[]>(ev?.files ? [...ev.files] : []);
  let status = $state<'SUBMITTED' | 'ACCEPTED'>('SUBMITTED');
  let note = $state('');
  let saving = $state(false);
  let uploading = $state(false);
  let error = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);
  // The id files are presigned for: the existing id when editing, else the first presign's server-issued id.
  let uploadEvidenceId = $state<string | undefined>(ev?.id);

  onMount(() => {
    evidenceApi.loadTypes();
  });

  const activeTypes = $derived(evidenceApi.types.filter((t) => t.active || t.key === typeKey));
  const minutes = $derived(
    Math.max(0, Math.floor(Number(hours) || 0)) * 60 + Math.max(0, Math.floor(Number(mins) || 0))
  );
  // Tasks this evidence can answer: the ones not yet complete.
  const taskOptions = $derived(tasks.filter((t) => t.status !== 'COMPLETE'));
  const taskLabel = $derived(tasks.find((t) => t.id === taskId)?.title ?? 'No task');
  const linkedTaskTitle = $derived(ev?.taskId ? (tasks.find((t) => t.id === ev.taskId)?.title ?? 'a task') : null);

  // Picking a task fills in what is still empty and adds its criteria to the ticked ones.
  function pickTask(id: string) {
    taskId = id;
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    if (!title.trim()) title = t.title;
    if (!typeKey) typeKey = t.typeKey;
    const extra = t.criteria.map((c) => c.id).filter((c) => !criterionIds.includes(c));
    if (extra.length > 0) criterionIds = [...criterionIds, ...extra];
  }

  // Criteria are optional for everyone (the tutor maps them when marking); only saving straight to Passed needs one.
  const needsCriteriaForPass = $derived(!initial && status === 'ACCEPTED' && criterionIds.length === 0);
  const canSave = $derived(!!title.trim() && !!typeKey && !needsCriteriaForPass && !saving && !uploading);

  async function onFilesPicked(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const picked = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (picked.length === 0 || !enrolmentId) return;
    uploading = true;
    error = null;
    const res = await evidenceApi.upload(enrolmentId, picked, uploadEvidenceId);
    uploading = false;
    if (!res.ok) {
      error = res.error;
      return;
    }
    uploadEvidenceId = res.data.evidenceId;
    files = [...files, ...res.data.files];
  }

  function removeFile(key: string) {
    files = files.filter((f) => f.key !== key);
  }

  async function save() {
    if (!canSave) return;
    saving = true;
    error = null;
    const fileBody = files.map((f) => ({ key: f.key, name: f.name, size: f.size, type: f.type }));
    const noteBody = note.trim() ? { body: note.trim(), kind: 'GENERAL' as const } : undefined;
    const fields = {
      title: title.trim(),
      details: details.trim(),
      typeKey,
      minutes,
      includeOtj,
      criterionIds,
      files: fileBody,
      ...(resourceId ? { resourceId } : {})
    };
    const res =
      initial && ev
        ? await evidenceApi.update(ev.id, { ...fields, ...(noteBody ? { note: noteBody } : {}) })
        : enrolmentId
          ? await evidenceApi.create(enrolmentId, {
              ...fields,
              status,
              ...(taskId ? { taskId } : {}),
              ...(uploadEvidenceId && files.length > 0 ? { evidenceId: uploadEvidenceId } : {}),
              ...(noteBody ? { note: noteBody } : {})
            })
          : null;
    saving = false;
    if (!res) {
      error = 'No learner is selected for this evidence.';
      return;
    }
    if (!res.ok) {
      error = res.error;
      return;
    }
    snackbar.success(initial ? 'Evidence updated' : 'Evidence added');
    onSaved();
  }
</script>

<form
  class="space-y-5 px-4 pb-6"
  onsubmit={(e) => {
    e.preventDefault();
    save();
  }}
>
  {#if resourceId}
    <div
      class="flex items-start gap-2 rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-500/10 dark:text-sky-200"
      role="note"
    >
      <BookOpenIcon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
      <p>
        {#if initial}
          Workbook: <strong>{resourceTitle ?? 'a workbook'}</strong>
        {:else}
          Completed workbook: <strong>{resourceTitle ?? 'a workbook'}</strong> — suggested criteria are pre-ticked, change
          as needed. Attach your completed file under Files.
        {/if}
      </p>
    </div>
  {/if}
  {#if initial && linkedTaskTitle}
    <p class="text-sm text-(--muted-foreground)">
      Answers task: <strong class="text-(--foreground)">{linkedTaskTitle}</strong>
    </p>
  {:else if !initial && taskOptions.length > 0}
    <div class="space-y-1">
      <span class="text-sm font-medium" id="ev-task-label">Task (optional)</span>
      <Select.Root type="single" value={taskId} onValueChange={pickTask}>
        <Select.Trigger class="ui:w-full" aria-labelledby="ev-task-label"
          ><p class="truncate">{taskLabel}</p></Select.Trigger
        >
        <Select.Content>
          <Select.Item value="">No task</Select.Item>
          {#each taskOptions as t (t.id)}
            <Select.Item value={t.id}>{t.title}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
      <p class="text-xs text-(--muted-foreground)">Answering a task fills in its title, type and criteria for you.</p>
    </div>
  {/if}
  <div class="space-y-1">
    <div class="flex items-baseline justify-between">
      <label for="ev-title" class="text-sm font-medium">Title <span class="text-red-500">*</span></label>
      <span class="text-xs text-(--muted-foreground)" aria-live="polite">{title.length}/{APPR_EVIDENCE_TITLE_MAX}</span>
    </div>
    <Input id="ev-title" bind:value={title} maxlength={APPR_EVIDENCE_TITLE_MAX} required />
  </div>

  <div class="space-y-1">
    <label for="ev-details" class="text-sm font-medium">Details</label>
    <Textarea id="ev-details" class="min-h-[96px]!" bind:value={details} maxlength={APPR_EVIDENCE_DETAILS_MAX} />
    <CharCount value={details} max={APPR_EVIDENCE_DETAILS_MAX} />
  </div>

  <div class="grid grid-cols-2 items-end gap-3 sm:grid-cols-4">
    <div class="space-y-1">
      <label for="ev-hours" class="text-sm font-medium">Time (hours)</label>
      <Input id="ev-hours" type="number" min="0" max="1600" bind:value={hours} />
    </div>
    <div class="space-y-1">
      <label for="ev-mins" class="text-sm font-medium">Minutes</label>
      <Input id="ev-mins" type="number" min="0" max="59" bind:value={mins} />
    </div>
    <label class="col-span-2 flex items-center gap-2 pb-2 text-sm">
      <Switch bind:checked={includeOtj} aria-label="Include in off-the-job hours" />
      Include in off-the-job hours
    </label>
  </div>

  <fieldset class="space-y-2">
    <legend class="text-sm font-medium">Type <span class="text-red-500">*</span></legend>
    <div class="flex flex-wrap gap-1.5">
      {#each activeTypes as t (t.key)}
        <button
          type="button"
          aria-pressed={typeKey === t.key}
          class="min-h-11 rounded-full border px-3 py-1 text-xs transition-colors {typeKey === t.key
            ? 'border-(--primary) bg-(--primary) text-(--primary-foreground)'
            : 'hover:bg-(--muted)'}"
          onclick={() => (typeKey = t.key)}
        >
          {t.label}
        </button>
      {/each}
      {#if activeTypes.length === 0}
        <p class="text-sm text-(--muted-foreground)">Loading types…</p>
      {/if}
    </div>
  </fieldset>

  <div class="space-y-1">
    <p class="text-sm font-medium" id="ev-crit-label">Criteria (optional)</p>
    <p class="text-xs text-(--muted-foreground)">Not sure? Leave blank — your tutor will map it.</p>
    <CriteriaPicker {tree} bind:selected={criterionIds} {metIds} clearable idPrefix="form-crit" />
  </div>

  <div class="space-y-2">
    <p class="text-sm font-medium">Files</p>
    <input
      bind:this={fileInput}
      type="file"
      multiple
      class="hidden"
      aria-label="Choose evidence files"
      onchange={onFilesPicked}
    />
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={uploading}
      disabled={!enrolmentId || uploading || saving}
      onclick={() => fileInput?.click()}
    >
      <UploadIcon size={16} class="mr-1" /> Add files
    </Button>
    {#if !enrolmentId}
      <p class="text-xs text-(--muted-foreground)">Open this learner's portfolio to add more files.</p>
    {/if}
    {#if files.length > 0}
      <ul class="space-y-1">
        {#each files as f (f.key)}
          <li class="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
            <span class="inline-flex min-w-0 items-center gap-1.5">
              <FileIcon size={14} class="shrink-0" />
              <span class="truncate">{f.name}</span>
              <span class="shrink-0 text-xs text-(--muted-foreground)">{fmtBytes(f.size)}</span>
            </span>
            <button
              type="button"
              class="inline-flex size-11 items-center justify-center text-(--muted-foreground) hover:text-(--foreground)"
              aria-label="Remove {f.name}"
              onclick={() => removeFile(f.key)}
            >
              <XIcon size={14} />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <!-- Staff only: an apprentice's own evidence is always Submitted (the API forces it too). -->
  {#if !initial && $isOrgTeamMember}
    <div class="space-y-1">
      <label for="ev-status" class="text-sm font-medium">Status</label>
      <Select.Root type="single" bind:value={status}>
        <Select.Trigger id="ev-status" class="ui:w-48">{status === 'ACCEPTED' ? 'Passed' : 'Submitted'}</Select.Trigger>
        <Select.Content>
          <Select.Item value="SUBMITTED">Submitted</Select.Item>
          <Select.Item value="ACCEPTED">Passed</Select.Item>
        </Select.Content>
      </Select.Root>
      <p class="text-xs text-(--muted-foreground)">
        Passed evidence counts towards progress straight away (at least one criterion is needed).
      </p>
    </div>
  {/if}

  <div class="space-y-1">
    <label for="ev-note" class="text-sm font-medium">Note (optional)</label>
    <Textarea id="ev-note" class="min-h-[64px]!" bind:value={note} maxlength={APPR_NOTE_MAX} />
    <CharCount value={note} max={APPR_NOTE_MAX} />
  </div>

  {#if error}
    <p
      role="alert"
      class="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
    >
      {error}
    </p>
  {/if}

  <div class="flex justify-end gap-2">
    <Button type="button" variant="outline" onclick={onCancel} disabled={saving}>Cancel</Button>
    <Button type="submit" loading={saving} disabled={!canSave}>{initial ? 'Save changes' : 'Add evidence'}</Button>
  </div>
  {#if !canSave && !saving}
    <p class="text-right text-xs text-(--muted-foreground)">
      {needsCriteriaForPass ? 'Select at least one criterion to save as Passed.' : 'A title and a type are required.'}
    </p>
  {/if}
</form>
