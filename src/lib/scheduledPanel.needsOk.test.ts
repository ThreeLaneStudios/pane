/**
 * scheduledPanel.needsOk.test.ts: #553 build PR 4d, the Jobs panel's
 * "Needs your OK" state (spec 41.9, Matt's ruling 9).
 *
 * `needs_ok` comes from `list_scheduled_jobs` (a request for the job is
 * pending). #1200: an open request wins over every job state. The job's own
 * state stays readable through `rowJobState`, which the row's stripe and dim use.
 */
import { describe, it, expect } from 'vitest';
import { failureLine, formatLastRun, isQueued, partitionScheduledJobs, rowJobState, rowVisualState, sortActiveRows, type ScheduledJobRow } from './scheduledPanel';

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
      [{ failure: 'failed' }, 'failed'],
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
    expect(rowJobState(row({ status: 'paused', failure: 'failed' }))).toBe('paused');
    expect(rowJobState(row({ failure: 'failed', missed_count: 1 }))).toBe('failed');
    expect(rowJobState(row({ missed_count: 1 }))).toBe('missed');
    expect(rowJobState(row({ status: 'done' }))).toBe('done');
  });

  /// #1200: a paused, failed, or missed job that needs an OK sorts first too.
  it('#1200: a paused, failed, or missed row with a request sorts first', () => {
    const healthy = row({ id: 'healthy', next_run_at: '2026-12-11 07:00:00', needs_ok: false });
    const failing = row({ id: 'failing', failure: 'failed', needs_ok: false });
    for (const over of [{ status: 'paused', next_run_at: null }, { failure: 'failed' }, { missed_count: 2 }]) {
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
    for (const over of [{}, { status: 'running' }, { failure: 'failed' }, { missed_count: 2 }, { status: 'paused' }, { status: 'done' }, { status: 'failed' }]) {
      const label = JSON.stringify(over);
      expect(rowVisualState(blocked(over)), label).toBe('blocked');
      expect(rowVisualState(blocked({ ...over, needs_ok: true })), label).toBe('needs_ok');
      expect(rowJobState(blocked(over)), label).toBe(rowJobState(row({ ...over, needs_ok: false })));
    }
  });

  it('sorts after a row that needs an OK and before every other row', () => {
    const rows = [
      row({ id: 'healthy', needs_ok: false }),
      row({ id: 'failing', needs_ok: false, failure: 'failed' }),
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

/// #1219: a job whose last run did not do its work. The backend gives a code (`failure`); the
/// words and the colour come from it. Order: Needs your OK, Blocked, Failed, then the rest.
describe('rowVisualState: failed (#1219)', () => {
  const plain = (over: Partial<ScheduledJobRow> = {}) => row({ needs_ok: false, ...over });
  const stopped = (over: Partial<ScheduledJobRow> = {}) =>
    plain({ status: 'failed', next_run_at: null, failure: 'failed', waiting_on_you: true, ...over });

  /// Mutation: read `status` or `last_error` for the pill, and this reddens.
  it('a finished failed job that waits is failed and in Active; dismissed, it is on Done', () => {
    for (const kind of ['once', 'reminder', 'recurring', 'heartbeat']) {
      const waiting = stopped({ kind });
      expect(rowVisualState(waiting), kind).toBe('failed');
      expect(partitionScheduledJobs([waiting]).active, kind).toHaveLength(1);
      const dismissed = stopped({ kind, failure: null, waiting_on_you: false });
      expect(rowVisualState(dismissed), kind).toBe('done');
      expect(partitionScheduledJobs([dismissed]).done, kind).toHaveLength(1);
    }
    expect(rowVisualState(plain({ last_error: 'raw text', failure: null }))).toBe('active');
  });

  it('comes after Needs your OK and Blocked, and before a missed job and the rest', () => {
    expect(rowVisualState(stopped({ blocked: true }))).toBe('blocked');
    expect(rowVisualState(stopped({ blocked: true, needs_ok: true }))).toBe('needs_ok');
    const rows = [
      plain({ id: 'healthy' }),
      plain({ id: 'missed', missed_count: 2, next_run_at: '2026-01-01 00:00:00' }),
      plain({ id: 'failing', failure: 'timed_out', next_run_at: '2026-12-31 00:00:00' }),
      plain({ id: 'blocked', blocked: true }),
      row({ id: 'asking' }),
    ];
    expect(sortActiveRows(rows).map((r) => r.id)).toEqual(['asking', 'blocked', 'failing', 'missed', 'healthy']);
  });

  /// Mutation: hide Queued behind every amber pill, and this reddens.
  it('a failed repeating job that is due and held by the limit is still "Queued"', () => {
    expect(isQueued(plain({ failure: 'failed', queued: true }))).toBe(true);
  });

  it('has one line for each code, and one for a code it does not know', () => {
    expect(['failed', 'not_done', 'timed_out', 'limit', 'empty', 'interrupted', 'could_not_run', 'new_code'].map(failureLine)).toEqual([
      'The run failed. Open the session to see why.',
      'The agent said it could not do this. Open the session to see why.',
      'The run stopped because nothing happened for too long.',
      'The run reached its limit of tool calls before it finished.',
      'The run ended without doing anything.',
      'The run was cut off before it finished.',
      'Pane could not run this job.',
      'Pane could not run this job.',
    ]);
  });

  it('the Last column says failed from the code', () => {
    const at = { finished_at: '2026-12-10 07:00:00' };
    expect(formatLastRun(plain({ ...at, failure: 'limit' }))).toMatch(/ · failed$/);
    expect(formatLastRun(plain({ ...at, last_error: 'raw text' }))).not.toMatch(/failed/);
  });
});
