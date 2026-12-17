/**
 * moveTargets.ts: #914 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * The pure parts of the board's "Move to...": which folders a card may move to,
 * the in-place patch after the move, and the clamp that keeps a menu inside the
 * window. No Svelte, no store, no `invoke`.
 */
import type { Project, Task } from '$lib/types';
import { HOME_PROJECT_ID } from '$lib/stores/sessionGroups';
import { boardTabFolders } from '$lib/utils/boardFolderFilter';
import { isOfferedProject } from '$lib/utils/sessionGroupOptions';
import { matchesSearchQuery } from '$lib/utils/searchMatch';

/** The gap a menu keeps from every edge of the window. */
export const MENU_VIEWPORT_MARGIN = 8;

export interface MoveTargetOption {
  id: string;
  label: string;
  color: string | null;
  /** The card's current folder: shown, never chosen. */
  disabled?: boolean;
}
export interface MoveTargetGroup {
  name: string;
  color: string | null;
  options: MoveTargetOption[];
}
export interface MoveTargets {
  groups: MoveTargetGroup[];
  /** Folder id to the id of the project it belongs to. */
  projectOfFolder: Map<string, string>;
}

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * The move list: the board's project first, then the other projects by name.
 * Each group is a project and the folders under it (direct children, not
 * system, by name). A folder shows when its own name or its project's name
 * matches `query`; a group with nothing to show is dropped. Home, system
 * projects, "Pane System", and non-root rows are never listed.
 */
export function moveTargetGroups(
  projects: Project[],
  boardProjectId: string | undefined,
  cardFolderId: string | null | undefined,
  query: string,
): MoveTargets {
  const offered = projects.filter((p) => isOfferedProject(p) && p.id !== HOME_PROJECT_ID);
  const ordered = [
    ...offered.filter((p) => p.id === boardProjectId),
    ...offered.filter((p) => p.id !== boardProjectId).sort((a, b) => byName(a.name, b.name)),
  ];

  const groups: MoveTargetGroup[] = [];
  const projectOfFolder = new Map<string, string>();
  for (const project of ordered) {
    const projectMatches = matchesSearchQuery(project.name, query);
    const options: MoveTargetOption[] = boardTabFolders(projects, project.id)
      .filter((folder) => projectMatches || matchesSearchQuery(folder.name, query))
      .map((folder) => {
        projectOfFolder.set(folder.id, project.id);
        return {
          id: folder.id,
          label: folder.name,
          color: project.color ?? null,
          disabled: project.id === boardProjectId && !!cardFolderId && folder.id === cardFolderId ? true : undefined,
        };
      });
    if (options.length > 0) groups.push({ name: project.name, color: project.color ?? null, options });
  }
  return { groups, projectOfFolder };
}

/**
 * The board's cards after a move, built from the command's result. In the
 * board's own project the card keeps its place and only `folder_id` changes
 * (status, priority, and `sort_order` are never touched). In another project it
 * leaves the board. A board with no project shows every project's cards, so
 * there the card stays and takes the new project and folder. An unknown id
 * changes nothing. The input is never mutated.
 */
export function applyMoveToTasks<T extends Pick<Task, 'id' | 'project_id' | 'folder_id'>>(
  tasks: T[],
  id: string,
  targetProjectId: string,
  targetFolderId: string,
  boardProjectId: string | undefined,
): T[] {
  if (!tasks.some((t) => t.id === id)) return tasks;
  if (boardProjectId && targetProjectId !== boardProjectId) return tasks.filter((t) => t.id !== id);
  return tasks.map((t) => (t.id === id ? { ...t, project_id: targetProjectId, folder_id: targetFolderId } : t));
}

export interface MenuClamp {
  x: number;
  y: number;
  /** Set only when the box is taller than the room: the cap to apply, so its list scrolls. */
  maxHeight: number | null;
}

/**
 * Where a menu of `box` size goes so the whole box is inside the window,
 * starting from the click `point`. A box taller than the room is pinned to the
 * top margin and capped. The size comes from measuring the rendered box, never
 * from a guess.
 */
export function clampMenuToViewport(
  box: { width: number; height: number },
  point: { x: number; y: number },
  viewport: { width: number; height: number },
  margin: number,
): MenuClamp {
  const place = (at: number, size: number, room: number) => Math.max(margin, Math.min(at, room - margin - size));
  const roomH = viewport.height - 2 * margin;
  return {
    x: place(point.x, box.width, viewport.width),
    y: place(point.y, box.height, viewport.height),
    maxHeight: box.height > roomH ? roomH : null,
  };
}
