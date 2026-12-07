<script lang="ts">
  import * as Dialog from '@cio/ui/base/dialog';
  import * as Select from '@cio/ui/base/select';
  import { Button } from '@cio/ui/base/button';
  import {
    learnerManagementApi,
    type CourseTutorRef,
    type LearnerCoursesView
  } from '$features/learner-management/api/learner-management.svelte';
  import { snackbar } from '$features/ui/snackbar/store';
  import CourseTutorRow from './course-tutor-row.svelte';
  import AddTutorToCourseDialog from './add-tutor-to-course-dialog.svelte';

  // Admin "Manage courses" for ONE learner: each enrolled course with its own tutor, add a course, remove a
  // course (work is kept — the enrolment is withdrawn, not deleted). Save sends the full desired list.

  interface Props {
    open: boolean;
    memberId: number | null;
    learnerName: string;
    onDone?: () => void;
  }

  interface DraftRow {
    courseId: string;
    title: string;
    tutorId: string;
    /** Re-added in this session from a previously-withdrawn enrolment. */
    restored: boolean;
    suggested: { tutorId: string; name: string | null } | null;
    /** The tutor the learner has on this course right now (null for newly added rows). */
    original: CourseTutorRef | null;
  }

  let { open = $bindable(), memberId, learnerName, onDone }: Props = $props();

  let view = $state<LearnerCoursesView | null>(null);
  let draft = $state<DraftRow[]>([]);
  let teams = $state<Record<string, CourseTutorRef[]>>({});
  let titles = $state<Record<string, string>>({});
  let previously = $state<Record<string, boolean>>({});
  let loading = $state(false);
  let loadError = $state('');
  let saveError = $state('');
  let conflict = $state(false);
  let saving = $state(false);
  let addCourseValue = $state('');
  let posting = $state(false);
  let loadSeq = 0;
  let namedIds = $state<string[]>([]);

  let removeId = $state<string | null>(null);
  let showRemove = $state(false);
  let addTutorFor = $state<string | null>(null);
  let showAddTutor = $state(false);

  // The course tutor shown for a course: prefer a non-apprenticeship tutor (the named tutor covers every course anyway).
  function pickCourseTutor(tutors: CourseTutorRef[]): CourseTutorRef | null {
    return tutors.find((t) => !namedIds.includes(t.tutorId)) ?? tutors[0] ?? null;
  }

  async function load() {
    if (memberId == null) return;
    const mine = ++loadSeq;
    loading = true;
    loadError = '';
    saveError = '';
    conflict = false;
    const res = await learnerManagementApi.getLearnerCourses(memberId);
    if (mine !== loadSeq) return; // a newer load (other learner / refresh) superseded this one
    loading = false;
    if (!res.ok) {
      loadError = res.message;
      view = null;
      return;
    }
    const v = res.data;
    view = v;
    namedIds = v.namedTutorIds ?? [];
    const t: Record<string, CourseTutorRef[]> = {};
    const ti: Record<string, string> = {};
    const pe: Record<string, boolean> = {};
    for (const c of v.courses) {
      t[c.courseId] = c.teamTutors;
      ti[c.courseId] = c.title;
      pe[c.courseId] = c.status === 'withdrawn';
    }
    for (const a of v.assignable) {
      t[a.courseId] = a.teamTutors;
      ti[a.courseId] = a.title;
      pe[a.courseId] = a.previouslyEnrolled;
    }
    teams = t;
    titles = ti;
    previously = pe;
    draft = v.courses
      .filter((c) => c.status === 'enrolled')
      .map((c) => ({
        courseId: c.courseId,
        title: c.title,
        tutorId: pickCourseTutor(c.tutors)?.tutorId ?? '',
        restored: false,
        suggested: null,
        original: pickCourseTutor(c.tutors)
      }));
  }

  // Load each time the dialog opens for a learner.
  $effect(() => {
    if (open && memberId != null) {
      draft = [];
      view = null;
      teams = {};
      titles = {};
      previously = {};
      loadError = '';
      saveError = '';
      conflict = false;
      addCourseValue = '';
      load();
    } else if (!open) {
      loadSeq++; // drop any in-flight response
    }
  });

  function allTutorName(id: string): string {
    for (const list of Object.values(teams)) {
      const t = list.find((x) => x.tutorId === id);
      if (t?.name) return t.name;
    }
    for (const c of view?.courses ?? []) {
      const t = c.tutors.find((x) => x.tutorId === id);
      if (t?.name) return t.name;
    }
    return 'The named tutor';
  }

  const activeTeam = (courseId: string) => (teams[courseId] ?? []).filter((t) => t.status !== 'DEACTIVATED');

  // The learner's current tutor = the tutor on their first existing course row.
  const currentTutor = $derived.by(() => {
    for (const r of draft) {
      if (!r.tutorId) continue;
      const ref = (teams[r.courseId] ?? []).find((t) => t.tutorId === r.tutorId);
      if (ref && ref.status !== 'DEACTIVATED') return { tutorId: ref.tutorId, name: ref.name };
    }
    return null;
  });

  const available = $derived.by(() => {
    const inDraft = new Set(draft.map((d) => d.courseId));
    return Object.keys(titles)
      .filter((id) => !inDraft.has(id))
      .map((id) => ({ courseId: id, title: titles[id], previouslyEnrolled: !!previously[id] }))
      .sort((a, b) => a.title.localeCompare(b.title));
  });

  function addCourse(courseId: string) {
    if (!courseId || draft.some((d) => d.courseId === courseId)) return;
    const ct = currentTutor;
    const onTeam = ct ? activeTeam(courseId).some((t) => t.tutorId === ct.tutorId) : false;
    draft = [
      ...draft,
      {
        courseId,
        title: titles[courseId] ?? 'Course',
        tutorId: ct && onTeam ? ct.tutorId : '',
        restored: !!previously[courseId],
        suggested: ct && !onTeam ? ct : null,
        original: null
      }
    ];
    addCourseValue = '';
  }

  function askRemove(courseId: string) {
    removeId = courseId;
    showRemove = true;
  }
  function confirmRemove() {
    // A course removed here can be added back from the picker (it was enrolled, so work is restored).
    if (removeId) {
      previously = { ...previously, [removeId]: true };
      draft = draft.filter((d) => d.courseId !== removeId);
    }
    showRemove = false;
    removeId = null;
  }
  const removeTitle = $derived(removeId ? (titles[removeId] ?? 'this course') : 'this course');
  const removingLast = $derived(draft.length === 1 && !!removeId);

  function openAddTutor(courseId: string) {
    addTutorFor = courseId;
    showAddTutor = true;
  }
  function onTutorAdded(courseId: string, team: CourseTutorRef[], tutorId: string) {
    teams = { ...teams, [courseId]: team };
    draft = draft.map((d) => (d.courseId === courseId ? { ...d, tutorId, suggested: null } : d));
  }
  async function addSuggested(row: DraftRow) {
    if (!row.suggested || posting) return;
    posting = true;
    const res = await learnerManagementApi.addTutorToCourse(row.courseId, row.suggested.tutorId);
    posting = false;
    if (!res.ok) {
      snackbar.error(res.message);
      return;
    }
    onTutorAdded(row.courseId, res.data, row.suggested.tutorId);
  }

  const allHaveTutor = $derived(draft.every((d) => !!d.tutorId));
  const changed = $derived.by(() => {
    if (!view) return false;
    const orig = new Map(
      view.courses
        .filter((c) => c.status === 'enrolled')
        .map((c) => [c.courseId, pickCourseTutor(c.tutors)?.tutorId ?? ''])
    );
    if (orig.size !== draft.length) return true;
    return draft.some((d) => orig.get(d.courseId) !== d.tutorId);
  });
  const canSave = $derived(!!view && !loading && !saving && allHaveTutor && changed && draft.length <= 50);

  async function save() {
    if (!canSave || memberId == null || !view) return;
    saving = true;
    saveError = '';
    conflict = false;
    try {
      const res = await learnerManagementApi.setLearnerCourses(
        memberId,
        view.version,
        draft.map((d) => ({ courseId: d.courseId, tutorId: d.tutorId }))
      );
      if (res.ok) {
        snackbar.success('Courses updated');
        open = false;
        onDone?.();
      } else {
        if (res.conflict) {
          // Stale version: reload the fresh view, then say so.
          await load();
          saveError = 'Someone else changed this learner — reloaded. Review the courses and save again.';
          conflict = true;
        } else {
          saveError = res.message;
          conflict = false;
        }
      }
    } finally {
      saving = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[90vh] w-full max-w-lg overflow-y-auto [&>*]:min-w-0">
    <Dialog.Header>
      <Dialog.Title>Manage courses</Dialog.Title>
      <Dialog.Description>
        {learnerName || 'This learner'} — choose their courses and the tutor for each one.
      </Dialog.Description>
    </Dialog.Header>

    {#if loading}
      <p class="ui:text-muted-foreground py-6 text-center text-sm">Loading…</p>
    {:else if loadError}
      <div class="space-y-2 py-4 text-center">
        <p class="text-sm text-red-600" role="alert">{loadError}</p>
        <Button variant="outline" size="sm" onclick={load}>Try again</Button>
      </div>
    {:else if view}
      <div class="space-y-3">
        {#if namedIds.length > 0}
          <p class="ui:bg-muted/40 rounded-md border p-3 text-xs">
            {namedIds.map((id) => allTutorName(id)).join(', ')} is this learner's apprenticeship tutor and stays linked for
            all courses — they can't be limited to one course here. Choosing a course tutor below doesn't change the apprenticeship
            tutor.
          </p>
        {/if}
        {#if draft.length === 0}
          <p class="ui:text-muted-foreground rounded-md border border-dashed p-4 text-center text-sm">
            No courses. Add one below — earlier work is restored if they were enrolled before.
          </p>
        {/if}

        {#each draft as row (row.courseId)}
          <CourseTutorRow
            id={`mlc-tutor-${row.courseId}`}
            title={row.title}
            bind:tutorId={row.tutorId}
            teamTutors={teams[row.courseId] ?? []}
            original={row.original}
            suggested={row.suggested}
            note={row.restored ? 'Previously enrolled — work will be restored' : ''}
            disabled={saving || posting}
            onAddTutor={() => openAddTutor(row.courseId)}
            onAddSuggested={() => addSuggested(row)}
            onRemove={() => askRemove(row.courseId)}
          />
        {/each}

        <div class="space-y-1">
          <label for="mlc-add-course" class="text-sm font-medium">Add course</label>
          <Select.Root
            type="single"
            value={addCourseValue}
            onValueChange={(v) => addCourse(v)}
            disabled={saving || available.length === 0}
          >
            <Select.Trigger id="mlc-add-course" class="ui:w-full">
              {available.length === 0 ? 'No other courses available' : 'Add a course…'}
            </Select.Trigger>
            <Select.Content>
              {#each available as c (c.courseId)}
                <Select.Item value={c.courseId}>
                  {c.title}{c.previouslyEnrolled ? ' — previously enrolled, work will be restored' : ''}
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>

        {#if saveError}
          <div class="space-y-2 rounded-md border border-red-300 p-3" role="alert">
            <p class="text-sm text-red-600">{saveError}</p>
            {#if conflict}
              <Button variant="outline" size="sm" onclick={load}>Refresh</Button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <Dialog.Footer class="mt-4">
      <Button variant="outline" onclick={() => (open = false)} disabled={saving}>Cancel</Button>
      <Button onclick={save} loading={saving} disabled={!canSave}>Save courses</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={showRemove}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Remove {removeTitle}?</Dialog.Title>
      <Dialog.Description>
        Their work, marks and progress are kept. Adding the course back restores them.
      </Dialog.Description>
    </Dialog.Header>
    {#if removingLast}
      <p class="text-sm text-amber-700 dark:text-amber-400">
        This is their only course. After saving they will have no courses and no tutor, and can't open any course
        content until one is added again.
      </p>
    {/if}
    <Dialog.Footer class="mt-2">
      <Button variant="outline" onclick={() => (showRemove = false)}>Keep course</Button>
      <Button variant="destructive" onclick={confirmRemove}>Remove course</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<AddTutorToCourseDialog
  bind:open={showAddTutor}
  courseId={addTutorFor}
  courseTitle={addTutorFor ? (titles[addTutorFor] ?? '') : ''}
  onAdded={onTutorAdded}
/>
