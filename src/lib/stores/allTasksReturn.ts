/**
 * allTasksReturn.ts: #1282 (part of #799), spec `docs/spec/home-views.md` §42.3. How All Tasks was left
 * when a card opened its note: the priority filter, the folded columns, and the scroll. The Desk's Back
 * hands it over to the view that mounts next. All Tasks reached any other way starts fresh, as a board does.
 * The pattern is `boardReturn.ts`.
 */
import type { TaskStatus } from '$lib/types';
import { canvasState } from '$lib/stores/canvas';

export interface AllTasksLeft {
  priority: string;
  collapsed: TaskStatus[];
  /** The columns row, sideways. */
  left: number;
  /** Each open column's own scroll, keyed by the column's status. */
  columns: Record<string, number>;
}

let record: AllTasksLeft | null = null;
/** The record once Back has asked for it, until the view takes it. */
let pending: AllTasksLeft | null = null;

export function rememberAllTasksReturn(left: AllTasksLeft): void {
  record = left;
  pending = null;
}

export function clearAllTasksReturn(): void {
  record = null;
  pending = null;
}

/** The Desk's Back is going to All Tasks. */
export function handOverAllTasksReturn(): void {
  pending = record;
}

/** All Tasks calls this once, as it mounts. It gets what Back handed over, and nothing stays behind. */
export function takeAllTasksReturn(): AllTasksLeft | null {
  const taken = pending;
  clearAllTasksReturn();
  return taken;
}

// The trip is between All Tasks, a note, and a project's settings. Any other view on the Desk ends it.
const TRIP_VIEWS: ReadonlySet<string> = new Set(['all_tasks', 'note_editor', 'project_config']);

canvasState.subscribe(({ view }) => {
  if (!TRIP_VIEWS.has(view)) clearAllTasksReturn();
});
