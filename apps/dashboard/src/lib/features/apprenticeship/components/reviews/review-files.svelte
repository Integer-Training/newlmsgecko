<script lang="ts">
  import { tick } from 'svelte';
  import * as Dialog from '@cio/ui/base/dialog';
  import { Button } from '@cio/ui/base/button';
  import FileIcon from '@lucide/svelte/icons/file';
  import UploadIcon from '@lucide/svelte/icons/upload';
  import XIcon from '@lucide/svelte/icons/x';
  import DownloadIcon from '@lucide/svelte/icons/download';
  import LoaderIcon from '@lucide/svelte/icons/loader-circle';
  import { APPR_UPLOAD_MAX_BYTES } from '@cio/utils/constants/apprenticeship';
  import { snackbar } from '$features/ui/snackbar/store';
  import { reviewsApi, type ReviewFile, type ReviewItem } from '../../api/reviews.svelte';
  import { fmtBytes, fmtDate } from '../shared/format';

  // "Review documents": the written-up / signed review record. Staff can add or remove documents at any time except on a
  // cancelled review (signatures and field locks are not affected); the apprentice sees the list and can download.

  interface Props {
    review: ReviewItem;
    isStaff: boolean;
    /** Withdrawn (closed) apprenticeship: documents can be listed and downloaded but not changed. */
    readOnly?: boolean;
    /** Called with the updated review after a successful change. */
    onchange: (review: ReviewItem) => void;
    /** Asks the parent to reload the latest version (after a conflict). */
    onreload?: () => void;
  }
  let { review, isStaff, readOnly = false, onchange, onreload }: Props = $props();

  const MAX_FILES = 10;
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

  const files = $derived<ReviewFile[]>(review.files ?? []);
  const canEdit = $derived(isStaff && !readOnly && review.status !== 'CANCELLED');
  const needsRecord = $derived(
    canEdit && files.length === 0 && (!!review.heldDate || ['AWAITING_SIGNATURES', 'COMPLETE'].includes(review.status))
  );
  const full = $derived(files.length >= MAX_FILES);

  let uploading = $state<{ id: number; name: string; size: number; done: boolean }[]>([]);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let conflict = $state(false);
  let dragging = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let button = $state<HTMLButtonElement | null>(null);
  let removing = $state<ReviewFile | null>(null);
  let removeOpen = $state(false);
  let seq = 0;

  function fail(message: string) {
    error = message;
    conflict = /changed by someone else|reload/i.test(message);
  }

  async function add(picked: File[]) {
    if (picked.length === 0 || busy) return;
    const problems: string[] = [];
    const ok: File[] = [];
    for (const f of picked) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (!ALLOWED.includes(ext)) problems.push(`${f.name}: this file type is not allowed.`);
      else if (f.size > APPR_UPLOAD_MAX_BYTES) problems.push(`${f.name}: the file is too large.`);
      else if (f.size === 0) problems.push(`${f.name}: the file is empty.`);
      else if (files.length + ok.length >= MAX_FILES)
        problems.push(`${f.name}: a review can have up to ${MAX_FILES} documents.`);
      else ok.push(f);
    }
    error = problems.length ? problems.join(' ') : null;
    conflict = false;
    if (ok.length === 0) return;

    busy = true;
    const rows = ok.map((f) => ({ id: ++seq, name: f.name, size: f.size, done: false }));
    uploading = rows;
    const up = await reviewsApi.uploadFiles(review.id, ok, (i) => {
      uploading = uploading.map((r, idx) => (idx === i ? { ...r, done: true } : r));
    });
    if (!up.ok) {
      uploading = [];
      busy = false;
      fail(up.error);
      return;
    }
    const res = await reviewsApi.setFiles(review.id, [...files, ...up.data], review.updatedAt);
    uploading = [];
    busy = false;
    if (!res.ok) {
      fail(res.error);
      return;
    }
    onchange(res.data);
    snackbar.success(ok.length === 1 ? 'Review document added' : 'Review documents added');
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
    if (!canEdit || full) return;
    add(Array.from(e.dataTransfer?.files ?? []));
  }

  function askRemove(f: ReviewFile) {
    removing = f;
    removeOpen = true;
  }

  async function confirmRemove() {
    if (!removing) return;
    busy = true;
    error = null;
    conflict = false;
    const res = await reviewsApi.setFiles(
      review.id,
      files.filter((f) => f.key !== removing!.key),
      review.updatedAt
    );
    busy = false;
    removeOpen = false;
    removing = null;
    if (!res.ok) {
      fail(res.error);
      return;
    }
    onchange(res.data);
    snackbar.success('Review document removed');
    await tick();
    button?.focus();
  }
