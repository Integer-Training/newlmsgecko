<script lang="ts">
  import * as Dialog from '@cio/ui/base/dialog';
  import { Button } from '@cio/ui/base/button';
  import PersonPicker from '$features/allocation/components/person-picker.svelte';
  import { allocationApi, type AssignablePerson } from '$features/allocation/api/allocation.svelte';
  import {
    learnerManagementApi,
    type CourseTutorRef
  } from '$features/learner-management/api/learner-management.svelte';

  // "Add a tutor to this course…" — pick an existing org tutor and put them on the course's team, so they can
  // then be chosen for a learner on that course. Idempotent on the server.

  interface Props {
    open: boolean;
    courseId: string | null;
    courseTitle: string;
    /** Called with the course's fresh team list and the tutor that was added. */
    onAdded: (courseId: string, team: CourseTutorRef[], tutorId: string) => void;
  }

  let { open = $bindable(), courseId, courseTitle, onAdded }: Props = $props();

  let target = $state<AssignablePerson | null>(null);
  let busy = $state(false);
  let error = $state('');

  $effect(() => {
    if (open) {
      target = null;
      error = '';
    }
  });

  const searchTutors = (q: string) => allocationApi.searchPeople('tutor', q);

  async function submit() {
    if (!courseId || !target || busy) return;
    busy = true;
    error = '';
    try {
      const res = await learnerManagementApi.addTutorToCourse(courseId, target.userId);
      if (res.ok) {
        onAdded(courseId, res.data, target.userId);
        open = false;
      } else {
        error = res.message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85vh] w-full max-w-md overflow-y-auto [&>*]:min-w-0">
    <Dialog.Header>
      <Dialog.Title>Add a tutor to this course</Dialog.Title>
      <Dialog.Description>
        {courseTitle || 'This course'} — the tutor joins the course team, so they can be chosen for its learners.
      </Dialog.Description>
    </Dialog.Header>
    <div class="space-y-3">
      <div class="space-y-1">
        <label for="add-team-tutor" class="text-sm font-medium">Tutor</label>
        <PersonPicker
          id="add-team-tutor"
          placeholder="Search tutors by name or email"
          bind:selected={target}
          search={searchTutors}
        />
      </div>
      {#if error}
        <p class="text-sm text-red-600" role="alert">{error}</p>
      {/if}
      <Dialog.Footer class="pt-2">
        <Button variant="outline" onclick={() => (open = false)} disabled={busy}>Cancel</Button>
        <Button onclick={submit} loading={busy} disabled={!target || busy}>Add to course</Button>
      </Dialog.Footer>
    </div>
  </Dialog.Content>
</Dialog.Root>
