<script lang="ts">
  import { Button } from '@cio/ui/base/button';
  import FileIcon from '@lucide/svelte/icons/file';
  import DownloadIcon from '@lucide/svelte/icons/download';
  import { evidenceApi, type EvidenceFile } from '../../api/evidence.svelte';
  import { fmtBytes } from '../shared/format';

  // The tutor's feedback documents: name, size and a Download button each (signed link opened in a new tab).

  interface Props {
    evidenceId: string;
    files: EvidenceFile[];
  }
  let { evidenceId, files }: Props = $props();
</script>

{#if files.length > 0}
  <ul class="space-y-1" aria-label="Feedback documents">
    {#each files as f (f.key)}
      <li class="flex min-h-11 items-center justify-between gap-2 rounded-md border bg-(--background) px-2.5 py-1.5">
        <span class="inline-flex min-w-0 items-center gap-1.5 text-sm">
          <FileIcon size={14} class="shrink-0" aria-hidden="true" />
          <span class="truncate">{f.name}</span>
          <span class="shrink-0 text-xs text-(--muted-foreground)">{fmtBytes(f.size)}</span>
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="min-h-11 shrink-0"
          aria-label="Download {f.name}"
          onclick={() => evidenceApi.openFile(evidenceId, f.key)}
        >
          <DownloadIcon size={14} class="mr-1" aria-hidden="true" /> Download
        </Button>
      </li>
    {/each}
  </ul>
{/if}
