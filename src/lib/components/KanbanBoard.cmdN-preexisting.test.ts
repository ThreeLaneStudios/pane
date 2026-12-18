/**
 * KanbanBoard.cmdN-preexisting.test.ts — #3044, revisited (screen test
 * matrix: "Cmd+N from the board").
 *
 * #917: the new card now opens on the Desk (one `navigateTo` to `note_editor`)
 * instead of in the board's own panel, so the test below asserts the
 * navigation and is red on the old code. The "title and body survive a reopen"
 * test was deleted: it drove the panel's Editor, and the save path it covered
 * is Editor's own (proven by Editor.test.ts and the DeskNote tests, #916).
 * The rest of this comment is the history of the file.
 *
 * Scope note, read this first: Cmd+N while viewing the Kanban board
 * ("the board" — CHANGELOG.md's own term for `KanbanBoard.svelte`, e.g.
 * item F: "clicking a task from a list view opens that project's
 * board (`view: 'kanban'`)") is NOT part of #3044's fix. It never was.
 * `KanbanBoard.svelte` has registered its OWN `window` keydown listener
 * for Cmd+N since #424 (`fix(kanban): Cmd+N shortcut`, long before
 * #3044), calling its own `handleCreateNewTask` — a materially different
 * flow (always status `cabinet`, backend auto-assigns the folder; since #917
 * it opens the new card on the Desk like a card click)
 * that creates a task card, not a plain note via the New Note button's
 * path. `+page.svelte`'s own Cmd+N handler explicitly returns early when
 * `$canvasState.view === 'kanban'`, both before and after #3044's rework —
 * untouched by this change, confirmed by this PR's diff touching zero
 * lines in that early-return.
 *
 * This test exists ONLY because Matt's screen-test list for this ruling
 * names "the board" as one of three screens to check Cmd+N on, alongside
 * "the notes browser" and "Home". Per the task's own instruction ("Each
 * shown failing before the change where applicable; if one passes at
 * base, say so honestly") — this one PASSES AT BASE. It is not a fix,
 * it's a regression guard proving #3044's rework of the New Note
 * button/Cmd+N path did not accidentally touch or break Kanban's own,
 * separate, pre-existing Cmd+N flow (this PR's diff contains zero changes
 * to KanbanBoard.svelte's keydown handling).
 *
 * Harness: mirrors KanbanBoard.editor-survives-reload.test.ts's house
 * pattern — real KanbanBoard.svelte + real Editor.svelte, backed by
 * vitest-setup.ts's mockData (which implements a real create_note ->
 * update_note -> get_note round trip), rather than the old folder view's test's
 * manual per-method api spies.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import KanbanBoard from './KanbanBoard.svelte';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { mockData } from '../../../vitest-setup';
import * as navigation from '$lib/services/navigation';

// See KanbanBoard.sheet-identity.test.ts / KanbanBoard.editor-survives-reload.test.ts
// for the full rationale on each of these shims.
const win = globalThis.window as any;
if (typeof (globalThis as any).ResizeObserver !== 'function') {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!win.DOMParser && typeof DOMParser !== 'undefined') {
  win.DOMParser = DOMParser;
}
if (typeof win.setTimeout !== 'function') {
  win.setTimeout = globalThis.setTimeout.bind(globalThis);
}
if (typeof win.clearTimeout !== 'function') {
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
}
if (!win.document && typeof document !== 'undefined') {
  win.document = document;
}
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

if (typeof (globalThis as any).Range !== 'undefined' && !(globalThis as any).Range.prototype.getClientRects) {
  (globalThis as any).Range.prototype.getClientRects = function () { return []; };
  (globalThis as any).Range.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() { return this; } };
  };
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = function () { return [] as any; };
}

const PROJECT_ID = 'project-kanban-cmdn';

beforeEach(() => {
  mockData.tasks = [];
  mockData.nextId = 1;
  mockData.noteContents = {};
  mockData.projects = [
    { id: PROJECT_ID, name: 'Kanban Cmd+N Project', parent_id: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  ];
  canvasState.set({
    view: 'kanban',
    data: {},
    context: { projectId: PROJECT_ID, projectName: 'Kanban Cmd+N Project' },
  } as any);
  activeNote.set(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
});

describe('Kanban board\'s own Cmd+N (#424), opens the new card on the Desk (#917)', () => {
  it('a real Cmd+N keydown on the board creates a task card and navigates to it on the Desk (no $activeProject dependency: the board reads canvasState.context)', async () => {
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    render(KanbanBoard, { props: {} });
    await tick();

    expect(mockData.tasks.length).toBe(0);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));

    await waitFor(() => {
      expect(mockData.tasks.length).toBe(1);
    });
    expect(mockData.tasks[0].project_id).toBe(PROJECT_ID);
    expect(mockData.tasks[0].status).toBe('cabinet');

    // #917: the card opens on the Desk, not in a panel beside the board.
    await waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navSpy.mock.calls[0][0]).toEqual({
      view: 'note_editor',
      projectId: PROJECT_ID,
      noteId: mockData.tasks[0].id,
    });
    expect(get(activeNote)).toBeNull();
  });
});
