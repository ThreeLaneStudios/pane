/**
 * pendingSubtaskHighlight.test.ts: #919 (part of #799), spec home-views.md §42.5.
 * The one pending request to highlight a task-list item once its note shows it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { canvasState } from '$lib/stores/canvas';
import {
  pendingSubtaskHighlight,
  requestSubtaskHighlight,
  clearSubtaskHighlight,
} from './pendingSubtaskHighlight';

function showNote(noteId: string) {
  canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p1', noteId } } as any);
}

beforeEach(() => {
  clearSubtaskHighlight();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

describe('pendingSubtaskHighlight (#919)', () => {
  it('a request holds the note and the item, and clear empties it', () => {
    requestSubtaskHighlight('n1', 's1');
    expect(get(pendingSubtaskHighlight)).toEqual({ noteId: 'n1', subtaskId: 's1' });
    clearSubtaskHighlight();
    expect(get(pendingSubtaskHighlight)).toBeNull();
  });

  it('a new request replaces the old one, and is a new object even for the same ids', () => {
    requestSubtaskHighlight('n1', 's1');
    const first = get(pendingSubtaskHighlight);
    requestSubtaskHighlight('n1', 's1');
    const again = get(pendingSubtaskHighlight);
    expect(again).toEqual(first);
    expect(again).not.toBe(first);
    requestSubtaskHighlight('n2', 's2');
    expect(get(pendingSubtaskHighlight)).toEqual({ noteId: 'n2', subtaskId: 's2' });
  });

  it('the request is kept while the Desk shows its note, and dropped when it shows another note or another view', () => {
    requestSubtaskHighlight('n1', 's1');
    showNote('n1');
    expect(get(pendingSubtaskHighlight)).toEqual({ noteId: 'n1', subtaskId: 's1' });

    showNote('n2');
    expect(get(pendingSubtaskHighlight)).toBeNull();

    requestSubtaskHighlight('n2', 's2');
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p1' } } as any);
    expect(get(pendingSubtaskHighlight)).toBeNull();
  });

  it('a request made while another note is open survives until the Desk moves, then follows the note', () => {
    showNote('n0');
    requestSubtaskHighlight('n1', 's1');
    // No view change has happened yet: nothing to drop on.
    expect(get(pendingSubtaskHighlight)).not.toBeNull();
    showNote('n1');
    expect(get(pendingSubtaskHighlight)).not.toBeNull();
  });
});
