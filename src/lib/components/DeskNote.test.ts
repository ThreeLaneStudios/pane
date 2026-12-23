/**
 * DeskNote.test.ts: #916 (part of #799), spec `docs/spec/home-views.md` §42.5
 * and §42.7.
 *
 * The note view's own host, rendered with the real `Editor`: the header names
 * the note's own project and folder, the Board control goes to the note's own
 * project board (the recorded folder tab when the record is for that project,
 * else All cards; Home when there is no board, ruling D2), the record is
 * cleared when the note view goes away to anything but another note or the
 * board, a folder move keeps the note open, and a daily note is read-only.
 *
 * Red on the stub: the stub renders an empty box, so no header, no Board, no
 * Editor.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import DeskNote from './DeskNote.svelte';
import { mountBand, bandButton } from './_mountBand';
import { deskActions } from '$lib/stores/deskActions';
import * as noteService from '$lib/services/noteService';
import * as navigation from '$lib/services/navigation';
import * as api from '$lib/api';
import { deskSteps, startDeskHistory } from '$lib/stores/deskHistory';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, projects } from '$lib/stores/app';
import { boardReturn, rememberBoardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { dispatchDataChanged, ENTITY_NOTE, REASON_DELETED } from '$lib/refreshEvent';
import { openNoteFromSwitcher } from '$lib/utils/quickSwitcherOpen';
import { mockData } from '../../../vitest-setup';
import type { NoteContent, Project } from '$lib/types';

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
const P1 = { id: 'p-one', name: 'Website Redesign', parent_id: null, created_at: stamp, updated_at: stamp } as unknown as Project;
const F1 = { id: 'f-one', name: 'Design', parent_id: 'p-one', is_system: false, created_at: stamp, updated_at: stamp } as unknown as Project;
const F1B = { id: 'f-one-b', name: 'Launch', parent_id: 'p-one', is_system: false, created_at: stamp, updated_at: stamp } as unknown as Project;
const P2 = { id: 'p-two', name: 'Personal Journal', parent_id: null, created_at: stamp, updated_at: stamp } as unknown as Project;
const F2 = { id: 'f-two', name: 'Drafts', parent_id: 'p-two', is_system: false, created_at: stamp, updated_at: stamp } as unknown as Project;

function noteIn(projectId: string | null, folderId: string | null, extra: Record<string, unknown> = {}): NoteContent {
  return {
    meta: {
      id: 'n-open', slug: 'n-open', title: 'Open note', notebook: 'Website Redesign/Design',
      preview: '', content_preview: '', created_at: stamp, updated_at: stamp, pinned: false, word_count: 2, tags: [],
      project_id: projectId, folder_id: folderId, ...extra,
    } as any,
    content: 'hello world',
  };
}

let navSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clearBoardReturn();
  projects.set([P1, F1, F1B, P2, F2]);
  mockData.projects = [P1, F1, F1B, P2, F2] as any;
  mockData.tasks = [{ id: 'n-open', title: 'Open note', status: 'cabinet', project_id: 'p-one', folder_id: 'f-one', tags: [], created_at: stamp, updated_at: stamp }] as any;
  mockData.noteContents = { 'n-open': 'hello world' };
  // The canvas context deliberately names the OTHER project and folder.
  canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-two', folderId: 'f-two', noteId: 'n-open' } } as any);
  activeNote.set(noteIn('p-one', 'f-one'));
  navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  clearBoardReturn();
  projects.set([]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

/** #1139: the note view and the Desk frame's band it registers its buttons with. */
function renderNote(props: { loadFailed?: boolean } = {}) {
  const result = render(DeskNote, { props });
  const band = mountBand();
  return { ...result, unmount: () => { result.unmount(); band.unmount(); } };
}

function header() {
  const el = document.querySelector('[data-testid="desk-band"]');
  expect(el, 'the Desk has a header band').not.toBeNull();
  return el as HTMLElement;
}

function boardButton() {
  const btn = screen.queryByRole('button', { name: 'Board' });
  expect(btn, 'the header has a Board button').not.toBeNull();
  return btn as HTMLElement;
}

