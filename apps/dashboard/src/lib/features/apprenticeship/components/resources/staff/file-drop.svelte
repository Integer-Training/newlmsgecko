<script lang="ts">
  import UploadIcon from '@lucide/svelte/icons/upload';
  import type { ApprResourceKind } from '@cio/utils/constants/apprenticeship';

  // Drag-and-drop / click-to-choose zone. Validation of the files happens in the parent (onfiles); the zone only
  // hands over what was picked. The hidden input stays keyboard reachable through the visible button. The whole
  // zone is clickable; `compact` is the slim "add more" variant.
  interface Props {
    kind: ApprResourceKind;
    multiple?: boolean;
    disabled?: boolean;
    onfiles: (files: File[]) => void;
    label?: string;
    /** Slim single-line variant, used once files are already chosen. */
    compact?: boolean;
    /** Id of the browse button (so a parent can focus it). */
    browseId?: string;
  }
  let { kind, multiple = false, disabled = false, onfiles, label, compact = false, browseId }: Props = $props();

  let over = $state(false);
  let depth = 0;
  let input = $state<HTMLInputElement | null>(null);

  const accept = $derived(kind === 'LEARNING' ? '.pdf,.docx' : '.pdf,.doc,.docx,.xlsx,.pptx');
  const hint = $derived(kind === 'LEARNING' ? 'PDF or Word (.docx)' : 'PDF, Word, Excel or PowerPoint');

  function handle(list: FileList | null | undefined) {
    const files = list ? Array.from(list) : [];
    if (files.length === 0) return;
    onfiles(multiple ? files : files.slice(0, 1));
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
  role="group"
  aria-label={label ?? (multiple ? 'Choose files' : 'Choose a file')}
  class="flex min-w-0 cursor-pointer items-center justify-center rounded-lg border-2 border-dashed text-center text-sm transition-colors {compact
    ? 'flex-row gap-2 px-3 py-2.5'
    : 'flex-col gap-2 px-4 py-10'} {over
    ? 'border-(--primary) bg-(--primary)/10'
    : 'border-(--border) hover:border-(--primary)/60 hover:bg-(--muted)/30'} {disabled
    ? 'pointer-events-none opacity-60'
    : ''}"
  onclick={(e) => {
    if (!disabled && (e.target as HTMLElement).tagName !== 'BUTTON') input?.click();
  }}
  ondragenter={(e) => {
    e.preventDefault();
    depth++;
    if (!disabled) over = true;
  }}
  ondragover={(e) => {
    e.preventDefault();
    if (!disabled) over = true;
  }}
  ondragleave={() => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) over = false;
  }}
  ondrop={(e) => {
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    over = false;
    if (!disabled) handle(e.dataTransfer?.files);
  }}
>
  <UploadIcon
    class="shrink-0 {compact ? 'size-4' : 'size-8'} {over ? 'text-(--primary)' : 'text-(--muted-foreground)'}"
    aria-hidden="true"
  />
  <p class="min-w-0 break-words">
    {#if over}
      <span class="font-medium">Drop to add</span>
    {:else}
      {compact ? 'Add more' : `Drag ${multiple ? 'files' : 'a file'} here or`}
      <button
        id={browseId}
        type="button"
        class="font-medium underline underline-offset-2 disabled:no-underline"
        {disabled}
        onclick={() => input?.click()}
      >
        browse
      </button>
    {/if}
  </p>
  {#if !compact}
    <p class="text-xs text-(--muted-foreground)">
      {hint}{multiple ? ' · you can add several at once' : ''}
    </p>
  {/if}
  <input
    bind:this={input}
    type="file"
    class="hidden"
    {accept}
    {multiple}
    {disabled}
    tabindex="-1"
    aria-hidden="true"
    onchange={(e) => {
      handle(e.currentTarget.files);
      e.currentTarget.value = '';
    }}
  />
</div>
