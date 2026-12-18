/**
 * boardReturn.test.ts: #913 (part of #799), spec `docs/spec/home-views.md` §42.7.
 * The one record of the board a user left for a project's settings.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { boardReturn, rememberBoardReturn, peekBoardReturn, returnToBoard, clearBoardReturn, goToBoard, takeBoardScroll } from './boardReturn';

beforeEach(() => {
  clearBoardReturn();
  takeBoardScroll('p1');
  takeBoardScroll('p2');
  canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p1', noteId: 'n1' } } as any);
  vi.restoreAllMocks();
  vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
});

describe('boardReturn (#913)', () => {
  it('a record is returned only for the project it was written for', () => {
    rememberBoardReturn('p1', 'f1');
    expect(peekBoardReturn('p1')).toEqual({ projectId: 'p1', folderId: 'f1' });
    expect(peekBoardReturn('p2')).toBeNull();
    expect(peekBoardReturn(undefined)).toBeNull();
    // A later record replaces the earlier one: there is only ever one.
    rememberBoardReturn('p2', null);
    expect(peekBoardReturn('p1')).toBeNull();
    expect(peekBoardReturn('p2')).toEqual({ projectId: 'p2', folderId: null });
  });

  it('returnToBoard navigates to kanban with the stored project and folder, clears the record, and returns true', () => {
    rememberBoardReturn('p1', 'f1');
    expect(returnToBoard('p1')).toBe(true);
    expect(navigation.navigateTo).toHaveBeenCalledTimes(1);
    expect(navigation.navigateTo).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p1', folderId: 'f1' });
    expect(get(boardReturn)).toBeNull();
    expect(peekBoardReturn('p1')).toBeNull();
  });

  it('a record with no folder returns to the board with no folder', () => {
    rememberBoardReturn('p1', null);
    expect(returnToBoard('p1')).toBe(true);
    expect(navigation.navigateTo).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p1', folderId: undefined });
  });

  it('returnToBoard with no matching record does nothing and returns false', () => {
    expect(returnToBoard('p1')).toBe(false);
    rememberBoardReturn('p2', 'f2');
    expect(returnToBoard('p1')).toBe(false);
    expect(navigation.navigateTo).not.toHaveBeenCalled();
    // The other project's record is untouched.
    expect(peekBoardReturn('p2')).toEqual({ projectId: 'p2', folderId: 'f2' });
  });

  it('clearBoardReturn empties the record', () => {
    rememberBoardReturn('p1', 'f1');
    expect(get(boardReturn)).toEqual({ projectId: 'p1', folderId: 'f1' });
    clearBoardReturn();
    expect(get(boardReturn)).toBeNull();
    expect(peekBoardReturn('p1')).toBeNull();
  });

  it('returnToBoard still returns false with no record (#916 shares its opener)', () => {
    expect(returnToBoard('p1')).toBe(false);
    expect(navigation.navigateTo).not.toHaveBeenCalled();
    expect(get(boardReturn)).toBeNull();
  });
});

describe('goToBoard (#916)', () => {
  it('goToBoard with and without a record', () => {
    // Without a record: the project's board on All cards.
    goToBoard('p1');
    expect(navigation.navigateTo).toHaveBeenCalledTimes(1);
    expect(navigation.navigateTo).toHaveBeenLastCalledWith({ view: 'kanban', projectId: 'p1', folderId: undefined });

    // With a record for this project: its tab, and the record is cleared.
    rememberBoardReturn('p1', 'f1');
    goToBoard('p1');
    expect(navigation.navigateTo).toHaveBeenCalledTimes(2);
    expect(navigation.navigateTo).toHaveBeenLastCalledWith({ view: 'kanban', projectId: 'p1', folderId: 'f1' });
    expect(get(boardReturn)).toBeNull();

    // With a record for another project: ignored, All cards.
    rememberBoardReturn('p2', 'f2');
    goToBoard('p1');
    expect(navigation.navigateTo).toHaveBeenCalledTimes(3);
    expect(navigation.navigateTo).toHaveBeenLastCalledWith({ view: 'kanban', projectId: 'p1', folderId: undefined });
  });
});

// #915: the scroll rides in the same record and one more one-shot holder.
const SCROLL = { left: 120, top: 4, columns: { cabinet: 300, todo: 90 } };
const flushPromises = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('the board scroll (#915)', () => {
  it('1: a record with a scroll stores it', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    expect(get(boardReturn)).toEqual({ projectId: 'p1', folderId: 'f1', scroll: SCROLL });
    expect(peekBoardReturn('p1')?.scroll).toEqual(SCROLL);
  });

  it('1b: PIN: a record without a scroll has no scroll key, so toEqual still holds', () => {
    rememberBoardReturn('p1', 'f1');
    expect(Object.keys(get(boardReturn)!).sort()).toEqual(['folderId', 'projectId']);
    expect(get(boardReturn)).toEqual({ projectId: 'p1', folderId: 'f1' });
  });

  it('2: returnToBoard hands the scroll to the board once: takeBoardScroll returns it for the same project, then null', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    expect(returnToBoard('p1')).toBe(true);
    expect(get(boardReturn)).toBeNull();
    expect(takeBoardScroll('p1')).toEqual({ projectId: 'p1', folderId: 'f1', scroll: SCROLL });
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('2b: goToBoard with a record carrying a scroll hands it over the same way', () => {
    rememberBoardReturn('p1', null, SCROLL);
    goToBoard('p1');
    expect(takeBoardScroll('p1')).toEqual({ projectId: 'p1', folderId: null, scroll: SCROLL });
  });

  it('3: takeBoardScroll for another project, or for none, returns null and empties the holder', () => {
    // Positive control: the same hand-over is there for its own project.
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    expect(takeBoardScroll('p1')).not.toBeNull();

    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    expect(takeBoardScroll('p2')).toBeNull();
    expect(takeBoardScroll('p1')).toBeNull();

    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    expect(takeBoardScroll(undefined)).toBeNull();
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('4a: the holder is dropped when navigateTo rejects, and kept when it resolves', async () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    await flushPromises();
    expect(takeBoardScroll('p1')).not.toBeNull();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    (navigation.navigateTo as any).mockRejectedValue(new Error('no'));
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    await flushPromises();
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('4b: the holder is dropped when the Desk moves to another view before the board takes it, and kept for the board itself', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p1', folderId: 'f1' } } as any);
    expect(takeBoardScroll('p1')).not.toBeNull();

    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    expect(takeBoardScroll('p1')).toBeNull();

    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p2' } } as any);
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('4c: the holder is dropped when a new record is written', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    expect(takeBoardScroll('p1')).not.toBeNull();

    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    rememberBoardReturn('p1', 'f2');
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('5: goToBoard with no record, or with a record that has no scroll, sets no holder', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    goToBoard('p1');
    expect(takeBoardScroll('p1')).not.toBeNull();

    goToBoard('p1');
    expect(takeBoardScroll('p1')).toBeNull();
    rememberBoardReturn('p1', 'f1');
    goToBoard('p1');
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('6: PIN: the navigateTo destination carries no scroll', () => {
    rememberBoardReturn('p1', 'f1', SCROLL);
    returnToBoard('p1');
    expect(navigation.navigateTo).toHaveBeenCalledWith({ view: 'kanban', projectId: 'p1', folderId: 'f1' });
    expect(Object.keys((navigation.navigateTo as any).mock.calls[0][0]).sort()).toEqual(['folderId', 'projectId', 'view']);
  });
});

// #1123: the record never outlives its trip. One rule in the one canvasState
// subscription (the holder's): the record is dropped as soon as the Desk shows
// any view but the board, a note, or the project settings.
describe('the record never outlives its trip (#1123)', () => {
  const view = (v: string, context: Record<string, unknown> = { projectId: 'p1' }) =>
    canvasState.set({ view: v, data: {}, context } as any);

  it('17: the record is dropped when the view becomes home, all_tasks, search_results, trash, settings, or project_list, with no note view ever mounted', () => {
    for (const away of ['home', 'all_tasks', 'search_results', 'trash', 'settings', 'project_list']) {
      view('kanban');
      rememberBoardReturn('p1', 'f1', SCROLL);
      expect(get(boardReturn), `${away}: written`).not.toBeNull();
      view(away);
      expect(get(boardReturn), `${away}: dropped`).toBeNull();
    }
  });

  it('18: the record is kept while the view is kanban, note_editor, or project_config', () => {
    view('kanban');
    rememberBoardReturn('p1', 'f1', SCROLL);
    for (const stay of ['kanban', 'note_editor', 'project_config']) {
      view(stay);
      expect(get(boardReturn), `${stay}: kept`).toEqual({ projectId: 'p1', folderId: 'f1', scroll: SCROLL });
    }
    // A context-only change on a kept view keeps it too, and a move from one kept view to another.
    canvasState.update((s) => ({ ...s, context: { ...s.context, noteId: 'n2' } }));
    expect(get(boardReturn)).not.toBeNull();
    view('note_editor', { projectId: 'p1', noteId: 'n3' });
    view('project_config');
    expect(get(boardReturn)).not.toBeNull();
    // Paired positive: the same record goes the moment a view outside the three is shown.
    view('home', {});
    expect(get(boardReturn)).toBeNull();
  });

  it('19: a record written for an open that Home overtook leaves no record, and goToBoard then opens All cards', () => {
    view('kanban');
    rememberBoardReturn('p1', 'f1', SCROLL);
    // The open's navigation was overtaken before any note view mounted.
    view('home', {});
    expect(get(boardReturn)).toBeNull();
    view('note_editor', { projectId: 'p1', noteId: 'n9' });
    goToBoard('p1');
    expect(navigation.navigateTo).toHaveBeenLastCalledWith({ view: 'kanban', projectId: 'p1', folderId: undefined });
    expect(takeBoardScroll('p1')).toBeNull();
  });

  it('PIN: a record written and used on the board itself is not dropped by the rule (the write happens on kanban)', () => {
    view('kanban');
    rememberBoardReturn('p1', 'f1');
    expect(peekBoardReturn('p1')).toEqual({ projectId: 'p1', folderId: 'f1' });
  });
});
