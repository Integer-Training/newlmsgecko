<script lang="ts">
  import * as Dialog from '@cio/ui/base/dialog';
  import { Button } from '@cio/ui/base/button';

  // A small in-app confirmation (used instead of the native confirm()). The caller does the work in onConfirm and
  // closes it (open = false) when done; while `busy` the buttons are disabled so it cannot be fired twice.
  interface Props {
    open: boolean;
    title: string;
    description?: string;
    confirmLabel?: string;
    destructive?: boolean;
    busy?: boolean;
    onConfirm: () => void | Promise<void>;
  }
  let {
    open = $bindable(),
    title,
    description = '',
    confirmLabel = 'Confirm',
    destructive = false,
    busy = false,
    onConfirm
  }: Props = $props();
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{title}</Dialog.Title>
      {#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
    </Dialog.Header>
    <Dialog.Footer class="mt-4">
      <Button variant="outline" disabled={busy} onclick={() => (open = false)}>Cancel</Button>
      <Button
        variant={destructive ? 'destructive' : 'default'}
        loading={busy}
        disabled={busy}
        onclick={() => onConfirm()}>{confirmLabel}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
