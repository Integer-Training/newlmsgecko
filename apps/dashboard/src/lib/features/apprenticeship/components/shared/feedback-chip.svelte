<script lang="ts">
  import PaperclipIcon from '@lucide/svelte/icons/paperclip';

  // Small "Feedback" paperclip chip shown on evidence rows that carry tutor feedback documents.
  interface Props {
    count?: number;
  }
  let { count = 0 }: Props = $props();
</script>

{#if count > 0}
  <span
    class="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-sky-800 dark:bg-sky-500/20 dark:text-sky-300"
    title="{count} feedback {count === 1 ? 'document' : 'documents'} from your tutor"
  >
    <PaperclipIcon size={12} aria-hidden="true" /> Feedback{count > 1 ? ` (${count})` : ''}
  </span>
{/if}
