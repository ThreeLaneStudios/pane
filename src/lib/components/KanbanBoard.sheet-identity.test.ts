/**
 * KanbanBoard.sheet-identity.test.ts: #2874 item 15 fix 1, rewritten for #917.
 *
 * `handleNoteSelect` used to hand-build the open note's `meta` field by field
 * and dropped `note_type`, so an existing sheet card opened as a blank
 * document. #917 removes that code: a card click goes to `note_editor` by id
 * and the loader reads the whole note. The sheet-identity proof for the Desk
 * side is `CanvasRenderer.search-sheet-identity.test.ts` (the loader keeps the
 * full `loadNoteWithJson` result) and the DeskNote tests.
 *
 * What stays here: the board must not build note meta by hand again, and a
 * sheet card, like any card, is opened by its id alone.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen, within } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import KanbanBoard from './KanbanBoard.svelte';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { mockData } from '../../../vitest-setup';
import * as navigation from '$lib/services/navigation';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// vitest-setup.ts replaces `globalThis.window` with a plain mock object
// lacking addEventListener/removeEventListener/ResizeObserver — KanbanBoard
// registers window listeners and a ResizeObserver in onMount (same pattern
// documented in KanbanBoard.new-sheet-button-polish.test.ts).
const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') {
  win.addEventListener = () => {};
}
if (typeof win.removeEventListener !== 'function') {
  win.removeEventListener = () => {};
}
if (typeof (globalThis as any).ResizeObserver !== 'function') {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
// TipTap (mounted for non-sheet notes) needs window.DOMParser; the mock
// window object doesn't carry it even though jsdom's real global DOMParser
// is reachable — same fix as Editor.inline-mark-serialization.test.ts.
if (!win.DOMParser && typeof DOMParser !== 'undefined') {
  win.DOMParser = DOMParser;
}
// TipTap's Editor.mount() also calls window.setTimeout directly (not just
// globalThis.setTimeout) — the mock window object has neither.
if (typeof win.setTimeout !== 'function') {
  win.setTimeout = globalThis.setTimeout.bind(globalThis);
}
if (typeof win.clearTimeout !== 'function') {
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
}
// ProseMirror's DOMSerializer needs a real `document` reachable off the
// window object (getHTML() -> serializeFragment() -> createDocumentFragment) —
// the mock window has none. jsdom's real global document is still reachable.
if (!win.document && typeof document !== 'undefined') {
  win.document = document;
}

const PROJECT_ID = 'project-sheet-identity';
const SHEET_NOTE_ID = 'note-sheet-1';

function seedSheetNote() {
  const now = new Date().toISOString();
  mockData.tasks.push({
    id: SHEET_NOTE_ID,
    title: 'My Sheet',
    content: '',
    content_preview: '',
    status: 'cabinet',
    priority: 'medium',
    due_date: null,
    assignee: null,
    project_id: PROJECT_ID,
    folder_id: null,
    parent_id: null,
    note_type: 'sheet',
    file_path: '',
    tags: [],
    pinned: false,
    word_count: 0,
    created_at: now,
    updated_at: now,
  } as any);
  mockData.noteContents[SHEET_NOTE_ID] = '';
}

beforeEach(() => {
  mockData.tasks = [];
  mockData.nextId = 1;
  mockData.noteContents = {};
  mockData.projects = [
    { id: PROJECT_ID, name: 'Sheet Identity Project', parent_id: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  ];
  canvasState.set({
    view: 'kanban',
    data: {},
    context: { projectId: PROJECT_ID, projectName: 'Sheet Identity Project' },
  });
  activeNote.set(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  activeNote.set(null);
});

describe('KanbanBoard: sheet identity on open (item 15, #917)', () => {
  it('an existing sheet card navigates by id and the board sets no $activeNote', async () => {
    seedSheetNote();
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    render(KanbanBoard, { props: {} });

    const card = await screen.findByText('My Sheet');
    await fireEvent.click(card);

    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navSpy.mock.calls[0][0]).toEqual({
      view: 'note_editor',
      projectId: PROJECT_ID,
      noteId: SHEET_NOTE_ID,
    });
    expect(get(activeNote)).toBeNull();
    expect(screen.queryByTestId('sheet-grid')).toBeNull();
  });

  it('a plain card is opened the same way, with no note_type of its own', async () => {
    const now = new Date().toISOString();
    mockData.tasks.push({
      id: 'note-plain-1', title: 'My Plain Note', content: 'hello world', content_preview: 'hello world',
      status: 'cabinet', priority: 'medium', due_date: null, assignee: null, project_id: PROJECT_ID,
      folder_id: null, parent_id: null, note_type: null, tags: [], pinned: false, word_count: 2,
      created_at: now, updated_at: now,
    } as any);
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    render(KanbanBoard, { props: {} });

    await fireEvent.click(await screen.findByText('My Plain Note'));

    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navSpy.mock.calls[0][0]).toEqual({ view: 'note_editor', projectId: PROJECT_ID, noteId: 'note-plain-1' });
    expect(get(activeNote)).toBeNull();
  });

  it('the board source builds no note meta by hand: no note_type object key, no $activeNote write, no entityService.getNote', () => {
    const src = readFileSync(resolve(__dirname, 'KanbanBoard.svelte'), 'utf-8')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/note_type\s*:/);
    expect(src).not.toMatch(/\$activeNote\s*=/);
    expect(src).not.toMatch(/entityService\.getNote/);
  });
});
