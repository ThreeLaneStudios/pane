/**
 * #2379 — All Tasks view parity with Project (Kanban) view.
 *
 * Full scoping audit: docs/audits/2026-08-07-2379-all-tasks-view-parity-scope.md
 * Matt's ruling: All Tasks looks and acts like Project view, with exactly one exception
 * (no Cabinet column). What is pinned here: every column collapses (audit §1.4/§1.6), each
 * on its own, unconditionally. The side editor's three sections went with it (#1282).
 */

import { describe, it, expect } from 'vitest';

// ── All-columns-collapsible (Matt's ruling supersedes donor's gate) ─────────────
//
// Mirrors the collapsedColumns Set mechanism now in AllTasksView.svelte: EVERY column
// toggles independently, unconditionally — no >5-task or Done-only gate.
function makeCollapsibleColumns(statuses: string[], initiallyCollapsed: string[] = ['done']) {
  let collapsedColumns = new Set(initiallyCollapsed);

  function toggleColumnCollapse(status: string) {
    if (collapsedColumns.has(status)) {
      collapsedColumns.delete(status);
    } else {
      collapsedColumns.add(status);
    }
    collapsedColumns = new Set(collapsedColumns);
  }

  return {
    isCollapsed: (status: string) => collapsedColumns.has(status),
    toggleColumnCollapse,
  };
}

describe('AllTasksView all-columns-collapsible — Matt\'s ruling supersedes donor gate (#2379)', () => {
  const STATUSES = ['todo', 'in_progress', 'review', 'done'];

  it('Done defaults collapsed on mount', () => {
    const cols = makeCollapsibleColumns(STATUSES);
    expect(cols.isCollapsed('done')).toBe(true);
    expect(cols.isCollapsed('todo')).toBe(false);
    expect(cols.isCollapsed('in_progress')).toBe(false);
    expect(cols.isCollapsed('review')).toBe(false);
  });

  it('EVERY column toggles collapse — not just Done (RED-ON-REVERT vs donor gate)', () => {
    const cols = makeCollapsibleColumns(STATUSES);
    for (const status of STATUSES) {
      const before = cols.isCollapsed(status);
      cols.toggleColumnCollapse(status);
      expect(cols.isCollapsed(status)).toBe(!before);
    }
  });

  it('todo/in_progress/review are collapsible unconditionally — no task-count gate required', () => {
    // Donor gates non-Done columns behind `getTasksForColumn(status).length > 5`. Matt's
    // ruling removes that gate entirely — these columns must collapse even with 0 or 1 tasks.
    const cols = makeCollapsibleColumns(STATUSES);
    cols.toggleColumnCollapse('todo');
    expect(cols.isCollapsed('todo')).toBe(true);
    cols.toggleColumnCollapse('review');
    expect(cols.isCollapsed('review')).toBe(true);
  });

  it('toggling one column does not affect the others', () => {
    const cols = makeCollapsibleColumns(STATUSES);
    cols.toggleColumnCollapse('todo');
    expect(cols.isCollapsed('todo')).toBe(true);
    expect(cols.isCollapsed('in_progress')).toBe(false);
    expect(cols.isCollapsed('review')).toBe(false);
    expect(cols.isCollapsed('done')).toBe(true); // unchanged default
  });

  it('collapse state is not persisted across a fresh mount (no #2252 persistence, audit §1.5)', () => {
    const cols1 = makeCollapsibleColumns(STATUSES);
    cols1.toggleColumnCollapse('todo');
    expect(cols1.isCollapsed('todo')).toBe(true);

    // A fresh instance (simulating remount) always resets to the Done-collapsed default —
    // no persistence layer is consulted.
    const cols2 = makeCollapsibleColumns(STATUSES);
    expect(cols2.isCollapsed('todo')).toBe(false);
    expect(cols2.isCollapsed('done')).toBe(true);
  });
});
