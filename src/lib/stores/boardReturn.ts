/**
 * boardReturn.ts: #913 (part of #799), spec `docs/spec/home-views.md` §42.7.
 *
 * STUB: no-ops. The real record lands in the build commit.
 */
import { writable } from 'svelte/store';

export interface BoardReturn {
  projectId: string;
  folderId: string | null;
}

export const boardReturn = writable<BoardReturn | null>(null);

export function rememberBoardReturn(_projectId: string, _folderId: string | null): void {}

export function peekBoardReturn(_projectId: string | undefined): BoardReturn | null {
  return null;
}

export function returnToBoard(_projectId: string): boolean {
  return false;
}

export function clearBoardReturn(): void {}
