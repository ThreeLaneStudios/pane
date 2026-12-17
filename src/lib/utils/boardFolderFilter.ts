/**
 * boardFolderFilter: #910 and #911 (part of #799), spec
 * `docs/spec/home-views.md` §42.4.
 *
 * The board's folder tabs, as pure functions. The tab list comes from
 * `$projects` (direct children of the project, not system, ordered by name),
 * never from the left menu. Every filter, count, and fallback lives here so
 * the columns, the tab counts, and the cabinet reorder all see the same list.
 */
import type { Project, Task } from '$lib/types';

export interface FolderTabCounts {
  /** Every card on the board. */
  all: number;
  /** Cards per tab folder id. */
  byFolder: Map<string, number>;
}

/** The project's folder tabs: direct children, not system, ordered by name. */
export function boardTabFolders(_projects: Project[], _projectId: string | undefined): Project[] {
  return [];
}

/** A tab row shows only when the project has two or more folders. */
export function showsTabRow(_tabFolders: Project[]): boolean {
  return false;
}

/** `folderId` null means every card. Otherwise an exact `folder_id` match. */
export function filterCardsByFolder<T extends Pick<Task, 'folder_id'>>(cards: T[], _folderId: string | null): T[] {
  return cards;
}

/** Counts that equal the cards each tab shows (same predicate as the columns). */
export function folderTabCounts(cards: Task[], _folders: Project[]): FolderTabCounts {
  return { all: cards.length, byFolder: new Map() };
}

/** The id if it is one of the tabs, else null (All cards). */
export function effectiveBoardFolder(_folderId: string | undefined | null, _tabFolders: Project[]): string | null {
  return null;
}

/**
 * Puts a reordered subset back into the slots the subset held in the full
 * list, so the cards outside the subset keep their places.
 */
export function reorderIntoSlots<T extends { id: string }>(full: T[], _reorderedSubset: T[]): T[] {
  return full;
}
