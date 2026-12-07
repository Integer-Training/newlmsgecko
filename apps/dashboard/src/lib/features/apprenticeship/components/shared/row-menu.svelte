<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as DropdownMenu from '@cio/ui/base/dropdown-menu';
  import { Button } from '@cio/ui/base/button';
  import EllipsisVerticalIcon from '@lucide/svelte/icons/ellipsis-vertical';

  // The "⋮" more-actions menu for a table row (one primary button beside it; everything else lives in here).
  // The wrapper swallows clicks so opening the menu never triggers a clickable row's own handler.
  interface Props {
    label: string;
    children: Snippet;
  }
  let { label, children }: Props = $props();
</script>

<div role="presentation" onclick={(e) => e.stopPropagation()}>
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button {...props} variant="ghost" size="icon" class="size-8" aria-label={label}>
          <EllipsisVerticalIcon class="size-4" />
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {@render children()}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>
