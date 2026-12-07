<script lang="ts">
  // Visible "1,234 / 20,000" counter under a length-limited textarea. Turns red when over (or at) the limit.
  interface Props {
    value: string;
    max: number;
  }
  let { value, max }: Props = $props();
  const count = $derived((value ?? '').length);
</script>

<p class="text-right text-xs {count >= max ? 'text-(--destructive)' : 'text-(--muted-foreground)'}" aria-live="polite">
  {count.toLocaleString('en-GB')} / {max.toLocaleString('en-GB')}
</p>
