<script lang="ts">
  import type { PortfolioStore } from '../../stores/portfolio.svelte';
  import OverviewTab from '../overview/overview-tab.svelte';
  import UnitsTab from './units-tab.svelte';
  import CriteriaGrid from './criteria-grid.svelte';
  import AchievedTab from './achieved-tab.svelte';

  // The portfolio's one progress page: the overview (overall %, actual vs expected, status breakdown, one card per
  // qualification), then the units list, then a "Criteria map | Achieved" switch. Only the chosen segment is mounted,
  // so the criteria grid is built when someone asks for it.
  interface Props {
    store: PortfolioStore;
    mode: 'staff' | 'learner';
    qualHref: (qualEnrolmentId: string) => string;
    unitHref: (qualEnrolmentId: string, unitId: string) => string;
    onEditDates?: (qualEnrolmentId: string) => void;
    segment?: 'map' | 'achieved';
  }
  let { store, mode, qualHref, unitHref, onEditDates, segment = $bindable('map') }: Props = $props();

  const SEGMENTS = [
    { value: 'map', label: 'Criteria map' },
    { value: 'achieved', label: 'Achieved' }
  ] as const;
</script>

<div class="space-y-8">
  <OverviewTab {store} {mode} {qualHref} {unitHref} {onEditDates} />

  <section class="space-y-3" aria-labelledby="progress-units-heading">
    <h2 id="progress-units-heading" class="text-base font-semibold">Units</h2>
    <UnitsTab {store} {unitHref} />
  </section>

  <section class="space-y-3" aria-label="Criteria map and achieved units">
    <div role="group" aria-label="Show" class="inline-flex max-w-full rounded-lg bg-(--muted) p-1">
      {#each SEGMENTS as s (s.value)}
        <button
          type="button"
          aria-pressed={segment === s.value}
          class="rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap {segment === s.value
            ? 'bg-(--background) shadow-sm'
            : 'text-(--muted-foreground) hover:text-(--foreground)'}"
          onclick={() => (segment = s.value)}
        >
          {s.label}
        </button>
      {/each}
    </div>
    <div class="min-w-0 overflow-x-auto">
      {#if segment === 'map'}<CriteriaGrid {store} />{:else}<AchievedTab {store} />{/if}
    </div>
  </section>
</div>
