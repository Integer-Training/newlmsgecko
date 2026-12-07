import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Layout guard for the wide apprenticeship staff tables (port §8.8). Real widths are checked in the browser
// (1280 / 1024 / 390); this keeps the structural rules from regressing: pinned actions column, truncated emails,
// low-priority columns collapsing on narrow screens, one primary action + a ⋮ menu where there are several actions.
const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('apprenticeship staff tables', () => {
  it.each(['learners', 'to-mark', 'programmes', 'task-plans', 'iqa'])('%s pins its actions column', (name) => {
    expect(read(`${name}.svelte`)).toContain('ui:sticky ui:right-0');
  });

  it('learners: email truncates, status/tutor collapse into the name cell on narrow screens', () => {
    const src = read('learners.svelte');
    expect(src).toMatch(/truncate[^"]*"[^>]*title=\{r\.learner\.email\}/);
    expect(src).toContain('hidden xl:table-cell">Status');
    expect(src).toContain('hidden 2xl:table-cell">Tutor');
    expect(src).toContain('<RowMenu');
  });

  it('multi-action rows use one primary button + the ⋮ menu', () => {
    expect(read('to-mark.svelte')).toContain('<RowMenu');
    expect(read('programmes.svelte')).toContain('<RowMenu');
    expect(readFileSync(new URL('../components/shared/row-menu.svelte', import.meta.url), 'utf8')).toContain(
      'ellipsis-vertical'
    );
  });
});
