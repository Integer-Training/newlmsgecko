<script lang="ts">
  import * as Sidebar from '@cio/ui/base/sidebar';
  import TutorSidebar from '$features/caseload/components/tutor-sidebar.svelte';
  import NotificationBell from '$features/notifications/components/notification-bell.svelte';

  let { children } = $props();
</script>

<Sidebar.Provider>
  <TutorSidebar />

  <!-- min-w-0: let wide content (tables) scroll inside the page instead of stretching the whole layout sideways. -->
  <Sidebar.Inset class="ui:min-w-0">
    <header class="flex h-12 items-center gap-2 border-b px-4">
      <Sidebar.Trigger />
      <span class="grow"></span>
      <NotificationBell />
    </header>

    <div class="mx-auto w-full max-w-6xl p-4 md:p-6">
      {@render children?.()}
    </div>
  </Sidebar.Inset>
</Sidebar.Provider>
