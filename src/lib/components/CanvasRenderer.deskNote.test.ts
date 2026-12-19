/**
 * CanvasRenderer.deskNote.test.ts: #916 (part of #799), spec
 * `docs/spec/home-views.md` §42.5 and `docs/spec/data-refresh.md` §34.5.
 *
 * The note view on the Desk, driven through the real `CanvasRenderer`, the
 * real `navigateTo`, and the real `Editor`: `note_editor` is drawn by
 * `DeskNote`; Board leaves no note open and keeps the
 * chat's session; Escape does nothing; a note that cannot be loaded shows a
 * message; the shell and the Editor survive a note switch, a data-change
 * event, and a same-note echo; a trash of the open note, from anywhere,
 * closes to its board once with "Moved to Trash"; the message has no timer.
 *
 * Red at base: `CanvasRenderer` drew the old folder view for `note_editor`, which
 * closed the note on Escape, shows no message on a failed load, and has no
 * Board control or trash notice.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import CanvasRenderer from './CanvasRenderer.svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import * as noteService from '$lib/services/noteService';
import { canvasState } from '$lib/stores/canvas';
import { activeProject, projects, activeNote, activeChatThreadId } from '$lib/stores/app';
import { rememberBoardReturn, clearBoardReturn, boardReturn } from '$lib/stores/boardReturn';
import { showDeskNotice, clearDeskNotice, deskNotice } from '$lib/stores/deskNotice';
import { dispatchDataChanged, ENTITY_NOTE, ENTITY_SHEET, REASON_DELETED, REASON_EDITED } from '$lib/refreshEvent';
import { mockData } from '../../../vitest-setup';
import type { Project } from '$lib/types';

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
if (typeof (globalThis as any).Range !== 'undefined' && !(globalThis as any).Range.prototype.getClientRects) {
  (globalThis as any).Range.prototype.getClientRects = function () { return []; };
  (globalThis as any).Range.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() { return this; } };
  };
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = function () { return [] as any; };
}

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

const stamp = '2026-12-18T00:00:00Z';
const PROJECT: Project = { id: 'p-desk', name: 'Desk Project', parent_id: null, default_folder_id: 'f-default', created_at: stamp, updated_at: stamp } as any;
const FOLDER: Project = { id: 'f-default', name: 'General', parent_id: 'p-desk', is_system: false, created_at: stamp, updated_at: stamp } as any;
const OTHER_FOLDER: Project = { id: 'f-other', name: 'Ideas', parent_id: 'p-desk', is_system: false, created_at: stamp, updated_at: stamp } as any;

function row(id: string, title: string, extra: Record<string, unknown> = {}) {
  return { id, title, content: `${title} body`, status: 'cabinet', priority: 'medium', project_id: 'p-desk', folder_id: 'f-default', tags: [], created_at: stamp, updated_at: stamp, ...extra };
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await tick();
  }
}

async function openNote(noteId: string, projectId: string | null = 'p-desk') {
  await navigation.navigateTo({ view: 'note_editor', projectId: projectId ?? undefined, noteId });
  await flush();
}

const deskNoteEl = () => document.querySelector('.desk-note');
const editorEl = () => document.querySelector('.desk-note .ProseMirror');
const failureShown = () => (document.body.textContent ?? '').includes('This note could not be opened.');
// #1139: Board is the Desk frame's band button, not part of the note view.
const boardButton = () => document.querySelector('[data-testid="desk-band-board"]') as HTMLElement | undefined;

beforeEach(() => {
  mockData.tasks = [row('n-a', 'Note A'), row('n-b', 'Note B'), row('n-agent', 'Agent daily', { project_id: null, folder_id: null }), row('s-a', 'Sheet A', { note_type: 'sheet' })] as any;
  mockData.noteContents = { 'n-a': 'Note A body', 'n-b': 'Note B body', 'n-agent': 'Agent daily body' };
  mockData.projects = [PROJECT, FOLDER, OTHER_FOLDER] as any;

  canvasState.set({ view: 'search_results', data: {}, context: {} } as any);
  activeProject.set(null);
  projects.set([PROJECT, FOLDER, OTHER_FOLDER]);
  activeNote.set(null);
  activeChatThreadId.set('sess-keep');
  clearDeskNotice();

  vi.spyOn(api, 'listTasks').mockResolvedValue([]);
  vi.spyOn(api, 'listNotesByProject').mockResolvedValue([]);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  vi.spyOn(api, 'getActiveSession').mockResolvedValue({ id: 'sess-launch' } as any);
  vi.spyOn(api, 'getChatMessages').mockResolvedValue([]);
  vi.spyOn(api, 'searchNotes').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  activeProject.set(null);
  projects.set([]);
  activeNote.set(null);
  activeChatThreadId.set(null as any);
  clearDeskNotice();
});

describe('#916 the note view is DeskNote', () => {
  it('note_editor renders DeskNote; a stray notes_browser state draws the Unknown view fallback and no folder view (#920)', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    expect(deskNoteEl(), 'note_editor draws DeskNote').not.toBeNull();
    expect(document.querySelector('.project-aggregate-view'), 'no folder view is drawn for note_editor').toBeNull();
    expect(document.querySelectorAll('.ProseMirror').length, 'one Editor, mounted once').toBe(1);

    canvasState.set({ view: 'notes_browser', data: {}, context: { projectId: 'p-desk' } } as any);
    await flush();
    expect(document.body.textContent, 'the fallback names the unknown view').toContain('Unknown view: notes_browser');
    expect(document.querySelector('.project-aggregate-view'), 'a stray notes_browser draws no folder view').toBeNull();
    expect(deskNoteEl()).toBeNull();
  }, 15000);

  it('after Board activeNote is null and context.noteId is undefined', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    expect(boardButton(), 'the Board button').toBeTruthy();
    await fireEvent.click(boardButton()!);
    await flush();
    expect(get(activeNote)).toBeNull();
    expect(get(canvasState).view).toBe('kanban');
    expect(get(canvasState).context.projectId).toBe('p-desk');
    expect(get(canvasState).context.noteId).toBeUndefined();
  }, 15000);

  it('opening a note and Board leave activeChatThreadId and the session unchanged', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    expect(get(activeChatThreadId)).toBe('sess-keep');
    expect(boardButton(), 'the Board button').toBeTruthy();
    await fireEvent.click(boardButton()!);
    await flush();
    expect(get(canvasState).view).toBe('kanban');
    expect(get(activeChatThreadId)).toBe('sess-keep');
    expect(api.getActiveSession).not.toHaveBeenCalled();
  }, 15000);

  it('Escape on an open note changes nothing', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    // Any open Editor, so that on the old folder view this fails on Escape itself.
    await vi.waitFor(() => expect(document.querySelector('.ProseMirror')).not.toBeNull());
    const node = document.querySelector('.ProseMirror')!;
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(get(activeNote)?.meta.id).toBe('n-a');
    expect(get(canvasState).view).toBe('note_editor');
    expect(document.querySelector('.ProseMirror')).toBe(node);
    expect(deskNoteEl(), 'the note view is DeskNote').not.toBeNull();
  }, 15000);
});

describe('#916 a note that cannot be loaded', () => {
  it('an unknown id, a note with no resolvable project, and a null load each show the message and Board', async () => {
    render(CanvasRenderer, { props: {} });

    // An unknown id: the read fails.
    await openNote('n-missing');
    expect(deskNoteEl()).not.toBeNull();
    expect(failureShown(), 'unknown id: the message').toBe(true);
    expect(boardButton(), 'unknown id: Board').toBeTruthy();

    // A note with no resolvable project: navigateTo finds no project for it.
    await openNote('n-agent', null);
    expect(get(canvasState).context.projectId).toBeUndefined();
    expect(failureShown(), 'no project: the message').toBe(true);
    expect(boardButton(), 'no project: Board').toBeTruthy();

    // A null load.
    vi.spyOn(noteService, 'loadNoteWithJson').mockResolvedValueOnce(null);
    await openNote('n-b');
    expect(failureShown(), 'null load: the message').toBe(true);
    expect(boardButton(), 'null load: Board').toBeTruthy();

    // A good load afterwards clears the message.
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    expect(failureShown()).toBe(false);
  }, 20000);

  it('a failed load clears a note left open before; a note already open with no project is not a failure', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());

    // A failure must not leave the earlier note showing under the new id.
    await openNote('n-missing');
    expect(get(activeNote), 'the earlier note is no longer open').toBeNull();
    expect(editorEl()).toBeNull();
    expect(failureShown()).toBe(true);

    // Load a note through the loader, then open a project-less note the way
    // selectNote does (the note first, then the view with no project).
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    const raw: any = await api.getNoteRaw('n-agent');
    activeNote.set({ meta: { ...raw.meta, slug: 'n-agent' }, content: raw.content } as any);
    canvasState.set({ view: 'note_editor', data: {}, context: { noteId: 'n-agent' } } as any);
    await flush();
    expect(get(activeNote)?.meta.id, 'the open note stays open').toBe('n-agent');
    expect(failureShown(), 'no message for a note that is open').toBe(false);
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
  }, 20000);
});

describe('#916 the shell and the Editor stay mounted', () => {
  it('the shell stays mounted while activeNote is null during a note switch', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    const shell = deskNoteEl();
    expect(shell).not.toBeNull();

    activeNote.set(null);
    await flush();
    expect(deskNoteEl(), 'the shell during the null gap').toBe(shell);

    const raw: any = await api.getNoteRaw('n-b');
    await noteService.selectNote({ ...raw.meta, slug: 'n-b' }, { projectId: 'p-desk' });
    await flush();
    expect(get(activeNote)?.meta.id).toBe('n-b');
    expect(deskNoteEl(), 'the same shell after the switch').toBe(shell);
  }, 15000);

  it('the Editor DOM node survives pane-data-changed for the open note and a same-note canvasState echo', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    const node = editorEl();
    expect(deskNoteEl()).not.toBeNull();

    dispatchDataChanged('n-a', ENTITY_NOTE, REASON_EDITED);
    await flush();
    expect(editorEl(), 'after a data-changed event').toBe(node);

    canvasState.update((s) => ({ ...s, context: { ...s.context, noteId: 'n-a' } }));
    await flush();
    expect(editorEl(), 'after a same-note echo').toBe(node);
    expect(get(activeNote)?.meta.id).toBe('n-a');
  }, 15000);
});

describe('#916 a trashed note closes to its board', () => {
  it('a deleted event for the open id (note or sheet) closes to the board and shows "Moved to Trash"; an event for another id does nothing', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    // Any open Editor, so that on the old folder view this fails on the trash itself.
    await vi.waitFor(() => expect(document.querySelector('.ProseMirror')).not.toBeNull());

    // Another id: nothing.
    dispatchDataChanged('n-b', ENTITY_NOTE, REASON_DELETED);
    await flush();
    expect(get(canvasState).view).toBe('note_editor');
    expect(get(activeNote)?.meta.id).toBe('n-a');
    expect(document.querySelector('.desk-notice')).toBeNull();

    // The open note, from the agent or the Trash page: closes to its board.
    dispatchDataChanged('n-a', ENTITY_NOTE, REASON_DELETED);
    await flush();
    expect(get(canvasState).view).toBe('kanban');
    expect(get(canvasState).context.projectId).toBe('p-desk');
    expect(get(activeNote)).toBeNull();
    const notice = document.querySelector('.desk-notice');
    expect(notice, 'the message on the board').not.toBeNull();
    expect(notice!.getAttribute('role')).toBe('status');
    expect(notice!.textContent).toContain('Moved to Trash');

    // A sheet: the same, matched on id only.
    clearDeskNotice();
    await openNote('s-a');
    await vi.waitFor(() => expect(get(activeNote)?.meta.id).toBe('s-a'));
    dispatchDataChanged('s-a', ENTITY_SHEET, REASON_DELETED);
    await flush();
    expect(get(canvasState).view).toBe('kanban');
    expect(get(activeNote)).toBeNull();
    expect(document.querySelector('.desk-notice')?.textContent).toContain('Moved to Trash');
  }, 20000);

  it("trash from the note's own menu navigates once, not twice", async () => {
    const nav = vi.spyOn(navigation, 'navigateTo');
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    nav.mockClear();

    const more = document.querySelector('.desk-note .tpl-more-btn') as HTMLElement;
    expect(more, 'the note menu button').not.toBeNull();
    await fireEvent.click(more);
    const trash = document.querySelector('.desk-note .tpl-mi--danger') as HTMLElement;
    expect(trash, 'Move to trash').not.toBeNull();
    await fireEvent.click(trash);
    await vi.waitFor(() => expect(get(canvasState).view).toBe('kanban'));
    await flush();

    expect(nav).toHaveBeenCalledTimes(1);
    expect(nav).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-desk', folderId: undefined });
    expect(document.querySelector('.desk-notice')?.textContent).toContain('Moved to Trash');
    expect(mockData.tasks.some((t: any) => t.id === 'n-a')).toBe(false);
  }, 15000);
});

describe('#916 Cmd+N on the note view (pin)', () => {
  // A PIN, green at base: createNewNote already uses the project's default
  // folder (noteService.ts). It holds the ruling in place for DeskNote.
  it("Cmd+N path: createNewNote on the note view uses the project's default folder, not context.folderId", async () => {
    const create = vi.spyOn(api, 'createNoteInProject');
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-desk', folderId: 'f-other', noteId: 'n-a' } } as any);
    await noteService.createNewNote();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toBe('p-desk');
    expect(create.mock.calls[0][1]).toBe('f-default');
    expect(get(canvasState).context.folderId).toBe('f-default');
  });
});

describe('#1114 Cmd+N on an open note clears the board record', () => {
  it('25: a card opened from the tab Ideas, Cmd+N, then Board: the board opens on All cards (folderId undefined), and the new note is in the default folder', async () => {
    clearBoardReturn();
    activeProject.set(PROJECT);
    render(CanvasRenderer, { props: {} });
    // The trip a card open starts: the record names the Ideas tab, then the note fills the Desk.
    rememberBoardReturn('p-desk', 'f-other');
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    expect(get(boardReturn), 'the record is live while the note is open').toEqual({ projectId: 'p-desk', folderId: 'f-other' });

    const create = vi.spyOn(api, 'createNoteInProject').mockResolvedValue({
      id: 'n-new', slug: 'n-new', title: 'Untitled', notebook: 'Desk Project/General', preview: '', content_preview: '',
      created_at: stamp, updated_at: stamp, pinned: false, word_count: 0, tags: [], project_id: 'p-desk', folder_id: 'f-default',
    } as any);
    await noteService.createNewNote();
    await flush();
    expect(create.mock.calls[0][1], 'the new note starts in the default folder (PIN)').toBe('f-default');
    expect(get(boardReturn), 'Cmd+N ended the trip').toBeNull();

    const nav = vi.spyOn(navigation, 'navigateTo');
    await vi.waitFor(() => expect(boardButton()).toBeTruthy());
    await fireEvent.click(boardButton()!);
    await flush();
    expect(nav).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-desk', folderId: undefined });
  }, 15000);
});

describe('#916 the Desk message', () => {
  it('the notice stays with fake timers never advanced; closes on its button and when the view changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    render(CanvasRenderer, { props: {} });
    await flush();

    showDeskNotice('Moved to Trash', 'search_results');
    await flush();
    const notice = () => document.querySelector('.desk-notice');
    expect(notice(), 'shown').not.toBeNull();
    expect(notice()!.getAttribute('role')).toBe('status');
    expect(vi.getTimerCount(), 'no timer of any kind was started for it').toBe(0);
    await flush();
    expect(notice(), 'still shown: nothing takes it away but the user or the view').not.toBeNull();

    // A change of context on the same view keeps it.
    canvasState.update((s) => ({ ...s, context: { ...s.context, searchQuery: 'x' } }));
    await flush();
    expect(notice()).not.toBeNull();

    // Its close button.
    const close = notice()!.querySelector('button') as HTMLElement;
    expect(close, 'a close button').not.toBeNull();
    await fireEvent.click(close);
    await flush();
    expect(notice()).toBeNull();
    expect(get(deskNotice)).toBeNull();

    // A change of view.
    showDeskNotice('Moved to Trash', 'search_results');
    await flush();
    expect(notice()).not.toBeNull();
    canvasState.set({ view: 'welcome', data: {}, context: {} } as any);
    await flush();
    expect(notice()).toBeNull();
    expect(get(deskNotice)).toBeNull();
  });
});

describe('#916 the Desk message is kept while the view has not moved', () => {
  it('a context-only change on the note view does not clear it; a real view change away does', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());

    // The notice is set for the board before the view has moved to it.
    showDeskNotice('Moved to Trash', 'kanban');
    await flush();
    expect(get(canvasState).view).toBe('note_editor');
    canvasState.update((s) => ({ ...s, context: { ...s.context, searchQuery: 'x' } }));
    await flush();
    expect(get(deskNotice), 'a context write on the same view keeps it').not.toBeNull();

    // The view moves to the board it names: kept. Then to another view: cleared.
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-desk' } } as any);
    await flush();
    expect(get(deskNotice)).not.toBeNull();
    canvasState.set({ view: 'welcome', data: {}, context: {} } as any);
    await flush();
    expect(get(deskNotice)).toBeNull();
  }, 15000);
});

describe('#916 the Desk message: where it sits and how it looks (source scan of the rules)', () => {
  const src = readFileSync(resolve(__dirname, 'CanvasRenderer.svelte'), 'utf-8');
  const rule = (sel: string) => {
    const m = src.match(new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`));
    expect(m, `a rule for ${sel}`).not.toBeNull();
    return m![1];
  };
  it('.desk-notice is absolute, has no teal, no hardcoded colour, and no setTimeout', () => {
    const body = rule('.desk-notice');
    expect(body).toMatch(/position:\s*absolute/);
    expect(body).not.toMatch(/rgba\(\s*0,\s*228,\s*228/);
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toMatch(/position:\s*fixed/);
    expect(body).toMatch(/z-index:\s*\d+/);
    expect(body).not.toMatch(/z-index:\s*(\d{4,})/);
  });
  it('.canvas-container is position: relative and starts no stacking context', () => {
    const body = rule('.canvas-container');
    expect(body).toMatch(/position:\s*relative/);
    expect(body).not.toMatch(/z-index|transform|opacity/);
  });
});


// #1123: the board does not read its cards while a save from the closing note
// is in flight. These run the real CanvasRenderer, DeskNote, KanbanBoard, and
// Editor, with the save held open at the api. They decide whether the board's
// wait needs a flush (`tick()`) before it reads the shared promise.
describe('#1123 Board right after an edit waits for the save (real Desk, board, and Editor)', () => {
  function kanbanCard(id: string, title: string) {
    return {
      id, title, content_preview: '', status: 'cabinet', priority: 'medium', due_date: null,
      project_id: 'p-desk', folder_id: 'f-default', parent_id: null, note_type: null, sort_order: 0,
      tags: [], pinned: false, word_count: 0, created_at: stamp, updated_at: stamp,
    };
  }
  let release!: () => void;
  let saveCalls: number;
  let listSpy: ReturnType<typeof vi.spyOn>;
  /** The title the held save will have stored once it is released. */
  let stored: Record<string, string>;

  beforeEach(() => {
    saveCalls = 0;
    stored = {};
    const held = new Promise<void>((r) => { release = r; });
    vi.spyOn(api, 'saveNote').mockImplementation((async (_p: string, slug: string, _c: string, title?: string) => {
      saveCalls++;
      await held;
      if (title) stored[slug] = title;
      return {} as any;
    }) as any);
    listSpy = vi.spyOn(api, 'listNotesForKanban').mockImplementation((async () => [
      kanbanCard('n-a', stored['n-a'] ?? 'Note A'),
      kanbanCard('n-b', 'Note B'),
    ]) as any);
  });

  const titleInput = () => document.querySelector('[data-testid="note-title-input"]') as HTMLInputElement;
  async function editTitleThenLeave(leave: () => Promise<void>) {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(titleInput()).not.toBeNull());
    await fireEvent.focus(titleInput());
    await fireEvent.input(titleInput(), { target: { value: 'Renamed A' } });
    // A real click on Board blurs the title first: the blur save starts here.
    await fireEvent.blur(titleInput());
    await flush();
    expect(saveCalls, 'the blur started the save').toBe(1);
    await leave();
    await flush();
  }

  it('14: edit the title, press Board with the save held: the board does not read until the save resolves, then the card shows the new title', async () => {
    await editTitleThenLeave(async () => { await fireEvent.click(boardButton()!); });
    expect(get(canvasState).view, 'the board is the view').toBe('kanban');
    expect(listSpy, 'no read while the save is held').not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Loading tasks...');

    release();
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed A'));
    expect(document.body.textContent, 'not the old title').not.toContain('Note A');
  }, 15000);

  it('14b: edit the body and press Board before the debounce fires: the save is made as the note closes (destroy), and the board still waits for it with no flush added', async () => {
    render(CanvasRenderer, { props: {} });
    await openNote('n-a');
    await vi.waitFor(() => expect(editorEl()).not.toBeNull());
    (editorEl() as any).editor.commands.insertContent(' typed');
    await flush();
    expect(saveCalls, 'the 500 ms debounce has not saved yet').toBe(0);
    await fireEvent.click(boardButton()!);
    await flush();
    expect(saveCalls, 'the note closing started the destroy save').toBe(1);
    expect(get(canvasState).view).toBe('kanban');
    expect(listSpy, 'no read while the destroy save is held').not.toHaveBeenCalled();

    release();
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.querySelector('.kanban-columns')).not.toBeNull());
  }, 15000);

  it('15: the same through the left menu: navigateTo kanban from the open note, one rule for every exit', async () => {
    await editTitleThenLeave(async () => {
      activeNote.set(null);
      await navigation.navigateTo({ view: 'kanban', projectId: 'p-desk' });
    });
    expect(get(canvasState).view).toBe('kanban');
    expect(listSpy, 'no read while the save is held').not.toHaveBeenCalled();

    release();
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Renamed A'));
  }, 15000);

  it('16: PIN: a wiki link to another note still waits for the save (selectNote awaits the shared promise)', async () => {
    let finish!: () => void;
    const held = new Promise<void>((r) => { finish = r; });
    const { setEditorSavePromise } = await import('$lib/stores/editorSave');
    setEditorSavePromise(held);
    const read = vi.spyOn(api, 'readNote').mockResolvedValue({ meta: { id: 'n-b', slug: 'n-b', notebook: 'Desk Project/General', title: 'Note B', project_id: 'p-desk', folder_id: 'f-default' }, content: 'Note B body' } as any);
    const picked = noteService.selectNote({ id: 'n-b', slug: 'n-b', notebook: 'Desk Project/General', title: 'Note B' } as any, { projectId: 'p-desk' });
    await flush();
    expect(read, 'no read of the next note while the save is held').not.toHaveBeenCalled();
    finish();
    await picked;
    expect(read).toHaveBeenCalled();
    setEditorSavePromise(Promise.resolve());
  }, 15000);
});
