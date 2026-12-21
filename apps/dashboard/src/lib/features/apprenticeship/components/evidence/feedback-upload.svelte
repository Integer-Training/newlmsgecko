<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '@cio/ui/base/button';
  import FileIcon from '@lucide/svelte/icons/file';
  import UploadIcon from '@lucide/svelte/icons/upload';
  import XIcon from '@lucide/svelte/icons/x';
  import LoaderIcon from '@lucide/svelte/icons/loader-circle';
  import { APPR_UPLOAD_MAX_BYTES } from '@cio/utils/constants/apprenticeship';
  import { evidenceApi, type UploadedFile } from '../../api/evidence.svelte';
  import { fmtBytes } from '../shared/format';

  // Tutor feedback documents: choose or drag up to 5 files; each uploads straight away (presign → PUT) with its own
  // status line. `files` holds the finished uploads and `uploading` tells the parent to hold the decision buttons.

  interface Props {
    /** The enrolment the evidence is viewed from (the presign is checked against it). */
    enrolmentId: string | null;
    evidenceId: string;
    files: UploadedFile[];
    uploading?: boolean;
    disabled?: boolean;
    /** Label of the button (it changes to "Add / replace…" after a decision). */
    label?: string;
    idPrefix?: string;
  }
  let {
    enrolmentId,
    evidenceId,
    files = $bindable([]),
    uploading = $bindable(false),
    disabled = false,
    label = 'Upload feedback document',
    idPrefix = 'fb-up'
  }: Props = $props();

  const MAX_FILES = 5;
  const ALLOWED = [
    'pdf',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'odt',
    'jpg',
    'jpeg',
    'png',
    'gif',
    'webp',
    'heic'
  ];
  const ACCEPT = ALLOWED.map((e) => `.${e}`).join(',');

  interface Pending {
    id: number;
    name: string;
    size: number;
  }
  let pending = $state<Pending[]>([]);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let button = $state<HTMLButtonElement | null>(null);
  let seq = 0;

  const full = $derived(files.length + pending.length >= MAX_FILES);

  async function add(picked: File[]) {
    if (picked.length === 0) return;
    const problems: string[] = [];
    const ok: File[] = [];
    for (const f of picked) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (!ALLOWED.includes(ext)) problems.push(`${f.name}: this file type is not allowed.`);
      else if (f.size > APPR_UPLOAD_MAX_BYTES) problems.push(`${f.name}: the file is too large.`);
      else if (f.size === 0) problems.push(`${f.name}: the file is empty.`);
      else if (files.length + pending.length + ok.length >= MAX_FILES)
        problems.push(`${f.name}: you can attach up to ${MAX_FILES} documents.`);
      else ok.push(f);
    }
    error = problems.length ? problems.join(' ') : null;
    if (ok.length === 0) return;
    uploading = true;
    for (const f of ok) {
      const p = { id: ++seq, name: f.name, size: f.size };
      pending = [...pending, p];
      const res = enrolmentId
        ? await evidenceApi.uploadFeedback(enrolmentId, evidenceId, [f])
        : ({ ok: false, error: 'Open this evidence from the learner’s portfolio to add documents.' } as const);
      pending = pending.filter((x) => x.id !== p.id);
      if (res.ok) files = [...files, ...res.data];
      else error = [error, res.error].filter(Boolean).join(' ');
    }
    uploading = false;
    await tick();
    button?.focus();
  }

  function onPicked(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const picked = el.files ? Array.from(el.files) : [];
    el.value = '';
    add(picked);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    if (disabled || full) return;
    add(Array.from(e.dataTransfer?.files ?? []));
  }

  async function remove(key: string) {
    files = files.filter((f) => f.key !== key);
    await tick();
    button?.focus();
  }
</script>

<div class="space-y-2">
  <input
    bind:this={input}
    id="{idPrefix}-input"
    type="file"
    multiple
    accept={ACCEPT}
    class="hidden"
    tabindex="-1"
    aria-label="Choose feedback documents"
    onchange={onPicked}
  />
  <div
    role="group"
    aria-label="Feedback documents drop area"
    class="flex flex-col items-center gap-2 rounded-md border border-dashed px-3 py-4 text-center text-sm transition-colors {dragging
      ? 'border-(--primary) bg-(--muted)'
      : ''}"
    ondragover={(e) => {
      e.preventDefault();
      if (!disabled && !full) dragging = true;
    }}
    ondragleave={() => (dragging = false)}
    ondrop={onDrop}
  >
    <button
      bind:this={button}
      type="button"
      class="border-input bg-background inline-flex min-h-11 items-center gap-1.5 rounded-md border px-4 text-sm font-medium hover:bg-(--muted) disabled:cursor-not-allowed disabled:opacity-50"
      disabled={disabled || full}
      onclick={() => input?.click()}
    >
      <UploadIcon size={16} aria-hidden="true" />
      {label}
    </button>
    <p class="text-xs text-(--muted-foreground)">
      or drop files here · up to {MAX_FILES} (PDF, Word, Excel, PowerPoint, ODT or images)
    </p>
  </div>

  {#if error}
    <p
      role="alert"
      class="rounded-md bg-rose-50 px-3 py-2 text-sm break-words text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
    >
      {error}
    </p>
  {/if}

  {#if files.length > 0 || pending.length > 0}
    <ul class="space-y-1" aria-label="Feedback documents">
      {#each files as f (f.key)}
        <li class="flex min-h-11 items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
          <span class="inline-flex min-w-0 items-center gap-1.5">
            <FileIcon size={14} class="shrink-0" aria-hidden="true" />
            <span class="truncate">{f.name}</span>
            <span class="shrink-0 text-xs text-(--muted-foreground)">{fmtBytes(f.size)}</span>
          </span>
          <button
            type="button"
            class="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-(--muted-foreground) hover:text-(--foreground)"
            aria-label="Remove {f.name}"
            {disabled}
            onclick={() => remove(f.key)}
          >
            <XIcon size={16} />
          </button>
        </li>
      {/each}
      {#each pending as p (p.id)}
        <li
          class="flex min-h-11 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm text-(--muted-foreground)"
          role="status"
        >
          <LoaderIcon size={14} class="shrink-0 animate-spin" aria-hidden="true" />
          <span class="truncate">{p.name}</span>
          <span class="shrink-0 text-xs">Uploading…</span>
        </li>
      {/each}
    </ul>
  {/if}
</div>
