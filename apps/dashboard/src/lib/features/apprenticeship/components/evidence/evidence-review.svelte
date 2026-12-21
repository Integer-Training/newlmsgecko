<script lang="ts">
  import CharCount from '../shared/char-count.svelte';
  import { Button } from '@cio/ui/base/button';
  import { Textarea } from '@cio/ui/base/textarea';
  import * as Table from '@cio/ui/base/table';
  import FileIcon from '@lucide/svelte/icons/file';
  import DownloadIcon from '@lucide/svelte/icons/download';
  import MessageSquareIcon from '@lucide/svelte/icons/message-square-text';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import { APPR_FEEDBACK_MAX } from '@cio/utils/constants/apprenticeship';
  import { snackbar } from '$features/ui/snackbar/store';
  import {
    evidenceApi,
    mappedFromTree,
    type EvidenceDetail,
    type PickerQualification,
    type UploadedFile
  } from '../../api/evidence.svelte';
  import { APPR_PROGRAMME_TYPE_LABELS } from '@cio/utils/constants/apprenticeship';
  import ProgrammeName from '../shared/programme-name.svelte';
  import CriteriaPicker from './criteria-picker.svelte';
  import EvidenceNotes from './evidence-notes.svelte';
  import FeedbackUpload from './feedback-upload.svelte';
  import FeedbackFiles from './feedback-files.svelte';
  import EvidenceStatusChip from '../shared/evidence-status-chip.svelte';
  import { fmtBytes, fmtDate, fmtMinutes } from '../shared/format';

  // View / review one piece of evidence. When the viewer can review, the criteria become an editable selection (the
  // tutor confirms or edits the learner's proposal) and Pass / Refer send it with optional written feedback and feedback documents.

  interface Props {
    detail: EvidenceDetail;
    tree: PickerQualification[];
    metIds?: Set<string> | null;
    learnerName?: string | null;
    onEdit: () => void;
    /** The apprentice is at end-point assessment: no editing. */
    editBlocked?: boolean;
    /** After a review or a note: the parent refetches counts / queue. `closed` = the review decision was made. */
    onChanged: (opts: { reviewed: boolean }) => void;
    onNoteAdded: (note: EvidenceDetail['notes'][number]) => void;
  }
  let {
    detail,
    tree,
    metIds = null,
    learnerName = null,
    onEdit,
    editBlocked = false,
    onChanged,
    onNoteAdded
  }: Props = $props();

  const ev = $derived(detail.evidence);
  const mappedIds = $derived(detail.criteria.flatMap((q) => q.units.flatMap((u) => u.criteria.map((c) => c.id))));

  // Where the piece lives and which qualifications it is mapped to (the API's list, else read from the picker tree).
  const mapped = $derived(
    detail.mappedQualifications?.length ? detail.mappedQualifications : mappedFromTree(tree, mappedIds)
  );
  const homeEnrolmentId = $derived(
    mapped.find((m) => m.programmeId === ev.programmeId)?.enrolmentId ?? detail.enrolmentId
  );
  const mappedBoth = $derived(new Set(mapped.map((m) => m.type)).size > 1);

  // svelte-ignore state_referenced_locally
  let selected = $state<string[]>([...mappedIds]);
  let note = $state('');
  let busy = $state<'ACCEPT' | 'REFER' | null>(null);
  let error = $state<string | null>(null);
  // Working list of feedback documents for this decision: seeded from what is already attached (a re-review of
  // resubmitted evidence) so the first new upload does not drop the old ones; only sent when the user changed it.
  // svelte-ignore state_referenced_locally
  const initialFeedback = (detail.evidence.feedbackFiles ?? []).map((f) => ({
    key: f.key,
    name: f.name,
    size: f.size ?? 0,
    type: f.type ?? ''
  }));
  // svelte-ignore state_referenced_locally
  let feedbackUploads = $state<UploadedFile[]>(initialFeedback.map((f) => ({ ...f })));
  const feedbackChanged = $derived(
    feedbackUploads.length !== initialFeedback.length ||
      feedbackUploads.some((f, i) => f.key !== initialFeedback[i]?.key)
  );
  let uploading = $state(false);
  // Add / replace after a decision (starts from what is already attached).
  // svelte-ignore state_referenced_locally
  let replaceFiles = $state<UploadedFile[]>(
    (detail.evidence.feedbackFiles ?? []).map((f) => ({
      key: f.key,
      name: f.name,
      size: f.size ?? 0,
      type: f.type ?? ''
    }))
  );
  let replaceUploading = $state(false);
  let replaceSaving = $state(false);
  let replaceError = $state<string | null>(null);

  // Any staff with access (feedback documents, notes, the criteria view); `canReview` is narrower: a decision can be made
  // now (SUBMITTED for the tutor / admin, ACCEPTED → Referred for an admin only — the API enforces both).
  const isStaff = $derived(detail.permissions.canFeedback ?? detail.permissions.canReview);
  const canDecide = $derived(detail.permissions.canReview);
  const decided = $derived(ev.status === 'ACCEPTED' || ev.status === 'REFERRED');
  const feedbackFiles = $derived(ev.feedbackFiles ?? []);
  const reviewing = $derived(canDecide && ev.status === 'SUBMITTED');
  // An admin may reopen a passed piece (ACCEPTED → REFERRED).
  const canReopen = $derived(canDecide && ev.status === 'ACCEPTED');
  let reopenOpen = $state(false);
  // The tutor's written feedback = the latest GENERAL note by someone other than the learner, written at a decision.
  const feedbackNote = $derived(
    [...detail.notes]
      .reverse()
      .find(
        (n) =>
          n.kind === 'GENERAL' &&
          (n.statusAtTime === 'ACCEPTED' || n.statusAtTime === 'REFERRED') &&
          n.authorId !== ev.learnerId
      ) ?? null
  );
  // Resubmitted after a review: the old feedback still shows, labelled as such.
  const showFeedbackCard = $derived(decided || (ev.status === 'SUBMITTED' && feedbackFiles.length > 0));
  const feedbackTitle = $derived(decided ? 'Tutor feedback' : 'Feedback from last review');

  async function saveReplace() {
    if (replaceSaving || replaceUploading) return;
    replaceSaving = true;
    replaceError = null;
    const res = await evidenceApi.setFeedbackFiles(ev.id, replaceFiles);
    replaceSaving = false;
    if (!res.ok) {
      replaceError = res.error;
      return;
    }
    snackbar.success('Feedback documents saved');
    onChanged({ reviewed: false });
  }

  async function decide(decision: 'ACCEPT' | 'REFER') {
    // (also used by the admin's "Change decision → Refer" on a passed piece)
    if (busy) return;
    busy = decision;
    error = null;
    const res = await evidenceApi.review(ev.id, {
      decision,
      criterionIds: selected,
      ...(note.trim() ? { note: { body: note.trim(), kind: 'GENERAL' as const } } : {}),
      ...(feedbackChanged ? { feedbackFiles: feedbackUploads } : {})
    });
    busy = null;
    if (!res.ok) {
      error = res.error;
      return;
    }
    snackbar.success(decision === 'ACCEPT' ? 'Evidence passed' : 'Evidence referred back');
    note = '';
    reopenOpen = false;
    onChanged({ reviewed: true });
  }
