/**
 * deskActions.test.ts: #1139 PR 2. The page on the Desk registers the handlers
 * the band's buttons call, and an old page's destroy cannot clear a newer page's
 * registration.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { deskActions, registerDeskActions, unregisterDeskActions } from './deskActions';

beforeEach(() => deskActions.set(null));

describe('deskActions registry', () => {
  it('starts with nothing registered', () => {
    expect(get(deskActions)).toBeNull();
  });

  it('a registered page\'s handlers are what the band reads', () => {
    const owner = {};
    const newNote = () => {};
    registerDeskActions(owner, { newNote });
    expect(get(deskActions)?.handlers.newNote).toBe(newNote);
    expect(get(deskActions)?.handlers.newSheet).toBeUndefined();
  });

  it('unregistering as the owner clears it', () => {
    const owner = {};
    registerDeskActions(owner, { newNote: () => {} });
    unregisterDeskActions(owner);
    expect(get(deskActions)).toBeNull();
  });

  it('board to note in one tick: the old page\'s destroy cannot clear the new page\'s handlers', () => {
    const board = {};
    const note = {};
    const boardNewNote = () => {};
    const noteNewNote = () => {};
    registerDeskActions(board, { newNote: boardNewNote });
    // The note view registers first, then the board's destroy runs.
    registerDeskActions(note, { newNote: noteNewNote, board: () => {} });
    unregisterDeskActions(board);
    expect(get(deskActions)?.owner).toBe(note);
    expect(get(deskActions)?.handlers.newNote).toBe(noteNewNote);
    expect(get(deskActions)?.handlers.board).toBeTypeOf('function');
  });

  it('the other order (destroy first, then register) also ends with the new page registered', () => {
    const board = {};
    const note = {};
    registerDeskActions(board, { newNote: () => {} });
    unregisterDeskActions(board);
    registerDeskActions(note, { newNote: () => {} });
    expect(get(deskActions)?.owner).toBe(note);
  });

  it('unregistering an owner that never registered changes nothing', () => {
    const owner = {};
    registerDeskActions(owner, { newNote: () => {} });
    unregisterDeskActions({});
    expect(get(deskActions)?.owner).toBe(owner);
  });
});
