/**
 * moveTargets.ts: #914 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * STUB: neutral bodies. The real functions land in the build commit.
 */
import type { Project, Task } from '$lib/types';

export const MENU_VIEWPORT_MARGIN = 8;

export interface MoveTargetOption {
  id: string;
  label: string;
  color: string | null;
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

export function moveTargetGroups(
  _projects: Project[],
  _boardProjectId: string | undefined,
  _cardFolderId: string | null | undefined,
  _query: string,
): MoveTargets {
  return { groups: [], projectOfFolder: new Map() };
}

export function applyMoveToTasks<T extends Pick<Task, 'id'>>(
  tasks: T[],
  _id: string,
  _targetProjectId: string,
  _targetFolderId: string,
  _boardProjectId: string | undefined,
): T[] {
  return tasks;
}

export interface MenuClamp {
  x: number;
  y: number;
  /** Set only when the box is taller than the room: the cap to apply. */
  maxHeight: number | null;
}

export function clampMenuToViewport(
  _box: { width: number; height: number },
  point: { x: number; y: number },
  _viewport: { width: number; height: number },
  _margin: number,
): MenuClamp {
  return { x: point.x, y: point.y, maxHeight: null };
}