describe('DeskNote header (#916)', () => {
  it("header shows project and folder from the note's own ids, not from canvas context", async () => {
    renderNote();
    await tick();
    const text = header().textContent ?? '';
    expect(text).toContain('Website Redesign');
    expect(text).toContain('Design');
    expect(text).not.toContain('Personal Journal');
    expect(text).not.toContain('Drafts');
  });

  it('no title or label in the header carries the capital-S word "Settings"', async () => {
    renderNote();
    await tick();
    boardButton();
    for (const el of Array.from(document.querySelectorAll('[data-testid="desk-band"] [title], [data-testid="desk-band"] [aria-label]'))) {
      expect(el.getAttribute('title') ?? '').not.toContain('Settings');
      expect(el.getAttribute('aria-label') ?? '').not.toContain('Settings');
    }
  });
});

describe('DeskNote Board (#916, §42.7)', () => {
  it("Board with no record opens the note's project board with no folderId", async () => {
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-one', folderId: undefined });
  });

  it('Board with a record for this project returns to that tab and clears the record', async () => {
    rememberBoardReturn('p-one', 'f-one');
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-one', folderId: 'f-one' });
    expect(get(boardReturn)).toBeNull();
  });

  it('a record for another project is ignored', async () => {
    rememberBoardReturn('p-two', 'f-two');
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-one', folderId: undefined });
  });

  it('Board adds a step and never goes Back (#1222)', async () => {
    navSpy.mockRestore();
    canvasState.set({ view: 'jobs', data: {}, context: {} } as any);
    const stop = startDeskHistory();
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-open' } } as any);
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(get(canvasState)).toMatchObject({ view: 'kanban', context: { projectId: 'p-one' } });
    expect(get(deskSteps).map((s) => s.noteId ?? s.view)).toEqual(['jobs', 'n-open']);
    stop();
  });

  it('Board closes the open note before it leaves', async () => {
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(get(activeNote)).toBeNull();
  });

  it('D2: an open note with no project goes to Home', async () => {
    activeNote.set(noteIn(null, null));
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'home' });
  });

  it("on a load failure Board goes to the context's project board", async () => {
    activeNote.set(null);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-two', noteId: 'gone' } } as any);
    renderNote({ loadFailed: true });
    await tick();
    expect(document.body.textContent).toContain('This note could not be opened.');
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-two', folderId: undefined });
  });

  it('D2: on a load failure with no project Board goes to Home', async () => {
    activeNote.set(null);
    canvasState.set({ view: 'note_editor', data: {}, context: { noteId: 'gone' } } as any);
    renderNote({ loadFailed: true });
    await tick();
    expect(document.body.textContent).toContain('This note could not be opened.');
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledWith({ view: 'home' });
  });
});

describe('DeskNote Board after the quick switcher (#920, PIN: Kitteh\'s audit of #1128)', () => {
  it('a note opened from the quick switcher writes no board record, so Board goes to All cards', async () => {
    await openNoteFromSwitcher({ id: 'n-open', slug: 'n-open', project_id: 'p-one', folder_id: 'f-one' } as any);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'note_editor', noteId: 'n-open', projectId: 'p-one' });
    expect(get(boardReturn)).toBeNull();
    navSpy.mockClear();
    renderNote();
    await tick();
    await fireEvent.click(boardButton());
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p-one', folderId: undefined });
  });
});

