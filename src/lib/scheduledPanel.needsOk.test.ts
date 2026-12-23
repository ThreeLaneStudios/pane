/**
 * scheduledPanel.needsOk.test.ts: #553 build PR 4d, the Jobs panel's
 * "Needs your OK" state (spec 41.9, Matt's ruling 9).
 *
 * `needs_ok` comes from `list_scheduled_jobs` (a request for the job is
 * pending). #1200: an open request wins over every job state. The job's own
 * state stays readable through `rowJobState`, which the row's stripe and dim use.
 */
import { describe, it, expect } from 'vitest';
import { isQueued, rowJobState, rowVisualState, sortActiveRows, type ScheduledJobRow } from './scheduledPanel';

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

  /// #1200. Mutation: put any state ahead of `needs_ok` in `rowVisualState`, and its case reddens.
  it('#1200: replaces every state, and without it each state reads as before', () => {
    const cases: Array<[Partial<ScheduledJobRow>, string]> = [
      [{ status: 'running' }, 'running'],
      [{ last_error: 'boom' }, 'failed'],
      [{ missed_count: 2 }, 'missed'],
      [{ status: 'paused' }, 'paused'],
      [{ status: 'done' }, 'done'],
      [{ status: 'failed' }, 'done'],
      [{ status: 'stopped' }, 'done'],
      [{ status: 'cancelled' }, 'done'],
    ];
    for (const [over, plain] of cases) {
      const label = JSON.stringify(over);
      expect(rowVisualState(row(over)), label).toBe('needs_ok');
      expect(rowVisualState(row({ ...over, needs_ok: false })), label).toBe(plain);
      expect(rowVisualState(row({ ...over, needs_ok: undefined })), label).toBe(plain);
    }
  });

  /// The job's own state, whatever the request. Mutation: read `needs_ok` in `rowJobState`, and this reddens.
  it("#1200: rowJobState is the job's own state, with or without an open request", () => {
    expect(rowJobState(row())).toBe('active');
    expect(rowJobState(row({ status: 'running' }))).toBe('running');
    expect(rowJobState(row({ status: 'paused', last_error: 'boom' }))).toBe('paused');
    expect(rowJobState(row({ last_error: 'boom', missed_count: 1 }))).toBe('failed');
    expect(rowJobState(row({ missed_count: 1 }))).toBe('missed');
    expect(rowJobState(row({ status: 'done' }))).toBe('done');
  });

  /// #1200: a paused, failed, or missed job that needs an OK sorts first too.
  it('#1200: a paused, failed, or missed row with a request sorts first', () => {
    const healthy = row({ id: 'healthy', next_run_at: '2026-12-11 07:00:00', needs_ok: false });
    const failing = row({ id: 'failing', last_error: 'boom', needs_ok: false });
    for (const over of [{ status: 'paused', next_run_at: null }, { last_error: 'boom' }, { missed_count: 2 }]) {
      const asking = row({ id: 'asking', ...over, needs_ok: true });
      expect(sortActiveRows([healthy, failing, asking])[0].id, JSON.stringify(over)).toBe('asking');
    }
  });

  /// #927: a row showing "Needs your OK" comes first, ahead of an earlier next run.
  it('sorts first', () => {
    const later = row({ id: 'later', next_run_at: '2026-12-12 07:00:00', needs_ok: true });
    const sooner = row({ id: 'sooner', next_run_at: '2026-12-11 07:00:00', needs_ok: false });
    expect(sortActiveRows([sooner, later]).map((r) => r.id)).toEqual(['later', 'sooner']);
  });
});

describe('rowVisualState: a finished one-time job that needs an OK (#553 4d)', () => {
  /// A refused one-time job still ends `done` and sits in the Done tab. It
  /// shows "Needs your OK" there. Mutation: return `done` before `needs_ok`
  /// for a `done` row, and this reddens.
  it('a done row with a pending request is needs_ok, and goes back to done when it clears', () => {
    expect(rowVisualState(row({ kind: 'once', status: 'done', needs_ok: true }))).toBe('needs_ok');
    expect(rowVisualState(row({ kind: 'once', status: 'done', needs_ok: false }))).toBe('done');
    expect(rowVisualState(row({ kind: 'once', status: 'done', needs_ok: undefined }))).toBe('done');
  });
});

/// #1219: a job blocked at a tool labelled Deletes. The pill order is Needs your OK, then Blocked,
/// then the job's own state, and the sort follows the pill.
describe('rowVisualState: blocked (#1219)', () => {
  const blocked = (over: Partial<ScheduledJobRow> = {}) => row({ needs_ok: false, blocked: true, ...over });

  /// Mutation: put any state ahead of `blocked`, or `blocked` ahead of `needs_ok`, and this reddens.
  it('replaces every state of the job, and an open OK request comes before it', () => {
    for (const over of [{}, { status: 'running' }, { last_error: 'boom' }, { missed_count: 2 }, { status: 'paused' }, { status: 'done' }, { status: 'failed' }]) {
      const label = JSON.stringify(over);
      expect(rowVisualState(blocked(over)), label).toBe('blocked');
      expect(rowVisualState(blocked({ ...over, needs_ok: true })), label).toBe('needs_ok');
      expect(rowJobState(blocked(over)), label).toBe(rowJobState(row({ ...over, needs_ok: false })));
    }
  });

  it('sorts after a row that needs an OK and before every other row', () => {
    const rows = [
      row({ id: 'healthy', needs_ok: false }),
      row({ id: 'failing', needs_ok: false, last_error: 'boom' }),
      blocked({ id: 'blocked', status: 'done', next_run_at: null }),
      row({ id: 'asking', next_run_at: '2026-12-31 07:00:00' }),
    ];
    expect(sortActiveRows(rows).map((r) => r.id)).toEqual(['asking', 'blocked', 'failing', 'healthy']);
  });

  it('is never "Queued"', () => {
    expect(isQueued(blocked({ queued: true }))).toBe(false);
    expect(isQueued(row({ needs_ok: false, queued: true }))).toBe(true);
  });
});
