/**
 * noteService.createNewNote.test.ts — #3044 (revisited).
 *
 * Reed's delta1 audit on #3044 (`docs/audits/2026-10-17-pr-3044-delta1.md`,
 * §2 WARN) found the previous fix "relocated, not removed" the Cmd+N race:
 * routing creation through `window.__paneNewNote` meant Cmd+N silently did
 * NOTHING (no note, no error, no UI feedback) from every screen where
 * the old folder view isn't mounted — which is most of the app.
 *
 * Matt's ruling this time: move the New Note button's creation code into
 * ONE shared function that BOTH the button and Cmd+N call directly, with
 * no global in between. That function is `noteService.createNewNote()`.
 * It must not depend on any component being mounted — these tests prove
 * exactly that by calling it directly, with ZERO Svelte components
 * rendered anywhere in this file.
 *
 * Coverage:
 *   1. Inside a project: creates the note via api.createNoteInProject using
 *      the PROJECT'S OWN default_folder_id — never a "first non-system
 *      folder" scan, never a hardcoded 'AI'/'Pane System' name check (the
 *      leftover island #3044 already removed once from the old
 *      the old folder view's own handleNewNote).
 *   2. Inside a project: opens the result — sets $activeNote AND navigates
 *      canvasState to 'note_editor' with the right context — regardless of
 *      which view was active beforehand (proving "whichever screen you're
 *      on").
 *   3. Outside a project ($activeProject is null): creates NOTHING and
 *      dispatches 'pane-new-note-blocked' on window instead — the signal
 *      +page.svelte turns into the "Open a project to make a note."
 *      message. This is the exact scenario Cmd+N from Home/Calendar/All
 *      Tasks/Trash/the project list hits.
 *   4. Works with zero components mounted — the core structural claim.
 *   5. RED-ON-REVERT: source-text guard against the old is_system/'AI'
 *      folder-scan pattern creeping back into this function.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import * as api from '$lib/api';
import * as noteService from './noteService';
import { activeProject, activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { boardReturn, rememberBoardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import type { Project, NoteMeta } from '$lib/types';

// vitest-setup.ts replaces `globalThis.window` with a plain mock object
// lacking addEventListener/removeEventListener/dispatchEvent —
// createNewNote() dispatches a real 'pane-new-note-blocked' CustomEvent on
// `window` when called outside a project, so these need rebinding to the
// real globalThis EventTarget (same shim several other component tests in
// this repo already apply).
const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') {
  win.addEventListener = globalThis.addEventListener.bind(globalThis);
}
if (typeof win.removeEventListener !== 'function') {
  win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
}
// vitest-setup.ts's mock `window` already HAS a `dispatchEvent` — a
// hardcoded no-op that always returns `true` without touching any real
// listener registry (see vitest-setup.ts's own comment on that mock). The
// `typeof ... !== 'function'` guard other test files use for this exact
// shim therefore never fires for `dispatchEvent` specifically — it has to
// be force-replaced, unconditionally, for a real `window.addEventListener`
// listener (bound to real globalThis below) to ever actually receive it.
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const PROJECT: Project = {
  id: 'proj-shared-fn',
  name: 'Symbiotic',
  parent_id: undefined,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  is_system: false,
  default_folder_id: 'folder-default-general',
} as any;

const NEW_NOTE_ID = 'shared-fn-new-note-1';

function makeCreatedMeta(): NoteMeta {
  return {
    id: NEW_NOTE_ID,
    title: 'Untitled',
    slug: NEW_NOTE_ID,
    notebook: 'Symbiotic/General',
    preview: '',
    content_preview: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pinned: false,
    word_count: 0,
    tags: [],
    project_id: PROJECT.id,
    folder_id: PROJECT.default_folder_id!,
    file_path: undefined,
    note_type: undefined,
  } as any;
}

beforeEach(() => {
  activeProject.set(null);
  activeNote.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} });
  vi.spyOn(api, 'createNoteInProject').mockResolvedValue(makeCreatedMeta());
});

afterEach(() => {
  vi.restoreAllMocks();
  activeProject.set(null);
  activeNote.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} });
});

describe('noteService.createNewNote() — #3044 shared function, zero components mounted', () => {
  it('inside a project: calls api.createNoteInProject with the PROJECT\'s default_folder_id', async () => {
    activeProject.set(PROJECT);

    await noteService.createNewNote();

    expect(api.createNoteInProject).toHaveBeenCalledWith(PROJECT.id, PROJECT.default_folder_id);
  });

  it('inside a project: sets $activeNote to the newly created note', async () => {
    activeProject.set(PROJECT);

    await noteService.createNewNote();

    const note = get(activeNote);
    expect(note?.meta?.id).toBe(NEW_NOTE_ID);
  });

  it('inside a project: navigates canvasState to note_editor with projectId/folderId/noteId set — "opens it"', async () => {
    activeProject.set(PROJECT);
    // Start somewhere that does NOT render the old folder view at all — proves
    // "opens it, whichever screen you're on" rather than relying on a
    // component that happened to already be showing.
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT.id } });

    await noteService.createNewNote();

    const state = get(canvasState);
    expect(state.view).toBe('note_editor');
    expect(state.context.projectId).toBe(PROJECT.id);
    expect(state.context.folderId).toBe(PROJECT.default_folder_id);
    expect(state.context.noteId).toBe(NEW_NOTE_ID);
  });

  it('a project with NO default_folder_id creates with folderId=undefined — never falls back to a folder scan', async () => {
    const projectNoDefault = { ...PROJECT, default_folder_id: null };
    activeProject.set(projectNoDefault as any);

    await noteService.createNewNote();

    expect(api.createNoteInProject).toHaveBeenCalledWith(PROJECT.id, undefined);
  });

  it('outside a project ($activeProject is null): creates NOTHING', async () => {
    activeProject.set(null);

    await noteService.createNewNote();

    expect(api.createNoteInProject).not.toHaveBeenCalled();
    expect(get(activeNote)).toBeNull();
  });

  it('outside a project: dispatches pane-new-note-blocked exactly once on window — this is "Cmd+N from Home" end to end', async () => {
    activeProject.set(null);
    const handler = vi.fn();
    window.addEventListener('pane-new-note-blocked', handler);
    try {
      await noteService.createNewNote();
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('pane-new-note-blocked', handler);
    }
  });

  it('outside a project: does NOT touch canvasState at all (no partial navigation)', async () => {
    activeProject.set(null);
    canvasState.set({ view: 'home', data: {}, context: {} });

    await noteService.createNewNote();

    const state = get(canvasState);
    expect(state.view).toBe('home');
  });

  it('works correctly called twice in a row with no project in between — no leaked state from a previous call', async () => {
    activeProject.set(null);
    await noteService.createNewNote();
    expect(api.createNoteInProject).not.toHaveBeenCalled();

    activeProject.set(PROJECT);
    await noteService.createNewNote();
    expect(api.createNoteInProject).toHaveBeenCalledTimes(1);
    expect(get(activeNote)?.meta?.id).toBe(NEW_NOTE_ID);
  });
});

describe('RED-ON-REVERT guard — #3044 ruling: default_folder_id, never a folder scan or hardcoded name check', () => {
  it('createNewItem()\'s source does not filter folders by is_system or check for the literal folder names \'AI\'/\'Pane System\'', async () => {
    const { readFileSync } = await import('fs');
    const { resolve } = await import('path');
    const source = readFileSync(resolve(__dirname, 'noteService.ts'), 'utf-8');
    // #1139: the body moved to createNewItem; createNewNote is its wrapper.
    const fnMatch = source.match(/export async function createNewItem\([\s\S]*?\n\}/);
    expect(fnMatch).toBeTruthy();
    const body = fnMatch![0];
    expect(body).not.toMatch(/is_system/);
    expect(body).not.toMatch(/'AI'/);
    expect(body).not.toMatch(/Pane System/);
    expect(body).not.toMatch(/nonSystemFolders/);
    // The one correct source of the folder id — proves it's actually used,
    // not just absent-by-coincidence.
    expect(body).toMatch(/default_folder_id/);
  });
});

// #1114: Cmd+N on an open note ends the board trip, so "Board" opens on All
// cards, where the new note is. One line in createNewNote's success sequence.
describe('noteService.createNewNote() clears the board record (#1114)', () => {
  beforeEach(() => { clearBoardReturn(); });
  afterEach(() => { clearBoardReturn(); });

  it('22: createNewNote clears the board record', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: PROJECT.id, noteId: 'open-note' } } as any);
    rememberBoardReturn(PROJECT.id, 'folder-alpha');
    expect(get(boardReturn)).not.toBeNull();

    await noteService.createNewNote();

    expect(get(boardReturn)).toBeNull();
    expect(get(canvasState).view, 'the new note is open').toBe('note_editor');
    expect(get(canvasState).context.noteId).toBe(NEW_NOTE_ID);
  });

  it('23: PIN: a failed create leaves the record (the trip is still the user\'s)', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: PROJECT.id, noteId: 'open-note' } } as any);
    vi.spyOn(api, 'createNoteInProject').mockRejectedValue(new Error('disk full'));
    rememberBoardReturn(PROJECT.id, 'folder-alpha');

    await expect(noteService.createNewNote()).rejects.toThrow('disk full');

    expect(get(boardReturn)).toEqual({ projectId: PROJECT.id, folderId: 'folder-alpha' });
  });

  it('24: a record for another project is cleared too', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'other-project', noteId: 'open-note' } } as any);
    rememberBoardReturn('other-project', 'folder-x');

    await noteService.createNewNote();

    expect(get(boardReturn)).toBeNull();
  });

  it('PIN: with no project open nothing is created and the record is left alone', async () => {
    rememberBoardReturn('other-project', 'folder-x');
    await noteService.createNewNote();
    expect(get(boardReturn)).toEqual({ projectId: 'other-project', folderId: 'folder-x' });
  });
});

// ---------------------------------------------------------------------------
// #1139 PR 1: create from a note. `createNewItem(kind, projectId)` is the one
// create path; `createNewNote(projectId?)` is a thin wrapper. The project id
// is passed explicitly, so a note of another project than `$activeProject`
// gets its new item in its own project.
// ---------------------------------------------------------------------------
import * as navigation from '$lib/services/navigation';
import { projects } from '$lib/stores/app';

const PROJECT_B: Project = {
  ...PROJECT,
  id: 'proj-b-other',
  name: 'Other',
  default_folder_id: 'folder-default-b',
} as any;

const NEW_SHEET_ID = 'shared-fn-new-sheet-1';

function makeSheetData(projectId: string, folderId: string | null) {
  return {
    note_meta: { ...makeCreatedMeta(), id: NEW_SHEET_ID, project_id: projectId, folder_id: folderId, note_type: 'sheet' },
  } as any;
}

describe('createNewItem (#1139): explicit project, from a note', () => {
  beforeEach(() => {
    clearBoardReturn();
    projects.set([PROJECT, PROJECT_B]);
    vi.spyOn(api, 'createSheet').mockImplementation(async (req: any) => makeSheetData(req.project_id, req.folder_id ?? null));
    vi.spyOn(navigation, 'navigateTo').mockResolvedValue(undefined as any);
  });
  afterEach(() => {
    clearBoardReturn();
    projects.set([]);
  });

  it('WRONG PROJECT: a note of project B open while activeProject is A, New Note creates in B', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: PROJECT_B.id, noteId: 'open-b' } } as any);

    await noteService.createNewNote(PROJECT_B.id);

    expect(api.createNoteInProject).toHaveBeenCalledWith(PROJECT_B.id, PROJECT_B.default_folder_id);
    const state = get(canvasState);
    expect(state.context.projectId).toBe(PROJECT_B.id);
    expect(state.context.projectName).toBe(PROJECT_B.name);
    expect(state.context.folderId).toBe(PROJECT_B.default_folder_id);
  });

  it('createNewNote() with no argument falls back to $activeProject', async () => {
    activeProject.set(PROJECT);
    await noteService.createNewNote();
    expect(api.createNoteInProject).toHaveBeenCalledWith(PROJECT.id, PROJECT.default_folder_id);
  });

  it('an unknown project id creates nothing and dispatches the blocked event', async () => {
    activeProject.set(PROJECT);
    const handler = vi.fn();
    window.addEventListener('pane-new-note-blocked', handler);
    try {
      await noteService.createNewItem('note', 'no-such-project');
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('pane-new-note-blocked', handler);
    }
    expect(api.createNoteInProject).not.toHaveBeenCalled();
    expect(api.createSheet).not.toHaveBeenCalled();
  });

  it('New Sheet from a note of project B creates a sheet in B\'s default folder and opens it by navigation', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: PROJECT_B.id, noteId: 'open-b' } } as any);

    await noteService.createNewItem('sheet', PROJECT_B.id);

    expect(api.createSheet).toHaveBeenCalledTimes(1);
    expect((api.createSheet as any).mock.calls[0][0]).toMatchObject({
      project_id: PROJECT_B.id,
      folder_id: PROJECT_B.default_folder_id,
    });
    expect(api.createNoteInProject).not.toHaveBeenCalled();
    expect(navigation.navigateTo).toHaveBeenCalledWith({
      view: 'note_editor',
      projectId: PROJECT_B.id,
      noteId: NEW_SHEET_ID,
    });
  });

  it('New Sheet in a project with no default folder sends no folder_id', async () => {
    projects.set([{ ...PROJECT, default_folder_id: null } as any]);
    await noteService.createNewItem('sheet', PROJECT.id);
    expect((api.createSheet as any).mock.calls[0][0]).not.toHaveProperty('folder_id');
  });

  it('after New Note or New Sheet the board record is null, so Board opens All cards (#1114)', async () => {
    activeProject.set(PROJECT);
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: PROJECT.id, noteId: 'open' } } as any);
    rememberBoardReturn(PROJECT.id, 'folder-alpha');
    await noteService.createNewItem('note', PROJECT.id);
    expect(get(boardReturn)).toBeNull();

    rememberBoardReturn(PROJECT.id, 'folder-alpha');
    await noteService.createNewItem('sheet', PROJECT.id);
    expect(get(boardReturn)).toBeNull();
  });

  it('a failed sheet create leaves the record and does not navigate', async () => {
    vi.spyOn(api, 'createSheet').mockRejectedValue(new Error('disk full'));
    rememberBoardReturn(PROJECT.id, 'folder-alpha');

    await expect(noteService.createNewItem('sheet', PROJECT.id)).rejects.toThrow('disk full');

    expect(get(boardReturn)).toEqual({ projectId: PROJECT.id, folderId: 'folder-alpha' });
    expect(navigation.navigateTo).not.toHaveBeenCalled();
  });

  it('the open note is closed and its save awaited before either kind is created', async () => {
    activeProject.set(PROJECT);
    activeNote.set({ meta: makeCreatedMeta(), content: 'open' } as any);
    let seenActiveNote: unknown = 'unset';
    vi.spyOn(api, 'createSheet').mockImplementation(async (req: any) => {
      seenActiveNote = get(activeNote);
      return makeSheetData(req.project_id, req.folder_id ?? null);
    });
    await noteService.createNewItem('sheet', PROJECT.id);
    expect(seenActiveNote).toBeNull();
  });

  it('source: createNewItem has one wait on the editor save and no new timer', async () => {
    const { readFileSync } = await import('fs');
    const { resolve } = await import('path');
    const source = readFileSync(resolve(__dirname, 'noteService.ts'), 'utf-8');
    const m = source.match(/export async function createNewItem\([\s\S]*?\n\}/);
    expect(m).toBeTruthy();
    const body = m![0];
    expect(body.match(/await editorSavePromise/g)?.length).toBe(1);
    // The one existing 20 ms flush line, counted once. No other timer.
    expect(body.match(/setTimeout/g)?.length).toBe(1);
    expect(body).not.toMatch(/setInterval|requestAnimationFrame/);
    expect(body).not.toMatch(/is_system|'AI'|Pane System/);
    expect(body).toMatch(/default_folder_id/);
  });

  it('source: createNewNote is a one-line wrapper over createNewItem', async () => {
    const { readFileSync } = await import('fs');
    const { resolve } = await import('path');
    const source = readFileSync(resolve(__dirname, 'noteService.ts'), 'utf-8');
    const m = source.match(/export async function createNewNote\([^)]*\)[^{]*\{([\s\S]*?)\n\}/);
    expect(m).toBeTruthy();
    expect(m![1]).toMatch(/createNewItem\('note'/);
    expect(m![1].trim().split('\n').length).toBeLessThanOrEqual(3);
  });
});