</script>

<section class="space-y-3 border-t pt-4" aria-label="Review documents">
  <h3 class="text-sm font-semibold">Review documents</h3>

  {#if needsRecord}
    <p class="rounded-md bg-(--muted) px-3 py-2 text-sm">
      Upload the review record — the written-up or signed review document — so the apprentice can see it.
    </p>
  {/if}

  {#if error}
    <div
      role="alert"
      class="space-y-2 rounded-md bg-rose-50 px-3 py-2 text-sm break-words text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
    >
      <p>{error}</p>
      {#if conflict && onreload}
        <Button size="sm" variant="outline" onclick={() => onreload?.()}>Reload latest version</Button>
      {/if}
    </div>
  {/if}

  {#if files.length > 0 || uploading.length > 0}
    <ul class="space-y-1" aria-label="Review documents list">
      {#each files as f (f.key)}
        <li class="flex min-h-11 items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-sm">
          <span class="inline-flex min-w-0 items-center gap-1.5">
            <FileIcon size={14} class="shrink-0" aria-hidden="true" />
            <span class="min-w-0">
              <span class="block truncate">{f.name}</span>
              <span class="block text-xs text-(--muted-foreground)">
                {fmtBytes(f.size)}{f.uploadedAt ? ` · ${fmtDate(f.uploadedAt)}` : ''}
              </span>
            </span>
          </span>
          <span class="flex shrink-0 items-center">
            <button
              type="button"
              class="inline-flex size-11 items-center justify-center rounded-md hover:bg-(--muted)"
              aria-label="Download {f.name}"
              onclick={() => reviewsApi.openFile(review.id, f.key)}
            >
              <DownloadIcon size={16} aria-hidden="true" />
            </button>
            {#if canEdit}
              <button
                type="button"
                class="inline-flex size-11 items-center justify-center rounded-md text-(--muted-foreground) hover:text-(--foreground) disabled:opacity-50"
                aria-label="Remove {f.name}"
                disabled={busy}
                onclick={() => askRemove(f)}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            {/if}
          </span>
        </li>
      {/each}
      {#each uploading as u (u.id)}
        <li
          class="flex min-h-11 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm text-(--muted-foreground)"
          role="status"
        >
          <LoaderIcon size={14} class="shrink-0 animate-spin" aria-hidden="true" />
          <span class="truncate">{u.name}</span>
          <span class="shrink-0 text-xs">{u.done ? 'Saving…' : 'Uploading…'}</span>
        </li>
      {/each}
    </ul>
  {:else if !canEdit}
    <p class="text-sm text-(--muted-foreground)">No review documents have been added yet.</p>
  {/if}

  {#if canEdit}
    <input
      bind:this={input}
      id="rv-files-input"
      type="file"
      multiple
      accept={ACCEPT}
      class="hidden"
      tabindex="-1"
      aria-label="Choose review documents"
      onchange={onPicked}
    />
    <div
      role="group"
      aria-label="Review documents drop area"
      class="flex flex-col items-center gap-2 rounded-md border border-dashed px-3 py-4 text-center text-sm transition-colors {dragging
        ? 'border-(--primary) bg-(--muted)'
        : ''}"
      ondragover={(e) => {
        e.preventDefault();
        if (!busy && !full) dragging = true;
      }}
      ondragleave={() => (dragging = false)}
      ondrop={onDrop}
    >
      <button
        bind:this={button}
        type="button"
        class="border-input bg-background inline-flex min-h-11 items-center gap-1.5 rounded-md border px-4 text-sm font-medium hover:bg-(--muted) disabled:cursor-not-allowed disabled:opacity-50"
        disabled={busy || full}
        onclick={() => input?.click()}
      >
        <UploadIcon size={16} aria-hidden="true" />
        Upload review record
      </button>
      <p class="text-xs text-(--muted-foreground)">
        or drop files here · up to {MAX_FILES} (PDF, Word, Excel, PowerPoint, ODT or images)
      </p>
    </div>
  {/if}
</section>

<Dialog.Root bind:open={removeOpen}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Remove this document?</Dialog.Title>
      <Dialog.Description>
        {removing?.name ?? 'This document'} will no longer be listed on the review, and the apprentice will not be able to
        open it.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer class="mt-4">
      <Button variant="outline" onclick={() => (removeOpen = false)} disabled={busy}>Keep it</Button>
      <Button variant="destructive" onclick={confirmRemove} loading={busy} disabled={busy}>Remove document</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
