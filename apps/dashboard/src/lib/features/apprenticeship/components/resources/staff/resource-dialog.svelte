<script lang="ts">
  import CharCount from '../../shared/char-count.svelte';
  import { onMount, tick, untrack } from 'svelte';
  import * as Dialog from '@cio/ui/base/dialog';
  import { Button } from '@cio/ui/base/button';
  import { Input } from '@cio/ui/base/input';
  import { Textarea } from '@cio/ui/base/textarea';
  import FileIcon from '@lucide/svelte/icons/file';
  import FileTextIcon from '@lucide/svelte/icons/file-text';
  import FileSpreadsheetIcon from '@lucide/svelte/icons/file-spreadsheet';
  import PresentationIcon from '@lucide/svelte/icons/presentation';
  import UploadIcon from '@lucide/svelte/icons/upload';
  import XIcon from '@lucide/svelte/icons/x';
  import CheckIcon from '@lucide/svelte/icons/check';
  import {
    APPR_RESOURCE_DESCRIPTION_MAX,
    APPR_RESOURCE_TITLE_MAX,
    isAllowedApprResourceFile,
    type ApprResourceKind
  } from '@cio/utils/constants/apprenticeship';
  import { snackbar } from '$features/ui/snackbar/store';
  import { programmesApi } from '../../../api/programmes.svelte';
  import { evidenceApi } from '../../../api/evidence.svelte';
  import { resourcesAdminApi, type ResourceItem } from '../../../api/resources-admin.svelte';
  import CriteriaPicker from '../../evidence/criteria-picker.svelte';
  import { fmtBytes } from '../../shared/format';
  import FileDrop from './file-drop.svelte';
  import KindPicker from './kind-picker.svelte';
  import { pickerTreeOf, titleFromFile, unitOptions } from './unit-options';

  // Add one or several resources (pick files, then save: presign → PUT → create per file, one refresh, ONE notify) or
  // edit an existing one's details. Kind, unit, evidence type and suggested criteria are shared by every file added in
  // one go. A workbook carries the evidence type and the suggested criteria (non-binding: pre-ticked for the learner,
  // still editable by them).
  interface Props {
    open: boolean;
    programmeId: string;
    /** Set when editing. */
    resource?: ResourceItem | null;
    /** Unit pre-selected for a new resource (null = General). */
    unitId?: string | null;
  }
  let { open = $bindable(), programmeId, resource = null, unitId = null }: Props = $props();

  interface Row {
    key: number;
    file: File;
    title: string;
    state: 'ready' | 'uploading' | 'done' | 'failed';
    progress: number;
    error?: string;
  }

  let kind = $state<ApprResourceKind>('LEARNING');
  let rows = $state<Row[]>([]);
  let title = $state('');
  let titleTouched = $state(false);
  let description = $state('');
  let unit = $state('');
  let typeKey = $state('');
  let criterionIds = $state<string[]>([]);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let dragDepth = 0;
  let counter = 0;
  /** Resource ids created in this dialog session (kept across retries of failed files). */
  let createdAll: string[] = [];

  const tree = $derived(programmesApi.tree?.id === programmeId ? programmesApi.tree : null);
  const units = $derived(unitOptions(tree));
  const pickerTree = $derived(pickerTreeOf(tree));
  const activeTypes = $derived(evidenceApi.types.filter((t) => t.active || t.key === typeKey));
  const editing = $derived(!!resource);
  const wide = $derived(kind === 'WORKBOOK');
  // Editing: the kind can only change when the stored file is allowed under the other kind too.
  const canSwitchKind = $derived(
    !resource || isAllowedApprResourceFile(resource.kind === 'LEARNING' ? 'WORKBOOK' : 'LEARNING', resource.file.name)
  );
  const kindFileError = $derived(
    resource && !isAllowedApprResourceFile(kind, resource.file.name)
      ? `${resource.file.name} cannot be a ${kind === 'LEARNING' ? 'learning resource' : 'workbook'}. Replace the file instead.`
      : null
  );
  // Files still to be saved (a retry only re-sends the failed ones).
  const pending = $derived(rows.filter((r) => r.state === 'ready' || r.state === 'failed'));
  const doneCount = $derived(rows.filter((r) => r.state === 'done').length);
  const failedCount = $derived(rows.filter((r) => r.state === 'failed').length);
  const multi = $derived(!editing && rows.length >= 2);
  const canSave = $derived(
    !saving &&
      !kindFileError &&
      (editing ? !!title.trim() : pending.length > 0 && (multi ? pending.every((r) => r.title.trim()) : !!title.trim()))
  );
  const hint = $derived(
    editing ? 'A title is required.' : multi ? 'Every file needs a title.' : 'A file and a title are required.'
  );
  const saveLabel = $derived(
    editing
      ? 'Save changes'
      : failedCount > 0
        ? `Retry ${failedCount} failed`
        : pending.length > 1
          ? `Add ${pending.length} resources`
          : 'Add resource'
  );
  // Overall upload progress across the files being saved in this pass.
  const overall = $derived(
    rows.length ? Math.round(rows.reduce((n, r) => n + (r.state === 'done' ? 100 : r.progress), 0) / rows.length) : 0
  );
  const uploadingRow = $derived(rows.find((r) => r.state === 'uploading'));

  onMount(() => {
    evidenceApi.loadTypes();
  });

  // Seed the form when the dialog opens (not when the parent refreshes the same resource).
  $effect(() => {
    if (!open) return;
    void (resource?.id ?? null);
    untrack(() => {
      kind = resource?.kind ?? 'LEARNING';
      rows = [];
      title = resource?.title ?? '';
      titleTouched = !!resource;
      description = resource?.description ?? '';
      unit = resource ? (resource.unitId ?? '') : (unitId ?? '');
      typeKey = resource?.evidenceTypeKey ?? '';
      criterionIds = resource ? [...resource.criterionIds] : [];
      saving = false;
      error = null;
      dragging = false;
      dragDepth = 0;
      createdAll = [];
    });
  });

  function fileIcon(name: string) {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'xlsx') return FileSpreadsheetIcon;
    if (ext === 'pptx') return PresentationIcon;
    if (ext === 'pdf' || ext === 'doc' || ext === 'docx') return FileTextIcon;
    return FileIcon;
  }

  function pick(files: File[]) {
    if (editing || saving) return;
    const problems: string[] = [];
    for (const f of files) {
      const problem = resourcesAdminApi.validateFile(kind, f);
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (rows.some((r) => r.file.name === f.name && r.file.size === f.size && r.state !== 'done')) continue;
      rows.push({
        key: ++counter,
        file: f,
        title: titleFromFile(f.name).slice(0, APPR_RESOURCE_TITLE_MAX),
        state: 'ready',
        progress: 0
      });
    }
    error = problems.length ? problems.join(' ') : null;
    const live = rows.filter((r) => r.state !== 'done');
    if (live.length === 1 && !titleTouched) title = live[0].title;
  }

  // Switching kind drops chosen files the new kind would not accept (and says why).
  $effect(() => {
    const k = kind;
    untrack(() => {
      const bad = rows.filter((r) => r.state !== 'done' && resourcesAdminApi.validateFile(k, r.file));
      if (bad.length === 0) return;
      rows = rows.filter((r) => !bad.includes(r));
      error =
        bad.length === 1
          ? resourcesAdminApi.validateFile(k, bad[0].file)
          : `Removed ${bad.length} files that aren't allowed as this type: ${bad.map((b) => b.file.name).join(', ')}.`;
    });
  });

  function removeRow(key: number) {
    rows = rows.filter((r) => r.key !== key);
    const live = rows.filter((r) => r.state !== 'done');
    if (live.length === 1 && !titleTouched) title = live[0].title;
  }

  // Drops anywhere on the dialog add files (add mode only).
  const dropsFiles = (e: DragEvent) => !editing && !saving && !!e.dataTransfer?.types?.includes('Files');
  function onDragEnter(e: DragEvent) {
    if (!dropsFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dragging = true;
  }
  function onDragOver(e: DragEvent) {
    if (dropsFiles(e)) e.preventDefault();
  }
  function onDragLeave() {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragging = false;
  }
  // The inner FileDrop zone stops propagation of its drop (so files are not added twice), which meant onDrop below never
  // ran and the overlay stayed up over the form. Capture-phase window listeners run before any element handler, so
  // every finished or cancelled drag clears the overlay wherever the drop lands.
  $effect(() => {
    if (!open) return;
    const reset = () => {
      dragDepth = 0;
      dragging = false;
    };
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset, true);
    return () => {
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset, true);
    };
  });
  function onDrop(e: DragEvent) {
    dragDepth = 0;
    dragging = false;
    if (!dropsFiles(e)) return;
    e.preventDefault();
    pick(Array.from(e.dataTransfer?.files ?? []));
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSave) {
      e.preventDefault();
      (e.currentTarget as HTMLFormElement).requestSubmit();
    }
  }

  // Focus the first sensible field instead of the close button.
  function onOpenAutoFocus(e: Event) {
    e.preventDefault();
    tick().then(() => document.getElementById(editing ? 'rd-title' : 'rd-browse')?.focus());
  }

  async function save(e: Event) {
    e.preventDefault();
    if (!canSave) return;
    saving = true;
    error = null;
    const shared = {
      unitId: unit || null,
      kind,
      evidenceTypeKey: kind === 'WORKBOOK' ? typeKey || null : null,
      criterionIds: kind === 'WORKBOOK' ? criterionIds : []
    };
    if (resource) {
      const res = await resourcesAdminApi.update(resource.id, {
        ...shared,
        title: title.trim(),
        description: description.trim()
      });
      saving = false;
      if (!res.ok) {
        error = res.error;
        return;
      }
      snackbar.success('Resource saved');
      open = false;
      return;
    }

    const single = rows.filter((r) => r.state !== 'done').length === 1;
    const created: string[] = [];
    for (const row of rows) {
      if (row.state === 'done') continue;
      row.state = 'uploading';
      row.progress = 0;
      row.error = undefined;
      const up = await resourcesAdminApi.uploadFile(programmeId, kind, row.file, {
        onProgress: (p) => (row.progress = p)
      });
      if (!up.ok) {
        row.state = 'failed';
        row.error = up.error;
        continue;
      }
      const res = await resourcesAdminApi.create(programmeId, up.data, {
        ...shared,
        title: single ? title.trim() : row.title.trim(),
        description: single ? description.trim() : ''
      });
      if (!res.ok) {
        row.state = 'failed';
        row.error = res.error;
        continue;
      }
      row.state = 'done';
      row.progress = 100;
      created.push(up.data.resourceId);
    }
    if (created.length > 0) {
      createdAll = [...createdAll, ...created];
      await resourcesAdminApi.refresh();
      await resourcesAdminApi.notify(created);
      resourcesAdminApi.justAdded = { unitId: unit || null, ids: [...createdAll] };
    }
    saving = false;
    const failed = rows.filter((r) => r.state === 'failed').length;
    if (failed === 0) {
      snackbar.success(
        createdAll.length === 1
          ? 'Resource added — learners have been notified'
          : `${createdAll.length} resources added — learners notified once`
      );
      open = false;
    } else {
      error = `${createdAll.length} added, ${failed} failed. Retry the failed ${failed === 1 ? 'file' : 'files'} or remove ${failed === 1 ? 'it' : 'them'}.`;
    }
  }

  const selectCls =
    'border-input bg-background w-full min-w-0 max-w-full truncate rounded-md border px-2 py-2 text-sm disabled:opacity-60';
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    showCloseButton={!saving}
    {onOpenAutoFocus}
    onEscapeKeydown={(e) => {
      if (saving) e.preventDefault();
    }}
    onInteractOutside={(e) => {
      if (saving) e.preventDefault();
    }}
    ondragenter={onDragEnter}
    ondragover={onDragOver}
    ondragleave={onDragLeave}
    ondrop={onDrop}
    class="flex! max-h-[calc(100dvh-1rem)]! max-w-[calc(100vw-1rem)]! flex-col! gap-0! overflow-hidden! p-0! transition-[max-width] duration-200 motion-reduce:transition-none sm:max-h-[90vh]! {wide
      ? 'sm:max-w-5xl! lg:h-[min(90vh,46rem)]'
      : 'sm:max-w-xl!'}"
  >
    <Dialog.Header class="shrink-0 gap-1 border-b px-6 py-4 pe-12 text-start">
      <Dialog.Title>{editing ? 'Edit resource' : 'Add resource'}</Dialog.Title>
      <Dialog.Description>
        {editing
          ? 'Change the details. To change the file itself use “Replace file” so learners see an Updated badge.'
          : 'Upload one or more files for learners on this programme. Learners are notified once they are saved.'}
      </Dialog.Description>
    </Dialog.Header>

    <form onsubmit={save} onkeydown={onKeydown} class="flex min-h-0 flex-1 flex-col">
      <div
        class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-y-auto {wide
          ? 'lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden'
          : ''}"
      >
        <div class="min-w-0 space-y-5 p-6 {wide ? 'lg:overflow-y-auto' : ''}">
          <KindPicker bind:value={kind} idPrefix="rd-kind" disabled={saving || !canSwitchKind} />
          {#if editing && !canSwitchKind}
            <p class="text-xs text-(--muted-foreground)">This file type is only valid for its current kind.</p>
          {/if}
          {#if kindFileError}
            <p role="alert" class="text-xs break-words text-rose-600">{kindFileError}</p>
          {/if}

          {#if !editing}
            <div class="space-y-2">
              <p class="text-sm font-medium">
                {rows.length > 1 ? `Files (${rows.length})` : 'File'} <span class="text-red-500">*</span>
              </p>
              {#if rows.length === 0}
                <FileDrop {kind} multiple disabled={saving} onfiles={pick} browseId="rd-browse" />
              {:else}
                <ul class="space-y-2" aria-label="Files to add">
                  {#each rows as row (row.key)}
                    {@const Icon = fileIcon(row.file.name)}
                    <li
                      class="min-w-0 space-y-2 rounded-lg border p-2.5 {row.state === 'failed'
                        ? 'border-rose-300 dark:border-rose-900'
                        : ''}"
                    >
                      <div class="flex min-w-0 items-center gap-2.5">
                        <span
                          class="flex size-8 shrink-0 items-center justify-center rounded-md bg-(--muted) text-(--muted-foreground)"
                        >
                          <Icon size={16} aria-hidden="true" />
                        </span>
                        <span class="min-w-0 flex-1">
                          <span class="block text-sm font-medium [overflow-wrap:anywhere] break-words"
                            >{row.file.name}</span
                          >
                          <span class="block text-xs text-(--muted-foreground)">
                            {fmtBytes(row.file.size)}
                            {#if row.state === 'uploading'}· Uploading {row.progress}%{/if}
                          </span>
                        </span>
                        {#if row.state === 'done'}
                          <CheckIcon size={16} class="shrink-0 text-emerald-600" aria-label="Added" />
                        {:else if row.state !== 'uploading'}
                          <button
                            type="button"
                            class="shrink-0 rounded-md p-1 text-(--muted-foreground) hover:bg-(--muted) hover:text-(--foreground) disabled:opacity-50"
                            aria-label="Remove {row.file.name}"
                            disabled={saving}
                            onclick={() => removeRow(row.key)}
                          >
                            <XIcon size={14} />
                          </button>
                        {/if}
                      </div>
                      {#if multi && row.state !== 'done'}
                        <div class="space-y-1">
                          <label for="rd-title-{row.key}" class="sr-only">Title for {row.file.name}</label>
                          <Input
                            id="rd-title-{row.key}"
                            bind:value={row.title}
                            maxlength={APPR_RESOURCE_TITLE_MAX}
                            disabled={saving}
                            placeholder="Title"
                            class="h-8"
                          />
                        </div>
                      {/if}
                      {#if row.error}
                        <p role="alert" class="text-xs break-words text-rose-600">{row.error}</p>
                      {/if}
                    </li>
                  {/each}
                </ul>
                <FileDrop {kind} multiple compact disabled={saving} onfiles={pick} browseId="rd-browse" />
              {/if}
            </div>
          {:else if resource}
            <p class="text-sm break-words text-(--muted-foreground)">
              File: <span class="text-(--foreground)">{resource.file.name}</span> · {fmtBytes(resource.file.size)} · v{resource.version}
            </p>
          {/if}

          {#if !multi}
            <div class="space-y-1">
              <div class="flex items-baseline justify-between">
                <label for="rd-title" class="text-sm font-medium">Title <span class="text-red-500">*</span></label>
                <span class="text-xs text-(--muted-foreground)">{title.length}/{APPR_RESOURCE_TITLE_MAX}</span>
              </div>
              <Input
                id="rd-title"
                bind:value={title}
                maxlength={APPR_RESOURCE_TITLE_MAX}
                required
                disabled={saving}
                oninput={() => (titleTouched = true)}
              />
            </div>

            <div class="space-y-1">
              <label for="rd-desc" class="text-sm font-medium">Description</label>
              <Textarea
                id="rd-desc"
                class="min-h-[72px]!"
                bind:value={description}
                maxlength={APPR_RESOURCE_DESCRIPTION_MAX}
                disabled={saving}
              />
              <CharCount value={description} max={APPR_RESOURCE_DESCRIPTION_MAX} />
            </div>
          {:else}
            <p class="text-xs text-(--muted-foreground)">
              Each file becomes its own resource with the title above. The unit
              {kind === 'WORKBOOK' ? ', evidence type and suggested criteria' : ''} below apply to all {rows.length} files.
            </p>
          {/if}

          <div class="space-y-1">
            <label for="rd-unit" class="text-sm font-medium">Unit</label>
            <select id="rd-unit" bind:value={unit} disabled={saving} class={selectCls}>
              <option value="">General (whole programme)</option>
              {#each units as u (u.id)}<option value={u.id}>{u.label}</option>{/each}
            </select>
          </div>

          {#if kind === 'WORKBOOK'}
            <div class="space-y-1">
              <label for="rd-type" class="text-sm font-medium">Evidence type for the completed copy</label>
              <select id="rd-type" bind:value={typeKey} disabled={saving} class={selectCls}>
                <option value="">Learner chooses</option>
                {#each activeTypes as t (t.key)}<option value={t.key}>{t.label}</option>{/each}
              </select>
            </div>
          {/if}
        </div>

        {#if kind === 'WORKBOOK'}
          <section
            aria-labelledby="rd-crit-h"
            class="flex min-h-0 min-w-0 flex-col gap-2 border-t bg-(--muted)/20 p-6 lg:border-s lg:border-t-0"
          >
            <div>
              <h3 id="rd-crit-h" class="text-sm font-medium">Suggested criteria</h3>
              <p class="text-xs text-(--muted-foreground)">
                Pre-ticked when the learner uploads their completed workbook; they can still change them.{multi
                  ? ` Applied to all ${rows.length} files.`
                  : ''} Any unit of this programme.
              </p>
            </div>
            {#if pickerTree.length === 0}
              <p class="text-sm text-(--muted-foreground)">This programme has no criteria yet.</p>
            {:else}
              <CriteriaPicker
                tree={pickerTree}
                bind:selected={criterionIds}
                idPrefix="res-crit"
                disabled={saving}
                pairPrompt={false}
                fill
                clearable
                wrapTitles
              />
            {/if}
          </section>
        {/if}
      </div>

      <div class="shrink-0 space-y-2 border-t px-6 py-3">
        {#if saving && !editing}
          <div class="space-y-1" aria-live="polite">
            <div
              role="progressbar"
              aria-valuenow={overall}
              aria-valuemin="0"
              aria-valuemax="100"
              aria-label="Upload progress"
              class="h-2 overflow-hidden rounded-full bg-(--muted)"
            >
              <div class="h-full bg-(--primary) transition-all" style="width: {overall}%"></div>
            </div>
            <p class="truncate text-xs text-(--muted-foreground)">
              <UploadIcon size={12} class="me-1 inline" aria-hidden="true" />
              {#if uploadingRow}Uploading {uploadingRow.file.name}{:else}Finishing up…{/if}
              {#if rows.length > 1}({doneCount + 1} of {rows.length}){/if}
            </p>
          </div>
        {/if}

        <div aria-live="assertive">
          {#if error}
            <p
              role="alert"
              class="rounded-md bg-rose-50 px-3 py-2 text-sm break-words text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
            >
              {error}
            </p>
          {/if}
        </div>

        <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          {#if !canSave && !saving}
            <p class="me-auto text-xs text-(--muted-foreground)" id="rd-hint">{hint}</p>
          {:else if !saving}
            <p class="me-auto hidden text-xs text-(--muted-foreground) sm:block">Ctrl/⌘ + Enter to save</p>
          {/if}
          <Button type="button" variant="outline" onclick={() => (open = false)} disabled={saving}>
            {doneCount > 0 ? 'Close' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            disabled={!canSave}
            loading={saving}
            aria-describedby={!canSave ? 'rd-hint' : undefined}
          >
            {saveLabel}
          </Button>
        </div>
      </div>
    </form>

    {#if dragging}
      <div
        class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-(--primary) bg-(--background)/85"
        aria-hidden="true"
      >
        <p class="flex items-center gap-2 text-sm font-medium"><UploadIcon size={18} /> Drop files to add them</p>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>
