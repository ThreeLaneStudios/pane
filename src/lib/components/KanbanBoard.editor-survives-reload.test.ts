/**
 * #917: the board has no side panel and no Editor any more, so the Editor-node
 * half of this file is gone (the Desk-side proof that an open note survives a
 * data change is DeskNote's, #916). What stays, and is a PIN (green before and
 * after): a data-changed event patches the card in place and the board never
 * reloads. The file name is kept because other tests and docs/spec/data-refresh.md
 * cite it.
 *
 * KanbanBoard.editor-survives-reload.test.ts — #2951 (kanban editor flicker:
 * pane-data-changed -> loadTasks -> loading=true destroys/remounts Editor).
 *
 * Root cause (see docs/audits/2026-09-17-kanban-flicker-diagnosis.md, PR #2929
 * / commit d828977b): the entire `kanban-split-view` — including the
 * `{#if $activeNote}` block that renders `<Editor>` inside `{#key
 * note.meta.id}` — used to live inside the `{:else}` branch of `{#if
 * loading}`. `loadTasks()` sets `loading = true` at its top and `false` in
 * its `finally`, so every `pane-data-changed`-triggered reload (added by
 * PR #2929 for #2874 item 34's sheet-delete-refresh fix) unmounted and
 * remounted the whole split view, destroying and recreating the `<Editor>`
 * component even though `note.meta.id` never changed.
 *
 * The fix (#2951) moved the editor panel — and the `{#if loading}/{:else}`
 * gate itself — so `loading` only gates the kanban columns/card list inside
 * `.kanban-left-panel`, never the `.kanban-editor-panel` sibling.
 *
 * UPDATED FOR #2972 STAGE 2 (§34.10's "payload-shape migration" list names
 * this file explicitly): there is no `loadTasks()` reload left to survive
 * at all — ruling 5/§34.5 replaced it with per-card patch/insert/remove via
 * the Tauri-emitted channel. This test now proves the STRONGER,
 * post-migration invariant the #2951 fix was protecting in the first
 * place: patching the open note's own card (via a `pane-data-changed`
 * event for that note, simulated on the Tauri channel since backend emits
 * are invisible to window.addEventListener, #2215) neither reloads the
 * task list NOR touches the mounted `<Editor>` DOM node — while still
 * actually updating the card's data, proving the patch really ran.
 *
 * RED-ON-REVERT: reverting KanbanBoard.svelte's `handleDataChangedEvent` to
 * call `loadTasks()` (a full reload) instead of patching `tasks` in place
 * makes this test's "same Editor DOM node" assertion fail again, the same
 * way #2951's original regression did — `loading = true -> false` would
 * unmount/remount the `{#key note.meta.id}` block even though the note id
 * is unchanged.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import KanbanBoard from './KanbanBoard.svelte';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { mockData, simulateTauriEvent } from '../../../vitest-setup';
import * as api from '$lib/api';
import { EVENT_DATA_CHANGED, ENTITY_NOTE, REASON_EDITED } from '$lib/refreshEvent';

// See KanbanBoard.sheet-identity.test.ts for the full rationale on each of
// these shims — vitest-setup.ts's `window` mock lacks all of them, but real
// TipTap/ProseMirror mounting (for a non-sheet note's Editor) needs them.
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
// vitest-setup.ts's `window` mock stubs `addEventListener`/`dispatchEvent`
// as no-ops — KanbanBoard still registers several unrelated window-level
// DOM listeners (`pane-new-task`, `pane-task-meta-changed`, `keydown`), so
// these must be rebound to the real globalThis EventTarget for mount to
// succeed (the `pane-data-changed` listener itself is now Tauri-channel-
// only, simulated below via `simulateTauriEvent`, not this rebinding).
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);

const PROJECT_ID = 'project-editor-survives-reload';
const NOTE_ID = 'note-editor-survives-reload-1';

function seedPlainNote() {
  const now = new Date().toISOString();
  mockData.tasks.push({
    id: NOTE_ID,
    title: 'Survives Reload',
    content: 'hello world',
    content_preview: 'hello world',
    status: 'cabinet',
    priority: 'medium',
    due_date: null,
    assignee: null,
    project_id: PROJECT_ID,
    folder_id: null,
    parent_id: null,
    note_type: null,
    tags: [],
    pinned: false,
    word_count: 2,
    created_at: now,
    updated_at: now,
  } as any);
  mockData.noteContents[NOTE_ID] = 'hello world';
}

beforeEach(() => {
  mockData.tasks = [];
  mockData.nextId = 1;
  mockData.noteContents = {};
  mockData.projects = [
    { id: PROJECT_ID, name: 'Editor Survives Reload Project', parent_id: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  ];
  canvasState.set({
    view: 'kanban',
    data: {},
    context: { projectId: PROJECT_ID, projectName: 'Editor Survives Reload Project' },
  } as any);
  activeNote.set(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  activeNote.set(null);
});

describe('KanbanBoard: a data change patches the card and never reloads the board (#2972, #917)', () => {
  it('PIN: patches the card title in place with no listNotesForKanban() reload, and mounts no Editor', async () => {
    seedPlainNote();
    const listSpy = vi.spyOn(api, 'listNotesForKanban');

    const { container } = render(KanbanBoard, { props: {} });
    await screen.findByText('Survives Reload');
    const columnsBefore = container.querySelector('.kanban-columns');
    const callsBefore = listSpy.mock.calls.length;

    // The backend emits an entity-identified event for the card (an agent
    // edit); backend emits are invisible to window listeners (#2215), so the
    // Tauri channel is simulated. The mock record changes first, as a real
    // edit would, so the single-entity re-read finds a real change.
    const task = mockData.tasks.find((t: any) => t.id === NOTE_ID);
    if (task) task.title = 'Survives Reload — Patched';

    simulateTauriEvent(EVENT_DATA_CHANGED, {
      entity_id: NOTE_ID,
      entity_type: ENTITY_NOTE,
      reason: REASON_EDITED,
      origin_tag: 'test-origin-tag',
    });

    await vi.waitFor(() => {
      expect(screen.getByText('Survives Reload — Patched')).toBeTruthy();
    });

    expect(listSpy.mock.calls.length).toBe(callsBefore);
    expect(container.querySelector('.kanban-columns')).toBe(columnsBefore);
    expect(screen.queryByText('Loading tasks...')).toBeNull();
    expect(screen.queryByTestId('note-editor')).toBeNull();
    expect(get(activeNote)).toBeNull();
  });
});