describe('DeskNote and the board record (#916, §42.7)', () => {
  it('leaving to any view but note_editor or kanban clears the record; moving to another note keeps it', async () => {
    // Another note: the note view stays, the record stays.
    rememberBoardReturn('p-one', 'f-one');
    const first = renderNote();
    await tick();
    boardButton();
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-other' } } as any);
    activeNote.set({ ...noteIn('p-one', 'f-one'), meta: { ...noteIn('p-one', 'f-one').meta, id: 'n-other', slug: 'n-other' } } as any);
    await tick();
    expect(get(boardReturn)).toEqual({ projectId: 'p-one', folderId: 'f-one' });

    // To the board: the record is left for the board (it clears it on mount).
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-one' } } as any);
    first.unmount();
    expect(get(boardReturn)).toEqual({ projectId: 'p-one', folderId: 'f-one' });

    // To the project's settings (#1139): the record is kept, the settings page reads it to say "Board".
    rememberBoardReturn('p-one', 'f-one');
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-open' } } as any);
    const toSettings = renderNote();
    await tick();
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: 'p-one' } } as any);
    toSettings.unmount();
    expect(get(boardReturn), 'leaving to project_config keeps the record').toEqual({ projectId: 'p-one', folderId: 'f-one' });

    // To anything else: cleared.
    for (const view of ['all_tasks', 'home', 'trash', 'search_results']) {
      rememberBoardReturn('p-one', 'f-one');
      canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-open' } } as any);
      const r = renderNote();
      await tick();
      boardButton();
      canvasState.set({ view, data: {}, context: {} } as any);
      r.unmount();
      expect(get(boardReturn), `leaving to ${view} clears the record`).toBeNull();
    }
  });
});

describe('DeskNote with the real Editor (#916)', () => {
  it('Folder pill move keeps the note open and the header shows the new folder', async () => {
    renderNote();
    await tick();
    await vi.waitFor(() => expect(document.querySelector('.desk-note .ProseMirror')).not.toBeNull());
    const editorNode = document.querySelector('.desk-note .ProseMirror');
    expect(header().textContent).toContain('Design');

    const pill = document.querySelector('.desk-note .folder-pill') as HTMLElement;
    expect(pill, 'the Folder pill is in the note view').not.toBeNull();
    await fireEvent.click(pill);
    let target: HTMLElement | undefined;
    await vi.waitFor(() => {
      target = Array.from(document.querySelectorAll('.folder-picker-item')).find((el) => el.textContent?.includes('Launch')) as HTMLElement | undefined;
      expect(target).toBeTruthy();
    });
    await fireEvent.click(target!);

    await vi.waitFor(() => expect(header().textContent).toContain('Launch'));
    expect(get(activeNote)?.meta.id).toBe('n-open');
    expect(get(activeNote)?.meta.folder_id).toBe('f-one-b');
    expect(navSpy).not.toHaveBeenCalled();
    // The same Editor: the id did not change, so the {#key} did not remount it.
    expect(document.querySelector('.desk-note .ProseMirror')).toBe(editorNode);
  });

  it('a daily note opens read-only', async () => {
    activeNote.set(noteIn(null, null, { note_type: 'daily', title: '2026-12-18' }));
    renderNote();
    await tick();
    await vi.waitFor(() => expect(document.querySelector('.desk-note .ProseMirror')).not.toBeNull());
    expect(document.querySelector('.desk-note .ProseMirror')!.getAttribute('contenteditable')).toBe('false');
  });

  it('a sheet is drawn by the same host', async () => {
    activeNote.set(noteIn('p-one', 'f-one', { note_type: 'sheet' }));
    renderNote();
    await tick();
    header();
    await vi.waitFor(() => expect(document.querySelector('.desk-note [data-testid="sheet-status-bar"]')).not.toBeNull());
  });

  it('a trash whose navigation failed does not stop the next note opened here from closing on its own menu delete', async () => {
    mockData.tasks = [...(mockData.tasks as any[]), { id: 'n-second', title: 'Second note', status: 'cabinet', project_id: 'p-one', folder_id: 'f-one', tags: [], created_at: stamp, updated_at: stamp }] as any;
    mockData.noteContents = { ...mockData.noteContents, 'n-second': 'second body' };
    renderNote();
    await tick();
    navSpy.mockClear();

    // First trash. The mocked navigation resolves without moving the view,
    // like a navigation that failed: this DeskNote stays mounted.
    dispatchDataChanged('n-open', ENTITY_NOTE, REASON_DELETED);
    await tick();
    expect(navSpy).toHaveBeenCalledTimes(1);

    // Another note is opened in the same mounted DeskNote, then trashed from
    // its own menu, with the deleted event missed (only onDelete closes it).
    vi.spyOn(api, 'moveToTrash').mockResolvedValue(undefined);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', folderId: 'f-one', noteId: 'n-second' } } as any);
    activeNote.set(noteIn('p-one', 'f-one', { id: 'n-second', slug: 'n-second', title: 'Second note' }));
    await tick();
    await vi.waitFor(() => expect(document.querySelector('.desk-note .tpl-more-btn')).not.toBeNull());
    await fireEvent.click(document.querySelector('.desk-note .tpl-more-btn') as HTMLElement);
    await fireEvent.click(document.querySelector('.desk-note .tpl-mi--danger') as HTMLElement);
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(2));
    expect(navSpy).toHaveBeenLastCalledWith({ view: 'kanban', projectId: 'p-one', folderId: undefined });
  });
});


