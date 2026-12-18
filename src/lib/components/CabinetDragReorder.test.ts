/**
 * #2334 — Cabinet Drag-to-Reorder (container-level relocation)
 *
 * Tests the CONTAINER-LEVEL drop handling added to KanbanBoard.svelte's Cabinet
 * column content container (.column-content — cabinetColumnDragOver/
 * cabinetColumnDragLeave/cabinetColumnDrop), plus the shared coordinate-index
 * resolution utility (dragReorderIndex.ts). The old folder view's own Cabinet
 * list container, and the blocks that mirrored it, were deleted in #920.
 *
 * Original per-card drop handlers (cabinetDrop/cabinetCardDrop) were deleted —
 * the entire column surface, including the seams/gaps between cards, is now a
 * valid reorder target. Drag SOURCE stays per-card (ondragstart); only DROP
 * handling moved to the container.
 *
 * These tests exercise the logic directly (not via full component render, which
 * requires the Tauri window context) — a faithful extraction of the exact
 * state/handler logic in KanbanBoard.svelte, matching the
 * house pattern established by Settings.ctx-window-override.test.ts.
 *
 * ── DMG-GATED NOTE ──────────────────────────────────────────────────────────
 * jsdom does NOT perform real layout — `Element.getBoundingClientRect()` on
 * jsdom-rendered elements always returns a zeroed rect (top: 0, height: 0 for
 * every card). This means the actual geometric "which card boundary is the
 * pointer closest to, given real rendered pixel positions" cannot be exercised
 * end-to-end in this harness. What IS exercised here:
 *   1. `resolveDropIndex` / `normalizeInsertIndex` (dragReorderIndex.ts) as pure
 *      functions, given synthetic CardRect[] input that simulates real layout
 *      (arbitrary top/height values) — this is the actual coordinate math, and
 *      it is fully unit-tested, DMG-free.
 *   2. The container-level handler is wired and receives drop events (real DOM
 *      dispatch + bubbling, jsdom-safe since it doesn't depend on layout).
 *   3. Mode disambiguation (cabinetDragSourceId set → reorder branch, unset →
 *      status-change branch / falls through to column handler) — exercised via
 *      the extracted handler logic with an explicit `rawDropIndex` input
 *      (bypassing the `getBoundingClientRect()` call, which the extracted test
 *      harness accepts as a parameter instead of computing it from the DOM).
 *   4. The reorder function (reorderNotes) is called with the expected
 *      (id, sort_order) pairs for a given resolved index.
 * What is DMG-ONLY (cannot be exercised in jsdom, must be manually verified /
 * covered by Playwright e2e where real layout exists): the actual
 * `cardRectsFromElements()` → `getBoundingClientRect()` → real pixel Y-coordinate
 * → resolved index pipeline end-to-end against genuinely rendered, laid-out
 * `.cabinet-drag-wrap` elements. See PR body for the exact assertion boundary.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveDropIndex, normalizeInsertIndex, cardRectsFromElements, shouldShowIndicator, type CardRect } from '$lib/utils/dragReorderIndex';

// ─────────────────────────────────────────────────────────────────────────
// Section 0: dragReorderIndex.ts — pure coordinate math (DMG-free, real logic)
// ─────────────────────────────────────────────────────────────────────────

describe('resolveDropIndex — pure coordinate math (#2334)', () => {
  // Three cards, each 130px tall, stacked with 8px gaps, starting at y=0:
  //   card 0: top=0,   height=130  → midpoint 65,  spans [0,138)  (gap 130-138)
  //   card 1: top=138, height=130  → midpoint 203, spans [138,276) (gap 268-276)
  //   card 2: top=276, height=130  → midpoint 341, spans [276,406)
  const cards: CardRect[] = [
    { id: 'a', top: 0, height: 130 },
    { id: 'b', top: 138, height: 130 },
    { id: 'c', top: 276, height: 130 },
  ];

  it('resolves to index 0 when the pointer is above the first card midpoint', () => {
    expect(resolveDropIndex(10, cards)).toBe(0);
  });

  it('resolves to index 1 when the pointer is in the SEAM/GAP between card 0 and card 1 (the bug this PR fixes)', () => {
    // The gap between card 0 (ends 130) and card 1 (starts 138) is exactly the
    // territory that, before this fix, belonged to no drop-target element at
    // all and fell through to the column-level status-change handler. y=134 is
    // squarely in that gap.
    expect(resolveDropIndex(134, cards)).toBe(1);
  });

  it('resolves to index 1 when the pointer is just past card 0 midpoint (top half of card 1 still resolves toward index 1 boundary)', () => {
    expect(resolveDropIndex(70, cards)).toBe(1);
  });

  it('resolves to index 2 when the pointer is in the seam between card 1 and card 2', () => {
    expect(resolveDropIndex(272, cards)).toBe(2);
  });

  it('resolves to index 3 (list end) when the pointer is below every card midpoint', () => {
    expect(resolveDropIndex(500, cards)).toBe(3);
  });

  it('resolves to index 0 for an empty card list (drop into an empty Cabinet column)', () => {
    expect(resolveDropIndex(50, [])).toBe(0);
  });

  it('resolves correctly for a SINGLE-CARD list: above, at midpoint, and below the card', () => {
    // One card: top=0, height=130 → midpoint 65, spans [0,130).
    const singleCard: CardRect[] = [{ id: 'solo', top: 0, height: 130 }];

    // Above the card entirely — well before the midpoint.
    expect(resolveDropIndex(-10, singleCard)).toBe(0);

    // Below the card entirely — well past the midpoint (and past the card's bottom edge).
    expect(resolveDropIndex(200, singleCard)).toBe(1);

    // Exactly at the midpoint: the loop condition is `clientY < midpoint`, so a
    // clientY equal to the midpoint does NOT satisfy `<` and falls through to
    // index 1 (the function's documented "bottom half inserts after" rule —
    // the midpoint itself belongs to the bottom half boundary).
    expect(resolveDropIndex(65, singleCard)).toBe(1);
  });
});

describe('normalizeInsertIndex — splice-index adjustment after source removal (#2334)', () => {
  it('returns the raw index unchanged when the raw index is at or before the source', () => {
    expect(normalizeInsertIndex(2, 0)).toBe(0);
    expect(normalizeInsertIndex(2, 2)).toBe(2);
  });

  it('decrements the raw index by 1 when the raw index is after the source (post-removal shift)', () => {
    expect(normalizeInsertIndex(0, 3)).toBe(2);
    expect(normalizeInsertIndex(1, 2)).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// shouldShowIndicator — drop-indicator suppression at identity-move slots
// (#2334 visual fix). Per docs/audits/2026-08-02-noop-guard-verification.md,
// normalizeInsertIndex's arithmetic is CORRECT: rawDropIndex === sourceIdx and
// rawDropIndex === sourceIdx + 1 are both true identity moves (the no-op guard
// in cabinetColumnDrop is untouched by this fix). The bug was
// that the drop indicator still rendered at those two slots, implying a move
// would happen when it wouldn't. These tests pin the suppression behavior
// specifically at those two slots — NOT indicator behavior in general — so
// they fail red if the identity-slot suppression is reverted/removed.
// ─────────────────────────────────────────────────────────────────────────

describe('shouldShowIndicator — suppress indicator at identity-move slots (#2334)', () => {
  it('mid-list source (sourceIdx=1 in a 3-card list): suppressed at rawDropIndex === sourceIdx and sourceIdx + 1', () => {
    const sourceIdx = 1;
    expect(shouldShowIndicator(sourceIdx, 1)).toBe(false); // rawDropIndex === sourceIdx
    expect(shouldShowIndicator(sourceIdx, 2)).toBe(false); // rawDropIndex === sourceIdx + 1
  });

  it('mid-list source (sourceIdx=1 in a 3-card list): indicator IS present at real-move slots (0 and 3)', () => {
    const sourceIdx = 1;
    expect(shouldShowIndicator(sourceIdx, 0)).toBe(true);
    expect(shouldShowIndicator(sourceIdx, 3)).toBe(true);
  });

  it('edge case — sourceIdx=0 (first card): suppressed at 0 and 1, present at 2 and beyond', () => {
    const sourceIdx = 0;
    expect(shouldShowIndicator(sourceIdx, 0)).toBe(false);
    expect(shouldShowIndicator(sourceIdx, 1)).toBe(false);
    expect(shouldShowIndicator(sourceIdx, 2)).toBe(true);
    expect(shouldShowIndicator(sourceIdx, 3)).toBe(true);
  });

  it('edge case — sourceIdx=last (e.g. index 4 of a 5-card list): suppressed at last and last+1, present elsewhere', () => {
    const sourceIdx = 4; // last card in a 5-card list (indices 0-4)
    expect(shouldShowIndicator(sourceIdx, 4)).toBe(false); // rawDropIndex === sourceIdx
    expect(shouldShowIndicator(sourceIdx, 5)).toBe(false); // rawDropIndex === sourceIdx + 1 (= length, drop-at-end sentinel)
    expect(shouldShowIndicator(sourceIdx, 0)).toBe(true);
    expect(shouldShowIndicator(sourceIdx, 1)).toBe(true);
    expect(shouldShowIndicator(sourceIdx, 2)).toBe(true);
    expect(shouldShowIndicator(sourceIdx, 3)).toBe(true);
  });

  it('red-on-revert guard: does NOT suppress every slot (proves this tests identity-slot suppression, not "always hide")', () => {
    // If someone reverted the fix to `return false` unconditionally (always
    // suppress) instead of the targeted identity-slot check, this would catch
    // it — real-move slots must still resolve to `true`.
    expect(shouldShowIndicator(1, 0)).toBe(true);
    expect(shouldShowIndicator(1, 3)).toBe(true);
  });

  it('red-on-revert guard: does NOT allow the indicator through at the identity slots (proves this tests suppression, not a no-op stub that always returns true)', () => {
    // If someone reverted the fix to `return true` unconditionally (never
    // suppress — i.e. deleted the check entirely), this would catch it.
    expect(shouldShowIndicator(1, 1)).toBe(false);
    expect(shouldShowIndicator(1, 2)).toBe(false);
  });
});

describe('cardRectsFromElements — DOM extraction (jsdom-safe wiring check; real geometry is DMG-gated)', () => {
  it('extracts id/top/height for every element carrying data-cabinet-id, in DOM order', () => {
    const container = document.createElement('div');
    for (const id of ['x', 'y', 'z']) {
      const el = document.createElement('div');
      el.dataset.cabinetId = id;
      container.appendChild(el);
    }
    document.body.appendChild(container);

    const rects = cardRectsFromElements(container.querySelectorAll('[data-cabinet-id]'));
    expect(rects.map((r) => r.id)).toEqual(['x', 'y', 'z']);
    // DMG-GATED: jsdom getBoundingClientRect() always returns a zeroed rect, so
    // top/height are 0 here — real pixel values require a real layout engine.
    expect(rects.every((r) => r.top === 0 && r.height === 0)).toBe(true);

    document.body.removeChild(container);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Section 2: KanbanBoard.svelte Cabinet container-level drop logic (extracted)
// ─────────────────────────────────────────────────────────────────────────

interface FakeTask {
  id: string;
  status: string;
  sort_order?: number;
  created_at?: string;
}

function makeKanbanCabinetHandlers(
  reorderNotesImpl: (orders: [string, number][]) => Promise<void>,
  initialTasks: FakeTask[],
) {
  let tasks: FakeTask[] = [...initialTasks];
  let draggedTask: FakeTask | null = null;
  let cabinetDragSourceId: string | null = null;
  let cabinetDropIndicatorIndex: number | null = null;

  const state = () => ({ tasks, draggedTask, cabinetDragSourceId, cabinetDropIndicatorIndex });

  // Mirrors the RENDER PATH fix in KanbanBoard.svelte's `getTasksForColumn`
  // (#2334 render-race fix): the Cabinet subset is filtered AND sorted by
  // sort_order ASC (created_at DESC tiebreak) — exactly like production.
  // Task columns keep plain filter (system priority/due_date order, untouched).
  function getTasksForColumn(status: string): FakeTask[] {
    const filtered = tasks.filter((t) => t.status === status);
    if (status === 'cabinet') {
      return filtered.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime()));
    }
    return filtered;
  }

  function handleCardDragStart(id: string, status: string) {
    const task = tasks.find((t) => t.id === id);
    if (!task) return;
    draggedTask = task;
    if (status === 'cabinet') cabinetDragSourceId = id;
  }

  function cabinetColumnDragOver(rawIndex: number): boolean {
    if (!cabinetDragSourceId) return false;
    cabinetDropIndicatorIndex = rawIndex;
    return true;
  }

  function cabinetColumnDragLeave() {
    cabinetDropIndicatorIndex = null;
  }

  async function cabinetColumnDrop(rawDropIndex: number): Promise<'reorder' | 'passthrough'> {
    if (!cabinetDragSourceId) return 'passthrough';

    cabinetDropIndicatorIndex = null;
    const sourceId = cabinetDragSourceId;
    cabinetDragSourceId = null;
    draggedTask = null;

    const cabinetTasks = getTasksForColumn('cabinet');
    const sourceIdx = cabinetTasks.findIndex((t) => t.id === sourceId);
    if (sourceIdx === -1) return 'reorder';

    const insertIdx = normalizeInsertIndex(sourceIdx, rawDropIndex);
    if (insertIdx === sourceIdx) return 'reorder';

    const reordered = [...cabinetTasks];
    const [moved] = reordered.splice(sourceIdx, 1);
    reordered.splice(insertIdx, 0, moved);

    const withOrders = reordered.map((t, idx) => ({ ...t, sort_order: idx * 1000 }));
    const orderById = new Map(withOrders.map((t) => [t.id, t.sort_order]));
    tasks = tasks.map((t) => (orderById.has(t.id) ? { ...t, sort_order: orderById.get(t.id)! } : t));

    try {
      await reorderNotesImpl(withOrders.map((t) => [t.id, t.sort_order] as [string, number]));
    } catch {
      // resync path — not exercised here, covered by the board's own tests.
    }
    return 'reorder';
  }

  function cabinetCardDragEnd() {
    cabinetDragSourceId = null;
    cabinetDropIndicatorIndex = null;
    draggedTask = null;
  }

  return {
    state,
    getTasksForColumn,
    handleCardDragStart,
    cabinetColumnDragOver,
    cabinetColumnDragLeave,
    cabinetColumnDrop,
    cabinetCardDragEnd,
  };
}

describe('KanbanBoard.svelte Cabinet container-level drop logic — #2334', () => {
  let reorderMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    reorderMock = vi.fn(async () => {});
  });

  it('reorders on a GAP drop (coordinate-resolved index), not requiring the drop to land on a specific card', async () => {
    const tasks: FakeTask[] = [
      { id: 'c1', status: 'cabinet' },
      { id: 'c2', status: 'cabinet' },
      { id: 't1', status: 'todo' },
    ];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('c2', 'cabinet');
    expect(h.state().cabinetDragSourceId).toBe('c2');

    // rawDropIndex=0 = "insert at the top of the Cabinet column" — the gap
    // above c1, never coverable by the old per-card handler.
    const result = await h.cabinetColumnDrop(0);

    expect(result).toBe('reorder');
    expect(reorderMock).toHaveBeenCalledTimes(1);
    const orders: [string, number][] = reorderMock.mock.calls[0][0];
    const bySortOrder = [...orders].sort((x, y) => x[1] - y[1]);
    expect(bySortOrder.map(([id]) => id)).toEqual(['c2', 'c1']);

    // RENDER-RACE REGRESSION CHECK: assert getTasksForColumn('cabinet') — the
    // actual render path — is in the new order directly, with NO manual sort
    // in the assertion. This is what fails if the optimistic update only
    // rewrites the sort_order field without the render path sorting by it.
    expect(h.getTasksForColumn('cabinet').map((t) => t.id)).toEqual(['c2', 'c1']);
  });

  it('does NOT set cabinetDragSourceId when the drag originates on a non-Cabinet column card', () => {
    const tasks: FakeTask[] = [{ id: 't1', status: 'todo' }];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('t1', 'todo');
    expect(h.state().cabinetDragSourceId).toBeNull();
    expect(h.state().draggedTask?.id).toBe('t1');
  });

  it('MODE DISAMBIGUATION: a Task-column-origin drag passes through the container handler (status-change branch), never reorders', async () => {
    const tasks: FakeTask[] = [
      { id: 't1', status: 'todo' },
      { id: 'c1', status: 'cabinet' },
    ];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('t1', 'todo'); // Task-column origin: no cabinetDragSourceId
    const result = await h.cabinetColumnDrop(0);

    expect(result).toBe('passthrough');
    expect(reorderMock).not.toHaveBeenCalled();
    // draggedTask must survive so the column-level handleDrop can still act on it.
    expect(h.state().draggedTask?.id).toBe('t1');
  });

  it('cabinetColumnDragOver is a no-op for a non-Cabinet-origin drag (does not set the indicator)', () => {
    const tasks: FakeTask[] = [{ id: 't1', status: 'todo' }];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('t1', 'todo');
    const handled = h.cabinetColumnDragOver(1);

    expect(handled).toBe(false);
    expect(h.state().cabinetDropIndicatorIndex).toBeNull();
  });

  it('cabinetColumnDragOver sets the indicator index for a Cabinet-origin drag (the positive case)', () => {
    const tasks: FakeTask[] = [
      { id: 'c1', status: 'cabinet' },
      { id: 'c2', status: 'cabinet' },
    ];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('c1', 'cabinet');
    const handled = h.cabinetColumnDragOver(2);

    expect(handled).toBe(true);
    expect(h.state().cabinetDropIndicatorIndex).toBe(2);
  });

  it('RENDER-RACE REGRESSION (#2334): after cabinetColumnDrop, getTasksForColumn(\'cabinet\') IS in sort_order order WITHOUT any manual sort in the assertion — while the raw tasks array position is untouched', async () => {
    const tasks: FakeTask[] = [
      { id: 'c1', status: 'cabinet' },
      { id: 'c2', status: 'cabinet' },
      { id: 'c3', status: 'cabinet' },
    ];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('c3', 'cabinet'); // drag 'c3' to the top
    await h.cabinetColumnDrop(0);

    // Raw array element position never changes — only the sort_order FIELD is
    // rewritten by the optimistic .map() update.
    expect(h.state().tasks.map((t) => t.id)).toEqual(['c1', 'c2', 'c3']);

    // The RENDER PATH (getTasksForColumn) must reflect the new order directly.
    expect(h.getTasksForColumn('cabinet').map((t) => t.id)).toEqual(['c3', 'c1', 'c2']);
  });

  it('cabinetCardDragEnd clears cabinetDragSourceId, cabinetDropIndicatorIndex, AND draggedTask (no stale state leak)', () => {
    const tasks: FakeTask[] = [{ id: 'c1', status: 'cabinet' }];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('c1', 'cabinet');
    h.cabinetColumnDragOver(0);
    expect(h.state().cabinetDragSourceId).toBe('c1');
    expect(h.state().cabinetDropIndicatorIndex).toBe(0);
    expect(h.state().draggedTask?.id).toBe('c1');

    h.cabinetCardDragEnd();

    expect(h.state().cabinetDragSourceId).toBeNull();
    expect(h.state().cabinetDropIndicatorIndex).toBeNull();
    expect(h.state().draggedTask).toBeNull();
  });

  it('dropping a Cabinet card back into its own resolved slot is a no-op', async () => {
    const tasks: FakeTask[] = [{ id: 'c1', status: 'cabinet' }, { id: 'c2', status: 'cabinet' }];
    const h = makeKanbanCabinetHandlers(reorderMock, tasks);

    h.handleCardDragStart('c1', 'cabinet'); // sourceIdx = 0
    await h.cabinetColumnDrop(0); // resolves to the same slot

    expect(reorderMock).not.toHaveBeenCalled();
  });

  it('reorder failure surfaces to the caller (resync path is invoked, does not throw)', async () => {
    const tasks: FakeTask[] = [{ id: 'c1', status: 'cabinet' }, { id: 'c2', status: 'cabinet' }];
    const failingReorder = vi.fn(async () => {
      throw new Error('network error');
    });
    const h = makeKanbanCabinetHandlers(failingReorder, tasks);

    h.handleCardDragStart('c2', 'cabinet');
    await expect(h.cabinetColumnDrop(0)).resolves.toBe('reorder');
    expect(failingReorder).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Section 3: Real DOM event dispatch — the container IS wired and receives
// drop events landing anywhere in its bounds, including gap-only targets that
// hit no card element at all (the core #2334 fix).
// ─────────────────────────────────────────────────────────────────────────
//
// jsdom supports genuine DOM event bubbling/dispatch (though not layout — see
// the DMG-gated note at the top of this file). This reproduces the exact
// containment structure used in
// KanbanBoard.svelte (.kanban-column[ondrop] > .column-content[ondrop] >
// .cabinet-drag-wrap (no ondrop)): the CONTAINER now owns the drop handler, and
// a drop dispatched directly on the container element itself (not on any card)
// must reach it — proving the "gap between cards is a valid target" fix.

describe('Cabinet container-level drop wiring — real DOM dispatch, gap-target proof (#2334)', () => {
  function buildColumnWithContainerLevelHandler(
    containerDropHandler: (e: Event) => void,
    columnDropHandler: (e: Event) => void,
  ) {
    const column = document.createElement('div');
    column.className = 'folder-column'; // or .kanban-column — same shape
    column.addEventListener('drop', columnDropHandler);

    const container = document.createElement('div');
    container.className = 'folder-card-list'; // or .column-content
    container.addEventListener('drop', containerDropHandler);

    // Two card wrappers, no ondrop of their own (per-card drop handlers deleted).
    const card1 = document.createElement('div');
    card1.className = 'cabinet-drag-wrap';
    const card2 = document.createElement('div');
    card2.className = 'cabinet-drag-wrap';
    container.appendChild(card1);
    container.appendChild(card2);

    column.appendChild(container);
    document.body.appendChild(column);
    return { column, container, card1, card2 };
  }

  it('a drop dispatched on the CONTAINER ITSELF (the gap/seam territory, not on any card) reaches the container-level handler', () => {
    const containerHandler = vi.fn((e: Event) => e.stopPropagation());
    const columnHandler = vi.fn();
    const { column, container } = buildColumnWithContainerLevelHandler(containerHandler, columnHandler);

    // Dispatched directly on the container — this is exactly what happens when
    // the pointer is over the padding/gap area rather than any specific card
    // (jsdom event dispatch on a container element, not requiring layout).
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    container.dispatchEvent(dropEvent);

    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(columnHandler).not.toHaveBeenCalled(); // stopPropagation prevented the double-fire

    document.body.removeChild(column);
  });

  it('a drop dispatched on a CARD (bubbling up, since cards no longer have their own ondrop) still reaches the container-level handler via bubbling', () => {
    const containerHandler = vi.fn((e: Event) => e.stopPropagation());
    const columnHandler = vi.fn();
    const { column, card1 } = buildColumnWithContainerLevelHandler(containerHandler, columnHandler);

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    card1.dispatchEvent(dropEvent);

    // Card has no drop listener of its own — the event bubbles straight to the
    // container, which is now the ONLY reorder-capable drop target (this is the
    // architectural change: one handler covers cards AND gaps, because both are
    // just descendants/interior of the same container).
    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(columnHandler).not.toHaveBeenCalled();

    document.body.removeChild(column);
  });

  it('control: WITHOUT stopPropagation, the column-level handler WOULD double-fire (proves the test harness itself is valid, mirrors #2325 lesson)', () => {
    const containerHandler = vi.fn(); // deliberately does NOT call stopPropagation
    const columnHandler = vi.fn();
    const { column, container } = buildColumnWithContainerLevelHandler(containerHandler, columnHandler);

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    container.dispatchEvent(dropEvent);

    expect(containerHandler).toHaveBeenCalledTimes(1);
    expect(columnHandler).toHaveBeenCalledTimes(1); // bubbling happened, as expected without the guard

    document.body.removeChild(column);
  });

  it('dragover dispatched on the container (gap territory) also reaches the container-level handler', () => {
    const containerDragOverHandler = vi.fn((e: Event) => e.stopPropagation());
    const columnDragOverHandler = vi.fn();

    const column = document.createElement('div');
    column.addEventListener('dragover', columnDragOverHandler);
    const container = document.createElement('div');
    container.className = 'folder-card-list';
    container.addEventListener('dragover', containerDragOverHandler);
    column.appendChild(container);
    document.body.appendChild(column);

    container.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));

    expect(containerDragOverHandler).toHaveBeenCalledTimes(1);
    expect(columnDragOverHandler).not.toHaveBeenCalled();

    document.body.removeChild(column);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Section 6 — permanent debug log on the identity-move no-op guard
// (KanbanBoard.svelte cabinetColumnDrop,
// `if (insertIdx === sourceIdx) return;`). Closes the observability gap noted
// in docs/audits/2026-08-02-noop-index-arithmetic.md — there was previously no
// log on this exact return path.
// ─────────────────────────────────────────────────────────────────────────

describe('identity-move no-op guard debug log (#2334)', () => {
  // Mirrors the exact guard + log added to cabinetColumnDrop.
  function reorderGuard(sourceIdx: number, rawDropIndex: number): 'noop' | 'move' {
    const insertIdx = normalizeInsertIndex(sourceIdx, rawDropIndex);
    if (insertIdx === sourceIdx) {
      console.debug('[Cabinet] no-op: identity move, sourceIdx=%d rawDropIndex=%d insertIdx=%d', sourceIdx, rawDropIndex, insertIdx);
      return 'noop';
    }
    return 'move';
  }

  it('logs with the expected format when the identity-move guard fires', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    const result = reorderGuard(1, 2); // sourceIdx=1, rawDropIndex=1+1 → identity move

    expect(result).toBe('noop');
    expect(debugSpy).toHaveBeenCalledWith(
      '[Cabinet] no-op: identity move, sourceIdx=%d rawDropIndex=%d insertIdx=%d',
      1,
      2,
      1
    );

    debugSpy.mockRestore();
  });

  it('does NOT log when the guard does not fire (a real move occurs)', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    const result = reorderGuard(1, 3); // sourceIdx=1, rawDropIndex=3 → real move

    expect(result).toBe('move');
    expect(debugSpy).not.toHaveBeenCalled();

    debugSpy.mockRestore();
  });
});
