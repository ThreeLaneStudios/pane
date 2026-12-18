/**
 * CanvasRenderer.taskclick-completion.test.ts: #2874 item 18 fix 1, rewritten
 * for #917 (part of #799).
 *
 * A task clicked in the search results used to open its project's board with
 * the card beside it, which needed a board-side queue (`pane-select-note`, a
 * `tick()`, and a slow-load wait). The board no longer has a side panel, so a
 * task click goes straight to the note on the Desk: one `navigateTo` to
 * `note_editor`, with the task's project and id. There is nothing to wait for,
 * so the slow-load and timer tests are gone with the queue.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
// Must be the FIRST non-type import in this file: aliases
// window.addEventListener/removeEventListener/dispatchEvent to the real
// globals before CanvasRenderer's transitive import chain
// (CanvasRenderer -> Settings -> authStore/syncStore) calls
// window.addEventListener at MODULE LOAD TIME. ES module semantics
// evaluate all `import` declarations (hoisted, in source order) before any
// of a module's own top-level non-import code runs — a plain top-level
// statement placed textually above an `import` line would still run too
// late. Importing the shim here, as literally the first import, guarantees
// its side effects complete before `import CanvasRenderer from
// './CanvasRenderer.svelte'` below begins evaluating its own transitive
// chain. See _window-event-shim.ts for the full rationale.
import './_window-event-shim';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import CanvasRenderer from './CanvasRenderer.svelte';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { boardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { activeProject, projects, activeNote } from '$lib/stores/app';
import type { NoteMeta, Task, Project } from '$lib/types';

// The shim import above covers add/removeEventListener/dispatchEvent.
// TipTap (mounted once the card opens, via KanbanBoard.svelte -> Editor.svelte)
// additionally needs ResizeObserver/DOMParser/setTimeout/clearTimeout/document
// off the window object — same shim set CanvasRenderer.taskclick-completion
// (pre-item-F) and KanbanBoard.sheet-identity.test.ts already use.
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

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

const PROJECT_ID = 'project-taskclick-1';
const TASK_NOTE_ID = 'task-note-slow-1';

function makeProject(): Project {
  return {
    id: PROJECT_ID,
    name: 'Project One',
    parent_id: null,
    created_at: '',
    updated_at: '',
  } as any;
}

function makeSearchResultTask(): Task {
  const now = new Date();
  const dueDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-15`;
  return {
    id: TASK_NOTE_ID,
    title: 'Slow-Load Task Note',
    status: 'todo',
    priority: 'medium',
    due_date: dueDate,
    project_id: PROJECT_ID,
    tags: [],
    sort_order: 0,
    created_at: '',
    updated_at: '',
  } as any;
}

function makeTaskNoteMeta(): NoteMeta {
  return {
    id: TASK_NOTE_ID,
    title: 'Slow-Load Task Note',
    slug: TASK_NOTE_ID,
    notebook: 'Project One',
    preview: '',
    content_preview: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pinned: false,
    word_count: 0,
    tags: [],
    project_id: PROJECT_ID,
    folder_id: undefined,
    note_type: 'task',
  } as any;
}

beforeEach(() => {
  // #908: the Calendar page is gone; the task list this test clicks now comes
  // from the search_results view, which also calls handleTaskClick.
  canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'Slow-Load' } } as any);
  activeProject.set(null);
  projects.set([makeProject()]);
  activeNote.set(null);

  vi.spyOn(api, 'listProjects').mockResolvedValue([makeProject()]);
  vi.spyOn(api, 'searchNotes').mockResolvedValue([]);
  vi.spyOn(api, 'listTasks').mockResolvedValue([makeSearchResultTask()]);
  vi.spyOn(api, 'listFolders').mockResolvedValue([]);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  vi.spyOn(api, 'getActiveSession').mockResolvedValue({ id: 'sess-taskclick' } as any);
  vi.spyOn(api, 'getChatMessages').mockResolvedValue([]);

  vi.spyOn(api, 'readNote').mockResolvedValue({
    meta: { ...makeTaskNoteMeta() },
    content: '',
  } as any);
  vi.spyOn(api, 'getNoteTaskFields').mockResolvedValue({
    title: null, task_status: null, task_priority: null, task_due_date: null, task_assignee: null,
  } as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  activeProject.set(null);
  projects.set([]);
  activeNote.set(null);
});

describe('CanvasRenderer.handleTaskClick (#917): opens the note on the Desk', () => {
  it('navigates once to note_editor with the task\'s project and id, dispatches no pane-select-note, and writes no board record', async () => {
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({
      threadId: 't', messages: [], shouldClearMessages: false, shouldLoadMessages: false,
    } as any);
    const events: string[] = [];
    const onSelect = () => events.push('pane-select-note');
    window.addEventListener('pane-select-note', onSelect);
    clearBoardReturn();
    render(CanvasRenderer, { props: {} });

    const taskItem = await screen.findByText('Slow-Load Task Note');
    await fireEvent.click(taskItem);

    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navSpy.mock.calls[0][0]).toEqual({
      view: 'note_editor',
      projectId: PROJECT_ID,
      noteId: TASK_NOTE_ID,
    });
    window.removeEventListener('pane-select-note', onSelect);
    expect(events).toEqual([]);
    expect(get(boardReturn)).toBeNull();
  });

  it('PIN: a task with no project does nothing', async () => {
    vi.spyOn(api, 'listTasks').mockResolvedValue([{ ...makeSearchResultTask(), project_id: undefined } as any]);
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    render(CanvasRenderer, { props: {} });
    await fireEvent.click(await screen.findByText('Slow-Load Task Note'));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(navSpy).not.toHaveBeenCalled();
  });

  it('handleTaskClick no longer targets the board, dispatches no event, and uses no timer or tick (source scan)', () => {
    const COMPONENT_PATH = resolve(__dirname, 'CanvasRenderer.svelte');
    const src = readFileSync(COMPONENT_PATH, 'utf-8');
    const fnStart = src.indexOf('function handleTaskClick');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\n  }\n', fnStart);
    const fnBody = src.slice(fnStart, fnEnd === -1 ? undefined : fnEnd)
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(fnBody).not.toMatch(/setTimeout/);
    expect(fnBody).not.toMatch(/tick\(/);
    expect(fnBody).not.toMatch(/pane-select-note/);
    expect(fnBody).not.toMatch(/view:\s*'kanban'/);
    expect(fnBody).not.toMatch(/view:\s*'notes_browser'/);
    expect(fnBody).toMatch(/view:\s*'note_editor'/);
  });
});
