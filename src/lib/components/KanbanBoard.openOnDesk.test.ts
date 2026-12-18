/**
 * KanbanBoard.openOnDesk.test.ts: #917 (part of #799), spec home-views.md §42.
 *
 * A card click, New Note, New Sheet, and Cmd+N on the board open the item on
 * the Desk (`note_editor` through `navigateTo`) and the board's side panel is
 * gone. The board writes the return record before it leaves.
 *
 * `navigateTo` is spied and answers without moving the view, so the board
 * stays mounted and every test reads what the board asked for.
 *
 * PIN means the test passes on the old code too and holds an existing rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import KanbanBoard from './KanbanBoard.svelte';
import { mountBand } from './_mountBand';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, activeChatThreadId, projects } from '$lib/stores/app';
import { boardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { setEditorSavePromise } from '$lib/stores/editorSave';
import { mockData } from '../../../vitest-setup';

/** #915: the record now also carries where the board was scrolled (jsdom has no layout, so all zero). */
const BOARD_SCROLL = { left: 0, top: 0, columns: expect.any(Object) };

// Shims the mocked window lacks (see KanbanBoard.folderTabs.test.ts).
const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const PROJECT_ID = 'project-open';
const NOW = '2026-12-18T00:00:00Z';
const F = { alpha: 'folder-alpha', beta: 'folder-beta', general: 'folder-general' };

function folder(id: string, name: string) {
  return { id, name, parent_id: PROJECT_ID, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false };
}
const ROWS = [
  { id: PROJECT_ID, name: 'Open Project', sort_order: 0, created_at: NOW, updated_at: NOW, default_folder_id: F.general },
  folder(F.general, 'General'),
  folder(F.beta, 'Beta'),
  folder(F.alpha, 'Alpha'),
];
function card(id: string, title: string, folderId: string, extra: Record<string, unknown> = {}) {
  return {
    id, title, content_preview: '', status: 'cabinet', priority: 'medium', due_date: null,
    project_id: PROJECT_ID, folder_id: folderId, parent_id: null, note_type: null, sort_order: 0,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW, ...extra,
  };
}

/** What navigateTo was called with, and the record at the moment of each call. */
let navCalls: Array<{ dest: any; record: any }> = [];

function spyNavigate(impl?: () => Promise<any>) {
  return vi.spyOn(navigation, 'navigateTo').mockImplementation(((dest: any) => {
    navCalls.push({ dest, record: get(boardReturn) });
    return impl ? impl() : Promise.resolve({ threadId: 't', messages: [], shouldClearMessages: false, shouldLoadMessages: false });
  }) as any);
}

async function mountBoard(context: Record<string, unknown> = {}) {
  mockData.projects = ROWS as any[];
  projects.set(ROWS as any);
  canvasState.set({
    view: 'kanban', data: {},
    context: { projectId: PROJECT_ID, projectName: 'Open Project', ...context },
  } as any);
  const result = render(KanbanBoard, { props: {} });
  // #1139: New Note and New Sheet are the Desk band's buttons; they call the board's registered handlers.
  mountBand();
  await vi.waitFor(() => expect(result.container.querySelector('.kanban-columns')).toBeTruthy());
  return result;
}
function tabByName(container: HTMLElement, name: string): HTMLElement {
  const t = Array.from(container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'))
    .find(x => x.querySelector('.folder-tab-name')?.textContent === name);
  expect(t, `a tab named ${name}`).toBeTruthy();
  return t as HTMLElement;
}
function cardEl(title: string): HTMLElement {
  const el = screen.getByText(title).closest('.pane-card');
  expect(el, `card ${title}`).toBeTruthy();
  return el as HTMLElement;
}
function pressCmdN() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));
}
const clickNewNote = () => fireEvent.click(screen.getByTitle('New Note'));
const clickNewSheet = () => fireEvent.click(screen.getByTitle('New Sheet'));

/** Lets pending promise work finish without a timer: microtasks, then Svelte's flush. */
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await tick();
}

