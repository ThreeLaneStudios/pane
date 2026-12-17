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
export function boardTabFolders(projects: Project[], projectId: string | undefined): Project[] {
  if (!projectId) return [];
  return projects
    .filter(p => p.parent_id === projectId && !p.is_system)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A tab row shows only when the project has two or more folders. */
export function showsTabRow(tabFolders: Project[]): boolean {
  return tabFolders.length >= 2;
}

/** `folderId` null means every card. Otherwise an exact `folder_id` match. */
export function filterCardsByFolder<T extends Pick<Task, 'folder_id'>>(cards: T[], folderId: string | null): T[] {
  if (folderId === null) return cards;
  return cards.filter(card => card.folder_id === folderId);
}

/** Counts that equal the cards each tab shows (same predicate as the columns). */
export function folderTabCounts(cards: Task[], folders: Project[]): FolderTabCounts {
  const byFolder = new Map<string, number>();
  for (const folder of folders) {
    byFolder.set(folder.id, filterCardsByFolder(cards, folder.id).length);
  }
  return { all: cards.length, byFolder };
}

/** The id if it is one of the tabs, else null (All cards). */
export function effectiveBoardFolder(folderId: string | undefined | null, tabFolders: Project[]): string | null {
  if (!folderId) return null;
  return tabFolders.some(f => f.id === folderId) ? folderId : null;
}

/**
 * Puts a reordered subset back into the slots the subset held in the full
 * list, so the cards outside the subset keep their places. A subset card
 * that is not in the full list is ignored, never added.
 */
export function reorderIntoSlots<T extends { id: string }>(full: T[], reorderedSubset: T[]): T[] {
  const inFull = new Set(full.map(c => c.id));
  const queue = reorderedSubset.filter(c => inFull.has(c.id));
  const subsetIds = new Set(queue.map(c => c.id));
  let next = 0;
  return full.map(c => (subsetIds.has(c.id) ? queue[next++] : c));
}

/** The DOM id of a tab button, shared by the row and the tabpanel's `aria-labelledby`. */
export function folderTabDomId(folderId: string | null): string {
  return folderId ? `folder-tab-${folderId}` : 'folder-tab-all';
}
