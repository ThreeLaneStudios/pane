/**
 * scheduledPanel.needsOk.test.ts: #553 build PR 4d, the Jobs panel's
 * "Needs your OK" state (spec 41.9, Matt's ruling 9).
 *
 * `needs_ok` comes from `list_scheduled_jobs` (a request for the job is
 * pending). It shows in place of "Active" only: it never replaces
 * Running, Missed, Failed, or Paused, and a Done row stays Done.
 */
import { describe, it, expect } from 'vitest';
import { rowVisualState, sortActiveRows, type ScheduledJobRow } from './scheduledPanel';

function row(overrides: Partial<ScheduledJobRow> = {}): ScheduledJobRow {
  return {
    id: 'job-1',
    title: 'Morning brief',
    kind: 'recurring',
    agent: 'Agent',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: '2026-12-11 07:00:00',
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'sess-1',
    brief: 'brief',
    cron: null,
    run_at: null,
    agent_id: 'agent-1',
    needs_ok: true,
    ...overrides,
  };
}

describe('rowVisualState: needs_ok (#553 4d)', () => {
  /// Mutation: ignore `needs_ok` in `rowVisualState`, and this reddens.
  it('a pending request turns an otherwise Active row into needs_ok', () => {
    expect(rowVisualState(row())).toBe('needs_ok');
    expect(rowVisualState(row({ needs_ok: false }))).toBe('active');
    expect(rowVisualState(row({ needs_ok: undefined }))).toBe('active');
  });

  /// Mutation: test `needs_ok` before the other states, and the Running,
  /// Failed, Missed, Paused, and Done cases redden.
  it('does not replace Running, Missed, Failed, Paused, or Done', () => {
    expect(rowVisualState(row({ status: 'running' }))).toBe('running');
    expect(rowVisualState(row({ last_error: 'boom' }))).toBe('failed');
    expect(rowVisualState(row({ missed_count: 2 }))).toBe('missed');
    expect(rowVisualState(row({ status: 'paused' }))).toBe('paused');
    expect(rowVisualState(row({ status: 'done' }))).toBe('done');
  });

  /// A needs_ok row sorts like an Active row (next run order), not first.
  it('sorts with the Active rows', () => {
    const later = row({ id: 'later', next_run_at: '2026-12-12 07:00:00', needs_ok: true });
    const sooner = row({ id: 'sooner', next_run_at: '2026-12-11 07:00:00', needs_ok: false });
    expect(sortActiveRows([later, sooner]).map((r) => r.id)).toEqual(['sooner', 'later']);
  });
});