const SOURCE = readFileSync(resolve(__dirname, 'KanbanBoard.svelte'), 'utf-8');
function codeOnly(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

beforeEach(() => {
  navCalls = [];
  mockData.tasks = [
    card('c-a1', 'Alpha one', F.alpha),
    card('c-b1', 'Beta one', F.beta),
    card('c-s1', 'Sheet one', F.general, { note_type: 'sheet' }),
  ] as any[];
  mockData.noteContents = {};
  mockData.nextId = 1;
  activeNote.set(null);
  activeProject.set(ROWS[0] as any);
  clearBoardReturn();
  setEditorSavePromise(Promise.resolve());
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
  clearBoardReturn();
  setEditorSavePromise(Promise.resolve());
});

describe('#917 a card click opens the card on the Desk', () => {
  it('1: calls navigateTo once with note_editor, the board\'s project, and the card\'s id, and sets no $activeNote', async () => {
    const navSpy = spyNavigate();
    await mountBoard();
    await fireEvent.click(cardEl('Alpha one'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    // toEqual: no sessionId, no folderId, nothing else rides along.
    expect(navCalls[0].dest).toEqual({ view: 'note_editor', projectId: PROJECT_ID, noteId: 'c-a1' });
    await tick();
    expect(get(activeNote)).toBeNull();
  });

  it('2: the record is written before navigateTo: All cards writes folderId null, a folder tab writes that folder', async () => {
    spyNavigate();
    const { container } = await mountBoard();
    await fireEvent.click(cardEl('Alpha one'));
    await vi.waitFor(() => expect(navCalls.length).toBe(1));
    expect(navCalls[0].record).toEqual({ projectId: PROJECT_ID, folderId: null, scroll: BOARD_SCROLL });

    clearBoardReturn();
    await fireEvent.click(tabByName(container, 'Beta'));
    await fireEvent.click(cardEl('Beta one'));
    await vi.waitFor(() => expect(navCalls.length).toBe(2));
    expect(navCalls[1].record).toEqual({ projectId: PROJECT_ID, folderId: F.beta, scroll: BOARD_SCROLL });
  });

  it('3: a sheet card opens the same way, and the board builds no note meta by hand', async () => {
    spyNavigate();
    await mountBoard();
    await fireEvent.click(cardEl('Sheet one'));
    await vi.waitFor(() => expect(navCalls.length).toBe(1));
    expect(navCalls[0].dest).toEqual({ view: 'note_editor', projectId: PROJECT_ID, noteId: 'c-s1' });

    const code = codeOnly(SOURCE);
    expect(code).not.toMatch(/note_type\s*:/);
    expect(code).not.toMatch(/\$activeNote\s*=/);
    expect(code).not.toMatch(/activeNote\.set\(/);
  });

  it('4: after a card click no Editor, StatusBar, or .kanban-editor-panel is in the board, and the chat session is untouched', async () => {
    spyNavigate();
    const switchSpy = vi.spyOn(api, 'switchSession');
    activeChatThreadId.set('session-before');
    const { container } = await mountBoard();
    await fireEvent.click(cardEl('Alpha one'));
    await vi.waitFor(() => expect(navCalls.length).toBe(1));
    await tick();
    expect(container.querySelector('.kanban-editor-panel')).toBeNull();
    expect(container.querySelector('.kanban-editor-resize')).toBeNull();
    expect(container.querySelector('[data-testid="note-editor"]')).toBeNull();
    expect(container.querySelector('.status-bar')).toBeNull();
    expect(switchSpy).not.toHaveBeenCalled();
    expect(get(activeChatThreadId)).toBe('session-before');
    expect('sessionId' in navCalls[0].dest).toBe(false);
  });
});

describe('#917 New Note, New Sheet, and Cmd+N open the new item on the Desk', () => {
  it('5: New Note on All cards creates with no folder, writes a null record, navigates to the new id, and reloads the board zero more times', async () => {
    const navSpy = spyNavigate();
    const createSpy = vi.spyOn(api, 'createNoteInProject');
    const listSpy = vi.spyOn(api, 'listNotesForKanban');
    await mountBoard();
    const listBefore = listSpy.mock.calls.length;
    await clickNewNote();
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][1]).toBeUndefined();
    const created = await createSpy.mock.results[0].value;
    expect(navCalls[0].dest).toEqual({ view: 'note_editor', projectId: PROJECT_ID, noteId: created.id });
    expect(navCalls[0].record).toEqual({ projectId: PROJECT_ID, folderId: null, scroll: BOARD_SCROLL });
    expect(listSpy.mock.calls.length).toBe(listBefore);
    expect(get(activeNote)).toBeNull();
  });

  const cases: Array<[string, () => Promise<unknown> | void, 'note' | 'sheet']> = [
    ['New Note', clickNewNote, 'note'],
    ['New Sheet', clickNewSheet, 'sheet'],
    ['Cmd+N', pressCmdN, 'note'],
  ];
  for (const [label, act, kind] of cases) {
    it(`6: ${label} on a folder tab creates in that folder (PIN), records that folder, and navigates`, async () => {
      const navSpy = spyNavigate();
      const noteSpy = vi.spyOn(api, 'createNoteInProject');
      const sheetSpy = vi.spyOn(api, 'createSheet');
      const { container } = await mountBoard();
      await fireEvent.click(tabByName(container, 'Beta'));
      await act();
      // PIN half: the folder goes to the create call.
      if (kind === 'note') {
        await vi.waitFor(() => expect(noteSpy).toHaveBeenCalled());
        expect(noteSpy.mock.calls[0][1]).toBe(F.beta);
      } else {
        await vi.waitFor(() => expect(sheetSpy).toHaveBeenCalled());
        expect((sheetSpy.mock.calls[0][0] as any).folder_id).toBe(F.beta);
      }
      // Red half: it navigates to the new item with the tab recorded.
      await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
      expect(navCalls[0].record).toEqual({ projectId: PROJECT_ID, folderId: F.beta, scroll: BOARD_SCROLL });
      expect(navCalls[0].dest.view).toBe('note_editor');
      expect(navCalls[0].dest.projectId).toBe(PROJECT_ID);
      const made = kind === 'note' ? await noteSpy.mock.results[0].value : (await sheetSpy.mock.results[0].value).note_meta;
      expect(navCalls[0].dest.noteId).toBe(made.id);
    });
  }

  it('7: a create that fails navigates nowhere and leaves no record (a success first proves the path navigates)', async () => {
    const navSpy = spyNavigate();
    const noteSpy = vi.spyOn(api, 'createNoteInProject');
    const sheetSpy = vi.spyOn(api, 'createSheet');
    await mountBoard();
    await clickNewNote();
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    clearBoardReturn();

    noteSpy.mockRejectedValueOnce(new Error('create failed'));
    sheetSpy.mockRejectedValueOnce(new Error('create failed'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await clickNewNote();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalledTimes(2));
    await clickNewSheet();
    await vi.waitFor(() => expect(sheetSpy).toHaveBeenCalledTimes(1));
    await tick();
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(get(boardReturn)).toBeNull();
    expect(errSpy).toHaveBeenCalled();
  });

  it('8: if the user left the board while the create was running, nothing navigates and no record is left (a stay-put case first)', async () => {
    const navSpy = spyNavigate();
    const real = api.createNoteInProject;
    let hold = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const noteSpy = vi.spyOn(api, 'createNoteInProject').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (hold) await gate;
      return real(...args);
    });
    await mountBoard();
    await clickNewNote();
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    clearBoardReturn();
    hold = true;
    await clickNewNote();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalledTimes(2));
    // The user goes to Home while the create is in flight.
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    release();
    await flush();
    await tick();
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(get(boardReturn)).toBeNull();
  });

  it('9: when navigateTo throws the record is cleared; when it succeeds the record is present', async () => {
    const navSpy = spyNavigate();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mountBoard();
    await fireEvent.click(cardEl('Alpha one'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    await tick();
    expect(get(boardReturn)).toEqual({ projectId: PROJECT_ID, folderId: null, scroll: BOARD_SCROLL });

    clearBoardReturn();
    navSpy.mockImplementation((() => Promise.reject(new Error('nav failed'))) as any);
    await fireEvent.click(cardEl('Beta one'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(get(boardReturn)).toBeNull());
    expect(errSpy).toHaveBeenCalled();
  });

  it('10: the open waits for a pending editor save before navigating', async () => {
    const navSpy = spyNavigate();
    await mountBoard();
    let finishSave!: () => void;
    setEditorSavePromise(new Promise<void>((r) => { finishSave = r; }));
    await fireEvent.click(cardEl('Alpha one'));
    await flush();
    await tick();
    expect(navSpy).not.toHaveBeenCalled();
    expect(get(boardReturn)).toBeNull();
    finishSave();
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navCalls[0].dest.noteId).toBe('c-a1');
  });
});

describe('#917 the side panel and its plumbing are gone', () => {
  it('11: no pane-select-note listener, no startEditorResize, no width key, no Editor import in KanbanBoard.svelte', () => {
    const code = codeOnly(SOURCE);
    expect(code).not.toMatch(/pane-select-note/);
    expect(code).not.toMatch(/startEditorResize/);
    expect(code).not.toMatch(/pane-project-kanban-editor-width/);
    expect(code).not.toMatch(/import\s+Editor\b/);
    expect(code).not.toMatch(/import\s+StatusBar\b/);
    expect(code).not.toMatch(/kanban-editor-(panel|resize)/);
    expect(code).not.toMatch(/\b(splitViewRef|isEditorResizing|pendingSelectTaskId)\b/);
    // The literals other tests read stay.
    expect(SOURCE).toMatch(/async function handleCreateNewSheet\(\) \{/);
    expect(SOURCE).toMatch(/await api\.createSheet\(\{/);
    expect(SOURCE).toMatch(/clearStaleActiveNoteOnMount\(\)/);
    expect(SOURCE).toMatch(/clearBoardReturn\(\)/);
  });

  it('11b: a pane-select-note event on window does nothing to a mounted board', async () => {
    const navSpy = spyNavigate();
    await mountBoard();
    window.dispatchEvent(new CustomEvent('pane-select-note', { detail: { noteId: 'c-a1' } }));
    await flush();
    await tick();
    expect(navSpy).not.toHaveBeenCalled();
    expect(get(activeNote)).toBeNull();
    expect(get(boardReturn)).toBeNull();
  });

  it('12 (PIN): a mouse down outside the card menu closes it', async () => {
    spyNavigate();
    const { container } = await mountBoard();
    await fireEvent.contextMenu(cardEl('Alpha one'), { clientX: 120, clientY: 140 });
    await vi.waitFor(() => expect(container.querySelector('[data-testid="card-menu"]')).toBeTruthy());
    await fireEvent.mouseDown(container.querySelector('.kanban-columns') as HTMLElement);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="card-menu"]')).toBeNull());
  });
});

describe('#1123 the record does not outlive an open that was overtaken', () => {
  it('20: a card open overtaken by Home before the note view mounts leaves no record', async () => {
    // navigateTo answers "stale": another navigation (Home) took the Desk first, so it returns normally.
    const navSpy = spyNavigate(async () => {
      canvasState.set({ view: 'home', data: {}, context: {} } as any);
      return { threadId: 't', messages: [], shouldClearMessages: false, shouldLoadMessages: false };
    });
    await mountBoard();
    await fireEvent.click(cardEl('Alpha one'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    // The record was written before the call (the trip began) ...
    expect(navCalls[0].record).toEqual({ projectId: PROJECT_ID, folderId: null, scroll: BOARD_SCROLL });
    await flush();
    // ... and is gone once the Desk showed Home, with no note view ever mounted.
    expect(get(boardReturn)).toBeNull();
  });
});
