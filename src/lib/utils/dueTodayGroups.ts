/**
 * dueTodayGroups.ts: #923 (Part of #799), spec `docs/spec/home-views.md` §42.6.
 *
 * The pure helpers behind the Desk's due-today view: grouping, the Done sort across both
 * kinds, counts, the summary line, and the date labels. No state, no I/O.
 *
 * The query (`get_due_today_items_query`) orders done tasks before done task-list items and
 * the Due Today block keeps that order (§31.2.6). The Desk view sorts Done A to Z across both
 * kinds here instead, so a done task-list item can sit between two done tasks.
 */

/** One row from `get_due_today_items` (`DueTodayItem` in `subtasks.rs`). */
export interface DueRow {
  id: string;
  title: string;
  done: boolean;
  kind: 'task' | 'subtask';
  project_name: string | null;
  parent_note_title: string | null;
  parent_note_id: string | null;
  note_id: string;
  /** The color of the project's category, or null when there is none to show. */
  category_color: string | null;
}

export type DueGroupKey = 'tasks' | 'items' | 'done';

export interface DueGroup {
  key: DueGroupKey;
  heading: string;
  rows: DueRow[];
}

const HEADINGS: Record<DueGroupKey, string> = {
  tasks: 'Tasks',
  items: 'Task-list items',
  done: 'Done',
};

const GROUP_ORDER: readonly DueGroupKey[] = ['tasks', 'items', 'done'];

/** A to Z by lower-case title, then by id (the query's own tiebreak). */
function byTitleThenId(a: DueRow, b: DueRow): number {
  const x = a.title.toLowerCase();
  const y = b.title.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function groupOf(r: DueRow): DueGroupKey {
  if (r.done) return 'done';
  return r.kind === 'task' ? 'tasks' : 'items';
}

/** Tasks, Task-list items, Done, in that order. A group with no rows is not returned. */
export function groupDueRows(rows: readonly DueRow[]): DueGroup[] {
  const by: Record<DueGroupKey, DueRow[]> = { tasks: [], items: [], done: [] };
  for (const r of rows) by[groupOf(r)].push(r);
  return GROUP_ORDER.filter((k) => by[k].length > 0).map((k) => ({
    key: k,
    heading: HEADINGS[k],
    rows: [...by[k]].sort(byTitleThenId),
  }));
}

export function dueCounts(rows: readonly DueRow[]): { open: number; done: number } {
  const done = rows.filter((r) => r.done).length;
  return { open: rows.length - done, done };
}

/** "5 open, 1 done · every project", or "Nothing is due" on an empty day. */
export function summaryLine(rows: readonly DueRow[]): string {
  if (rows.length === 0) return 'Nothing is due';
  const { open, done } = dueCounts(rows);
  return `${open} open, ${done} done · every project`;
}

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written YYYY-MM-DD. Anything else, including today's date by default, is not one. */
export function isDueDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_SHAPE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

/** The local day for a YYYY-MM-DD, built from `T00:00:00` (no UTC drift), as the block does. */
function localDay(date: string): Date {
  return new Date(date + 'T00:00:00');
}

/** "Saturday, December 12". Empty for a date that is not a real YYYY-MM-DD. */
export function dueDateLabel(date: unknown): string {
  if (!isDueDate(date)) return '';
  return localDay(date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** The page's heading: "Due today" only when `date` (YYYY-MM-DD) is the local day of `now`, otherwise "Due". */
export function dueTitle(date: string, now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return date === today ? 'Due today' : 'Due';
}

/** "Jul 20": absolute, never relative. */
export function dueDatePill(date: string): string {
  return localDay(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** The one line an empty day shows. */
export function emptyDayLine(date: string): string {
  return `Nothing is due on ${dueDateLabel(date)}.`;
}
