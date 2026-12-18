/**
 * boardReturn.test.ts: #913 (part of #799), spec `docs/spec/home-views.md` §42.7.
 * The one record of the board a user left for a project's settings.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import * as navigation from '$lib/services/navigation';
import { boardReturn, rememberBoardReturn, peekBoardReturn, returnToBoard, clearBoardReturn, goToBoard } from './boardReturn';

beforeEach(() => {
  clearBoardReturn();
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
