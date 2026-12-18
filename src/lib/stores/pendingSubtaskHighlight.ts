/**
 * pendingSubtaskHighlight.ts: #919 (part of #799), spec `docs/spec/home-views.md`
 * §42.5 (subtask bullet) and `docs/spec/note-components.md` §31.2.2.
 *
 * The one pending request to highlight a task-list item once the note that
 * holds it shows its list. A notification or a Due Today row sets it just
 * before opening the note; the checklist block (and a Due Today block) read it
 * once their list has loaded and hold the item. That load is the signal: there
 * is no delay and no window event.
 *
 * The request is dropped when the Desk shows another note or another view, when
 * a new request replaces it, and when the open fails. A request for an item
 * that no longer exists simply never flashes and is dropped on leaving.
 */
import { writable, get } from 'svelte/store';
import { canvasState } from '$lib/stores/canvas';

export interface SubtaskHighlightRequest {
  noteId: string;
  subtaskId: string;
}

export const pendingSubtaskHighlight = writable<SubtaskHighlightRequest | null>(null);

/** Replaces any earlier request. A new object each time, so a repeat is a new request. */
export function requestSubtaskHighlight(noteId: string, subtaskId: string): void {
  pendingSubtaskHighlight.set({ noteId, subtaskId });
}

export function clearSubtaskHighlight(): void {
  pendingSubtaskHighlight.set(null);
}

export type SubtaskHighlightBlock = 'checklist' | 'due_today';

// Which kinds of block already handled which request. Held here, not in the
// block, so a block that is destroyed and mounted again for the same note does
// not flash the same request twice. Keyed by the request object, so a new
// request is always new and nothing is kept past its request.
const handled = new WeakMap<SubtaskHighlightRequest, Set<SubtaskHighlightBlock>>();

/** True the first time a kind of block asks about a request, false after. */
export function claimSubtaskHighlight(request: SubtaskHighlightRequest, block: SubtaskHighlightBlock): boolean {
  let kinds = handled.get(request);
  if (!kinds) {
    kinds = new Set();
    handled.set(request, kinds);
  }
  if (kinds.has(block)) return false;
  kinds.add(block);
  return true;
}

// The request outlives nothing but its note: any Desk change away from that
// note (or away from a note) drops it. The subscription fires on a change, so
// a request made while another note is open is kept until the Desk moves, and
// the move to the requested note keeps it.
canvasState.subscribe((state) => {
  const pending = get(pendingSubtaskHighlight);
  if (!pending) return;
  if (state.view !== 'note_editor' || state.context.noteId !== pending.noteId) {
    pendingSubtaskHighlight.set(null);
  }
});