</script>

<div class="space-y-5 px-4 pb-6">
  <div class="flex flex-wrap items-center gap-2">
    <EvidenceStatusChip status={ev.status} />
    {#if detail.permissions.canEdit && !editBlocked}
      <Button variant="outline" size="sm" class="ml-auto" onclick={onEdit}>
        <PencilIcon size={14} class="mr-1" /> Edit
      </Button>
    {/if}
  </div>

  {#if showFeedbackCard}
    <section
      class="space-y-3 rounded-lg border-2 border-sky-300 bg-sky-50 p-3.5 dark:border-sky-700 dark:bg-sky-950/40"
      aria-label={feedbackTitle}
    >
      <div class="flex flex-wrap items-center gap-2">
        <MessageSquareIcon size={16} class="shrink-0" aria-hidden="true" />
        <h3 class="text-sm font-semibold">{feedbackTitle}</h3>
        <EvidenceStatusChip status={ev.status} />
        {#if ev.status === 'SUBMITTED'}<span class="text-xs text-(--muted-foreground)">Resubmitted for marking</span
          >{/if}
      </div>
      {#if feedbackNote}
        <p class="text-sm break-words whitespace-pre-wrap">{feedbackNote.body}</p>
        <p class="text-xs text-(--muted-foreground)">
          {feedbackNote.authorName ?? 'Your tutor'} · {fmtDate(feedbackNote.createdAt)}
        </p>
      {:else if feedbackFiles.length === 0}
        <p class="text-sm text-(--muted-foreground)">No written feedback or documents were added.</p>
      {/if}
      <FeedbackFiles evidenceId={ev.id} files={feedbackFiles} />
    </section>
  {/if}

  {#if mappedBoth}
    <p
      role="note"
      class="rounded-md border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900 dark:border-violet-900 dark:bg-violet-950 dark:text-violet-100"
    >
      Mapped in both {APPR_PROGRAMME_TYPE_LABELS.DIPLOMA} and {APPR_PROGRAMME_TYPE_LABELS.STANDARD}
      {#if detail.permissions.canReview}— your decision applies to every mapped criterion{/if}
    </p>
  {/if}

  <Table.Root>
    <Table.Body>
      {#if learnerName}
        <Table.Row><Table.Head class="w-36">Learner</Table.Head><Table.Cell>{learnerName}</Table.Cell></Table.Row>
      {/if}
      <Table.Row><Table.Head class="w-36">Type</Table.Head><Table.Cell>{ev.typeLabel}</Table.Cell></Table.Row>
      {#if mappedBoth}
        <Table.Row>
          <Table.Head class="w-36">Counts towards</Table.Head>
          <Table.Cell>
            <span class="flex flex-col gap-1">
              {#each mapped.filter((m) => m.criterionCodes.length > 0) as m (m.enrolmentId)}
                <ProgrammeName type={m.type} title={m.title} count={m.criterionCodes.length} />
              {/each}
            </span>
          </Table.Cell>
        </Table.Row>
      {/if}
      <Table.Row>
        <Table.Head>Time</Table.Head>
        <Table.Cell>
          {fmtMinutes(ev.minutes)}
          {#if ev.includeOtj}<span class="text-(--muted-foreground)"> · counts towards off-the-job hours</span>{/if}
        </Table.Cell>
      </Table.Row>
      <Table.Row><Table.Head>Added</Table.Head><Table.Cell>{fmtDate(ev.createdAt)}</Table.Cell></Table.Row>
      <Table.Row>
        <Table.Head>Details</Table.Head>
        <Table.Cell class="whitespace-pre-wrap">{ev.details || '—'}</Table.Cell>
      </Table.Row>
    </Table.Body>
  </Table.Root>

  <section class="space-y-1.5" aria-label="Files">
    <div class="flex items-center justify-between gap-2">
      <h3 class="text-sm font-semibold">Files</h3>
      {#if isStaff && ev.files.length > 1}
        <Button
          variant="outline"
          size="sm"
          class="min-h-11"
          onclick={() =>
            evidenceApi.openFiles(
              ev.id,
              ev.files.map((f) => f.key)
            )}
        >
          <DownloadIcon size={14} class="mr-1" aria-hidden="true" /> Download all
        </Button>
      {/if}
    </div>
    {#if ev.files.length === 0}
      <p class="text-sm text-(--muted-foreground)">No files attached.</p>
    {:else}
      <ul class="space-y-1">
        {#each ev.files as f (f.key)}
          <li class="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              class="ui:text-primary inline-flex min-h-11 items-center gap-1.5 text-sm hover:underline"
              onclick={() => evidenceApi.openFile(ev.id, f.key)}
            >
              <FileIcon size={14} />
              {f.name}
              <span class="text-xs text-(--muted-foreground)">{fmtBytes(f.size)}</span>
            </button>
            <Button
              variant="outline"
              size="sm"
              class="min-h-11 min-w-11"
              aria-label="Download {f.name}"
              onclick={() => evidenceApi.openFile(ev.id, f.key)}
            >
              <DownloadIcon size={14} class="mr-1" aria-hidden="true" /> Download
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="space-y-2" aria-label="Criteria">
    <h3 class="text-sm font-semibold">
      Criteria {#if isStaff}<span class="font-normal text-(--muted-foreground)"
          >· confirm or edit the learner's selection</span
        >{/if}
    </h3>
    {#if isStaff}
      <CriteriaPicker
        {tree}
        bind:selected
        {metIds}
        idPrefix="rev-crit"
        disabled={busy !== null || !reviewing}
        pairPrompt={false}
      />
    {:else if detail.criteria.length === 0}
      <p class="text-sm text-(--muted-foreground)">No criteria mapped.</p>
    {:else}
      {#each detail.criteria as q (q.id)}
        {#each q.units as u (u.id)}
          <div class="rounded-md border p-2.5">
            <p class="text-sm font-medium">{u.code ? `${u.code} · ` : ''}{u.title}</p>
            <ul class="mt-1 space-y-0.5 text-sm">
              {#each u.criteria as c (c.id)}
                <li>
                  <span class="font-medium">{c.code}</span> <span class="text-(--muted-foreground)">{c.text}</span>
                </li>
              {/each}
            </ul>
          </div>
        {/each}
      {/each}
    {/if}
  </section>

  {#if reviewing}
    <section class="space-y-3 rounded-lg border p-3.5" aria-label="Your feedback">
      <h3 class="text-sm font-semibold">Your feedback</h3>
      <div class="space-y-1.5">
        <label for="review-note" class="text-sm font-medium">Feedback to the learner (optional)</label>
        <Textarea id="review-note" class="min-h-[72px]!" maxlength={APPR_FEEDBACK_MAX} bind:value={note} />
        <CharCount value={note} max={APPR_FEEDBACK_MAX} />
      </div>
      <FeedbackUpload
        enrolmentId={homeEnrolmentId}
        evidenceId={ev.id}
        bind:files={feedbackUploads}
        bind:uploading
        disabled={busy !== null}
        idPrefix="rev-fb"
      />
      {#if error}
        <p
          role="alert"
          class="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
        >
          {error}
        </p>
      {/if}
      <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="outline"
          class="min-h-11"
          loading={busy === 'REFER'}
          disabled={busy !== null || uploading}
          onclick={() => decide('REFER')}
        >
          Refer
        </Button>
        <Button
          class="min-h-11"
          loading={busy === 'ACCEPT'}
          disabled={busy !== null || uploading || selected.length === 0}
          onclick={() => decide('ACCEPT')}
        >
          Pass
        </Button>
      </div>
      {#if uploading}
        <p class="text-right text-xs text-(--muted-foreground)" role="status">Waiting for uploads to finish…</p>
      {:else if selected.length === 0}
        <p class="text-right text-xs text-(--muted-foreground)">Select at least one criterion to pass.</p>
      {/if}
    </section>
  {:else if isStaff && decided}
    <section class="space-y-3 rounded-lg border p-3.5" aria-label="Feedback documents">
      <h3 class="text-sm font-semibold">Add / replace feedback document</h3>
      <FeedbackUpload
        enrolmentId={homeEnrolmentId}
        evidenceId={ev.id}
        bind:files={replaceFiles}
        bind:uploading={replaceUploading}
        disabled={replaceSaving}
        label="Add / replace feedback document"
        idPrefix="rep-fb"
      />
      {#if replaceError}<p role="alert" class="text-sm text-rose-600">{replaceError}</p>{/if}
      <div class="flex justify-end">
        <Button
          class="min-h-11"
          loading={replaceSaving}
          disabled={replaceSaving || replaceUploading}
          onclick={saveReplace}
        >
          Save feedback documents
        </Button>
      </div>
    </section>
    {#if canReopen}
      <section class="space-y-3 rounded-lg border p-3.5" aria-label="Change decision">
        {#if !reopenOpen}
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-sm text-(--muted-foreground)">Passed by mistake? Refer it back to the learner.</p>
            <Button variant="outline" class="min-h-11" onclick={() => (reopenOpen = true)}>
              Change decision → Refer
            </Button>
          </div>
        {:else}
          <div class="space-y-1.5">
            <label for="reopen-note" class="text-sm font-medium">Feedback to the learner (optional)</label>
            <Textarea id="reopen-note" class="min-h-[72px]!" maxlength={APPR_FEEDBACK_MAX} bind:value={note} />
            <CharCount value={note} max={APPR_FEEDBACK_MAX} />
          </div>
          {#if error}
            <p
              role="alert"
              class="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
            >
              {error}
            </p>
          {/if}
          <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" class="min-h-11" disabled={busy !== null} onclick={() => (reopenOpen = false)}>
              Cancel
            </Button>
            <Button
              class="min-h-11"
              loading={busy === 'REFER'}
              disabled={busy !== null}
              onclick={() => decide('REFER')}
            >
              Refer back to learner
            </Button>
          </div>
        {/if}
      </section>
    {/if}
  {/if}

  <EvidenceNotes evidenceId={ev.id} notes={detail.notes} onAdded={onNoteAdded} defaultOpen={isStaff} />
</div>