describe('DeskNote registers what the band\'s buttons do (#1139 PR 2)', () => {
  const bandBtn = (id: 'board' | 'new-sheet' | 'new-note' | 'settings') => bandButton(id)!;

  it('the note view registers Board, New Note, New Sheet, and Project settings: all four band buttons are enabled', async () => {
    renderNote();
    await tick();
    for (const id of ['board', 'new-sheet', 'new-note', 'settings'] as const) expect(bandBtn(id).disabled, id).toBe(false);
  });

  it('New Note and New Sheet create in the project the band names (the note\'s own), not the context\'s, in one shared function', async () => {
    const spy = vi.spyOn(noteService, 'createNewItem').mockResolvedValue(undefined);
    renderNote();
    await tick();
    await fireEvent.click(bandBtn('new-note'));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('note', 'p-one'));
    await fireEvent.click(bandBtn('new-sheet'));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('sheet', 'p-one'));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a create that throws is logged and the band keeps working', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(noteService, 'createNewItem').mockRejectedValue(new Error('boom'));
    renderNote();
    await tick();
    await fireEvent.click(bandBtn('new-note'));
    await vi.waitFor(() => expect(err).toHaveBeenCalledWith('[DESK-NOTE] Failed to create a', 'note', ':', expect.any(Error)));
    expect(bandBtn('new-note').disabled).toBe(false);
  });

  it('Project settings from a note opened with no record writes one for All cards, then opens the settings page', async () => {
    renderNote();
    await tick();
    expect(get(boardReturn)).toBeNull();
    await fireEvent.click(bandBtn('settings'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(navSpy).toHaveBeenCalledWith({ view: 'project_config', projectId: 'p-one' });
    expect(get(boardReturn)).toEqual({ projectId: 'p-one', folderId: null });
  });

  it('Project settings from a note opened from a board tab keeps that record, so Board returns to the tab', async () => {
    rememberBoardReturn('p-one', 'f-one', { left: 4, top: 2, columns: { cabinet: 9 } });
    renderNote();
    await tick();
    await fireEvent.click(bandBtn('settings'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(get(boardReturn)).toEqual({ projectId: 'p-one', folderId: 'f-one', scroll: { left: 4, top: 2, columns: { cabinet: 9 } } });
  });

  it('Project settings with a record for another project writes one for this project', async () => {
    rememberBoardReturn('p-two', 'f-two');
    renderNote();
    await tick();
    await fireEvent.click(bandBtn('settings'));
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    expect(get(boardReturn)).toEqual({ projectId: 'p-one', folderId: null });
  });

  it('a failed navigation to the settings leaves no record behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    navSpy.mockRejectedValue(new Error('nav failed'));
    renderNote();
    await tick();
    await fireEvent.click(bandBtn('settings'));
    await vi.waitFor(() => expect(get(boardReturn)).toBeNull());
  });

  it('unmounting the note view clears its registration, so the band\'s buttons are disabled again', async () => {
    const r = renderNote();
    await tick();
    expect(get(deskActions)).not.toBeNull();
    r.unmount();
    expect(get(deskActions)).toBeNull();
  });
});
