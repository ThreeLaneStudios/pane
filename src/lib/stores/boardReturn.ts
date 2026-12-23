/**
 * boardReturn.ts: #913 (part of #799), spec `docs/spec/home-views.md` §42.7.
 *
 * The one record of the board a user left. The board's gear writes it on the
 * way out to a project's settings; the settings page reads it to say "Board"
 * and to return to the same folder tab. #916's Board control (a note filling
 * the Desk) reuses it: it writes the record when a card opens and calls
 * `returnToBoard`. There is no second store.
 *
 * The record exists only while the user is away from a board they left:
 * written on leaving, cleared when any board mounts and when it is used.
 *
 * This file is under `stores/`, not `services/` (a core behavioral path).
 * `openBoard`, shared by `returnToBoard` and `goToBoard` (#916), holds the only
 * `navigateTo({ view: 'kanban' ... })` here; `userReachableViews.derived.test.ts`
 * counts it as the third call site.
 */
import { get, writable } from 'svelte/store';
import { navigateTo, type NavigateOptions } from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';

/**
 * #915: where the board was scrolled when the user left it, read from the live
 * DOM at that moment. Pixels, as measured; nothing here is a size of ours.
 */
export interface BoardScroll {
  /** The columns row, sideways. */
  left: number;
  /** The columns row, up and down. */
  top: number;
  /** Each expanded column's own scroll, keyed by the column's status. */
  columns: Record<string, number>;
}

export interface BoardReturn {
  projectId: string;
  /** The folder tab that was selected, or null for All cards. Always an effective tab. */
  folderId: string | null;
  /** #915: absent unless the board that wrote the record was mounted and loaded. */
  scroll?: BoardScroll;
}

/** #915: what a mounting board takes, once, when it was opened by "Board". */
export interface PendingBoardScroll {
  projectId: string;
  folderId: string | null;
  scroll: BoardScroll;
}

export const boardReturn = writable<BoardReturn | null>(null);

/**
 * The scroll is optional and the key is absent when none is given, so a record
 * written with no scroll is exactly `{ projectId, folderId }`.
 */
export function rememberBoardReturn(projectId: string, folderId: string | null, scroll?: BoardScroll): void {
  // A new record starts a new trip: whatever an earlier trip left is dropped.
  pendingBoardScroll = null;
  boardReturn.set(scroll ? { projectId, folderId, scroll } : { projectId, folderId });
}

// #915: the one-trip holder between the record being used and the board
// mounting. It is not a second memory: it lives only from "Board" until the
// board takes it, and is dropped on every other path (see the subscription).
let pendingBoardScroll: PendingBoardScroll | null = null;

/**
 * The board calls this once, in `onMount`, before it clears the record. It
 * returns the scroll only when it was handed over for this project, and always
 * empties the holder.
 */
export function takeBoardScroll(projectId: string | undefined): PendingBoardScroll | null {
  const pending = pendingBoardScroll;
  pendingBoardScroll = null;
  return pending && projectId && pending.projectId === projectId ? pending : null;
}

// #1123: the record is only for a trip between the board, a note, and the
// project settings. Any other view on the Desk ends the trip.
const TRIP_VIEWS: ReadonlySet<string> = new Set(['kanban', 'note_editor', 'project_config']);

// One subscription, one place for both rules.
// - The holder is dropped when the Desk moves to any view but this project's
//   board before the board takes it. It fires on a change, so the move to the
//   board itself keeps it.
// - #1123: the record is dropped as soon as the Desk shows a view that is none
//   of the board, a note, or the project settings, so an open that another
//   navigation overtook before its note view mounted leaves nothing behind. It
//   is written while the view is the board, so a write is never dropped here.
canvasState.subscribe((state) => {
  if (pendingBoardScroll && (state.view !== 'kanban' || state.context.projectId !== pendingBoardScroll.projectId)) {
    pendingBoardScroll = null;
  }
  if (!TRIP_VIEWS.has(state.view) && get(boardReturn) !== null) {
    console.log('[BOARD-RETURN] Dropped: the Desk is on', state.view);
    boardReturn.set(null);
  }
});

/** The record, only if it was written for this project. */
export function peekBoardReturn(projectId: string | undefined): BoardReturn | null {
  const record = get(boardReturn);
  return record && projectId && record.projectId === projectId ? record : null;
}

/**
 * Goes back to the board the record names, on the same folder tab, and clears
 * the record. Returns false, and does nothing, when no record matches. The
 * Desk's Back passes `options`, so the chat is left as it is (#1222).
 */
export function returnToBoard(projectId: string, ...options: [] | [NavigateOptions]): boolean {
  const record = peekBoardReturn(projectId);
  if (!record) return false;
  boardReturn.set(null);
  console.log('[BOARD-RETURN] Back to board:', record.projectId, 'folder:', record.folderId ?? 'all');
  openBoard(record.projectId, record.folderId, record.scroll, ...options);
  return true;
}

/**
 * #916: the note view's Board control. Opens `projectId`'s board on the
 * recorded folder tab when the record is for that project (and clears it),
 * else on All cards. A record for another project is left alone.
 */
export function goToBoard(projectId: string): void {
  if (returnToBoard(projectId)) return;
  console.log('[BOARD-RETURN] To board:', projectId, 'folder: all');
  openBoard(projectId, null);
}

/** The one opener both returns share: the only `kanban` navigation in this file. */
function openBoard(projectId: string, folderId: string | null, scroll?: BoardScroll, ...options: [] | [NavigateOptions]): void {
  // #915: the scroll is handed over here, never through the destination or the
  // canvas context (the context is copied forward on every update).
  pendingBoardScroll = scroll ? { projectId, folderId, scroll } : null;
  navigateTo({ view: 'kanban', projectId, folderId: folderId ?? undefined }, ...options).catch((e) => {
    pendingBoardScroll = null;
    console.error('[BOARD-RETURN] Failed to open the board:', e);
  });
}

export function clearBoardReturn(): void {
  boardReturn.set(null);
}
