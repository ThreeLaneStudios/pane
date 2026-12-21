// Stub (red step): signatures only, no behavior. Replaced in the next commit.
export interface DueRow {
  id: string; title: string; done: boolean; kind: 'task' | 'subtask';
  project_name: string | null; parent_note_title: string | null; parent_note_id: string | null;
  note_id: string; category_color: string | null;
}
export interface DueGroup { key: 'tasks' | 'items' | 'done'; heading: string; rows: DueRow[] }
export const groupDueRows = (_rows: DueRow[]): DueGroup[] => [];
export const dueCounts = (_rows: DueRow[]) => ({ open: 0, done: 0 });
export const summaryLine = (_rows: DueRow[]) => '';
export const isDueDate = (_d: unknown): _d is string => false;
export const dueDateLabel = (_d: unknown) => '';
export const dueDatePill = (_d: string) => '';
export const emptyDayLine = (_d: string) => '';
