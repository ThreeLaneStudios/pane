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
import { navigateTo } from '$lib/services/navigation';

export interface BoardReturn {
  projectId: string;
  /** The folder tab that was selected, or null for All cards. Always an effective tab. */
  folderId: string | null;
}

export const boardReturn = writable<BoardReturn | null>(null);

export function rememberBoardReturn(projectId: string, folderId: string | null): void {
  boardReturn.set({ projectId, folderId });
}

/** The record, only if it was written for this project. */
export function peekBoardReturn(projectId: string | undefined): BoardReturn | null {
  const record = get(boardReturn);
  return record && projectId && record.projectId === projectId ? record : null;
}

/**
 * Goes back to the board the record names, on the same folder tab, and clears
 * the record. Returns false, and does nothing, when no record matches.
 */
export function returnToBoard(projectId: string): boolean {
  const record = peekBoardReturn(projectId);
  if (!record) return false;
  boardReturn.set(null);
  console.log('[BOARD-RETURN] Back to board:', record.projectId, 'folder:', record.folderId ?? 'all');
  openBoard(record.projectId, record.folderId);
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
function openBoard(projectId: string, folderId: string | null): void {
  navigateTo({ view: 'kanban', projectId, folderId: folderId ?? undefined }).catch((e) => {
    console.error('[BOARD-RETURN] Failed to open the board:', e);
  });
}

export function clearBoardReturn(): void {
  boardReturn.set(null);
}
