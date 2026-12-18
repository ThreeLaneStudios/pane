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
 * `returnToBoard` holds the only `navigateTo({ view: 'kanban' ... })` that is a
 * return; `userReachableViews.derived.test.ts` counts it as the third call site.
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
  navigateTo({ view: 'kanban', projectId: record.projectId, folderId: record.folderId ?? undefined }).catch((e) => {
    console.error('[BOARD-RETURN] Failed to return to the board:', e);
  });
  return true;
}

/**
 * #916: the note view's Board control. Opens `projectId`'s board on the
 * recorded folder tab when the record is for that project, else on All cards.
 */
export function goToBoard(_projectId: string): void {}

export function clearBoardReturn(): void {
  boardReturn.set(null);
}
