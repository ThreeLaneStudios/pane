/**
 * dueTodayGroups.test.ts: #923 (Part of #799), spec `docs/spec/home-views.md` §42.6.
 *
 * The pure helpers behind the Desk's due-today view: grouping, the Done sort across both
 * kinds, counts, the summary line, and the date labels.
 */
import { describe, it, expect } from 'vitest';
import {
  groupDueRows,
  dueCounts,
  summaryLine,
  isDueDate,
  dueDateLabel,
  dueDatePill,
  emptyDayLine,
  dueTitle,
  type DueRow,
} from './dueTodayGroups';

let n = 0;
const row = (over: Partial<DueRow>): DueRow => ({
  id: `id-${++n}`,
  title: 'Item',
  done: false,
  kind: 'task',
  project_name: 'Project',
  parent_note_title: null,
  parent_note_id: null,
  note_id: 'note-x',
  category_color: null,
  ...over,
});

describe('groupDueRows', () => {
  it('splits into Tasks, Task-list items, and Done, in that order (Done is A to Z across both kinds)', () => {
    const rows = [
      row({ id: 'a', title: 'T open', kind: 'task' }),
      row({ id: 'b', title: 'S open', kind: 'subtask', parent_note_title: 'P' }),
      row({ id: 'c', title: 'T done', kind: 'task', done: true }),
      row({ id: 'd', title: 'S done', kind: 'subtask', done: true, parent_note_title: 'P' }),
    ];
    const g = groupDueRows(rows);
    expect(g.map((x) => [x.key, x.heading, x.rows.map((r) => r.id)])).toEqual([
      ['tasks', 'Tasks', ['a']],
      ['items', 'Task-list items', ['b']],
      ['done', 'Done', ['d', 'c']],
    ]);
  });

  it('sorts each group A to Z by lower-case title, with the id as the tiebreak', () => {
    const rows = [
      row({ id: 'z2', title: 'banana' }),
      row({ id: 'z1', title: 'Banana' }),
      row({ id: 'z3', title: 'apple' }),
      row({ id: 'z4', title: 'Cherry' }),
    ];
    expect(groupDueRows(rows)[0].rows.map((r) => r.id)).toEqual(['z3', 'z1', 'z2', 'z4']);
  });

  it('Done merges both kinds A to Z (the query lists done tasks before done task-list items)', () => {
    const rows = [
      row({ id: 't-zed', title: 'Zed', kind: 'task', done: true }),
      row({ id: 's-ant', title: 'ant', kind: 'subtask', done: true }),
      row({ id: 't-bee', title: 'Bee', kind: 'task', done: true }),
      row({ id: 's-yak', title: 'yak', kind: 'subtask', done: true }),
    ];
    const done = groupDueRows(rows).find((g) => g.key === 'done')!;
    expect(done.rows.map((r) => r.id)).toEqual(['s-ant', 't-bee', 's-yak', 't-zed']);
  });

  it('Done uses the id as the tiebreak across kinds', () => {
    const rows = [
      row({ id: 'b', title: 'Same', kind: 'task', done: true }),
      row({ id: 'a', title: 'same', kind: 'subtask', done: true }),
    ];
    expect(groupDueRows(rows)[0].rows.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('a group with no rows is omitted', () => {
    const only = groupDueRows([row({ kind: 'subtask' })]);
    expect(only.map((g) => g.key)).toEqual(['items']);
    expect(groupDueRows([])).toEqual([]);
  });

  it('does not change the list it was given', () => {
    const rows = [row({ title: 'b' }), row({ title: 'a' })];
    const before = rows.map((r) => r.id);
    groupDueRows(rows);
    expect(rows.map((r) => r.id)).toEqual(before);
  });
});

describe('counts and the summary line', () => {
  it('counts open and done from the rows', () => {
    const rows = [row({}), row({}), row({ done: true }), row({ kind: 'subtask' })];
    expect(dueCounts(rows)).toEqual({ open: 3, done: 1 });
  });

  it('reads "5 open, 1 done · every project"', () => {
    const rows = [...Array(5)].map(() => row({})).concat(row({ done: true }));
    expect(summaryLine(rows)).toBe('5 open, 1 done · every project');
  });

  it('an empty day reads "Nothing is due"', () => {
    expect(summaryLine([])).toBe('Nothing is due');
  });

  it('zero open with some done still reads the counts', () => {
    expect(summaryLine([row({ done: true })])).toBe('0 open, 1 done · every project');
  });
});

describe('dates', () => {
  it('accepts a real YYYY-MM-DD and nothing else', () => {
    expect(isDueDate('2026-12-12')).toBe(true);
    expect(isDueDate('2028-02-29')).toBe(true);
    for (const bad of ['', 'today', '2026-13-01', '2026-02-30', '2026-2-3', '2026-12-12T00:00:00', ' 2026-12-12', null, undefined, 20261212]) {
      expect(isDueDate(bad as any), String(bad)).toBe(false);
    }
  });

  it('labels a date in words, in the local day (no drift from the zone)', () => {
    expect(dueDateLabel('2026-12-12')).toBe('Saturday, December 12');
    // First and last days of a month and year sit next to a zone edge.
    expect(dueDateLabel('2026-01-01')).toBe('Thursday, January 1');
    expect(dueDateLabel('2026-12-31')).toBe('Thursday, December 31');
  });

  it('a bad date has no label', () => {
    expect(dueDateLabel('nope')).toBe('');
    expect(dueDateLabel(undefined)).toBe('');
  });

  it('the pill is absolute and short', () => {
    expect(dueDatePill('2026-07-20')).toBe('Jul 20');
    expect(dueDatePill('2026-12-01')).toBe('Dec 1');
  });

  it('the empty day line names the date', () => {
    expect(emptyDayLine('2026-12-12')).toBe('Nothing is due on Saturday, December 12.');
  });
});

describe('dueTitle', () => {
  it('is "Due today" for the local day of `now`', () => {
    expect(dueTitle('2026-12-12', new Date(2026, 11, 12, 12, 0, 0))).toBe('Due today');
  });

  it('is "Due" for any other day', () => {
    expect(dueTitle('2026-12-12', new Date(2026, 11, 20, 12, 0, 0))).toBe('Due');
    expect(dueTitle('2026-12-12', new Date(2025, 11, 12, 12, 0, 0))).toBe('Due');
  });

  it('turns at local midnight, on both sides', () => {
    expect(dueTitle('2026-12-12', new Date(2026, 11, 11, 23, 59, 59, 999))).toBe('Due');
    expect(dueTitle('2026-12-12', new Date(2026, 11, 12, 0, 0, 0, 0))).toBe('Due today');
    expect(dueTitle('2026-12-12', new Date(2026, 11, 12, 23, 59, 59, 999))).toBe('Due today');
    expect(dueTitle('2026-12-12', new Date(2026, 11, 13, 0, 0, 0, 0))).toBe('Due');
  });

  it('pads the month and day', () => {
    expect(dueTitle('2026-01-05', new Date(2026, 0, 5, 9, 0, 0))).toBe('Due today');
  });
});
