// #1262 (spec ui-layout.md, "Chosen columns"): which of a project's board
// columns show. One kept value per project in `ai_settings`, never synced. The
// column list itself is the board's own and is passed in.

export function shownColumnsKey(projectId: string): string {
  return `kanban:${projectId}:shown`;
}

/**
 * The shown columns in board order. A missing or unreadable value, or one with
 * no column name Pane knows, means all of them.
 */
export function parseShownColumns<T extends string>(value: string | null | undefined, all: readonly T[]): T[] {
  const names = new Set((value ?? '').split(',').map(name => name.trim()));
  const shown = all.filter(status => names.has(status));
  return shown.length > 0 ? shown : [...all];
}

/** `shown` with one column checked or unchecked. The last one stays checked. */
export function toggleShownColumn<T extends string>(shown: readonly T[], status: T, all: readonly T[]): T[] {
  const next = all.filter(s => (s === status ? !shown.includes(s) : shown.includes(s)));
  return next.length > 0 ? next : [...shown];
}
