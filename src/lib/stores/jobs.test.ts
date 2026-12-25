/**
 * jobs.test.ts: #927 (Part of #799), spec `docs/spec/home-views.md` §42.12.
 * The one reader behind the menu badge and the Jobs page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { jobs, jobBadge, refreshJobs } from './jobs';

const { listMock, listenMock, listeners, unlisten } = vi.hoisted(() => ({
  listMock: vi.fn(),
  listenMock: vi.fn(),
  listeners: new Map<string, () => void>(),
  unlisten: vi.fn(),
}));
vi.mock('$lib/api', () => ({ listScheduledJobs: listMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

const row = (over: Record<string, unknown> = {}) =>
  ({ id: 'j1', status: 'pending', needs_ok: false, missed_count: 0, last_error: null, ...over }) as any;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  listeners.clear();
  unlisten.mockClear();
  listMock.mockReset().mockResolvedValue([row()]);
  listenMock.mockReset().mockImplementation(async (name: string, fn: () => void) => {
    listeners.set(name, fn);
    return unlisten;
  });
});

describe('#927 the jobs store', () => {
  it('reads once for two subscribers and shares the rows', async () => {
    const a = jobs.subscribe(() => {});
    const b = jobs.subscribe(() => {});
    await flush();
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(get(jobs)).toMatchObject({ loaded: true, loadFailed: false });
    expect(get(jobs).rows).toHaveLength(1);
    a();
    b();
  });

  it('reads again on a chip change and on a consent change', async () => {
    const stop = jobs.subscribe(() => {});
    await flush();
    for (const [i, name] of ['pane-chip-changed', 'pane-consent-changed'].entries()) {
      listeners.get(name)!();
      await flush();
      expect(listMock, name).toHaveBeenCalledTimes(i + 2);
    }
    stop();
  });

  it('ignores a read that is not the latest', async () => {
    let first!: (v: unknown) => void;
    listMock.mockReset();
    listMock.mockImplementationOnce(() => new Promise((r) => (first = r)));
    listMock.mockResolvedValueOnce([row({ id: 'new' })]);
    const stop = jobs.subscribe(() => {});
    await refreshJobs();
    first([row({ id: 'old' })]);
    await flush();
    expect(get(jobs).rows.map((r) => r.id)).toEqual(['new']);
    stop();
  });

  it('keeps the last rows when a read fails, and says so', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stop = jobs.subscribe(() => {});
    await flush();
    listMock.mockRejectedValueOnce('boom');
    await refreshJobs();
    expect(get(jobs)).toMatchObject({ loaded: true, loadFailed: true });
    expect(get(jobs).rows).toHaveLength(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    stop();
  });

  it('treats an answer that is not a list as a failed read, so nothing downstream crashes', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    listMock.mockReset().mockResolvedValue(null);
    const stop = jobs.subscribe(() => {});
    await flush();
    expect(get(jobs)).toEqual({ rows: [], loaded: false, loadFailed: true });
    error.mockRestore();
    stop();
  });

  it('clears and stops listening after the last subscriber leaves', async () => {
    const stop = jobs.subscribe(() => {});
    await flush();
    stop();
    expect(unlisten).toHaveBeenCalledTimes(2);
    listMock.mockReturnValue(new Promise(() => {}));
    const again = jobs.subscribe(() => {});
    expect(get(jobs)).toEqual({ rows: [], loaded: false, loadFailed: false });
    again();
  });

  it('a listener that cannot be registered is logged, and the list still loads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    listenMock.mockReset().mockRejectedValue('no bridge');
    const stop = jobs.subscribe(() => {});
    await flush();
    expect(get(jobs).rows).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    stop();
  });
});

describe('#928 the badge counts what the Active tab counts', () => {
  it('active is the Active tab (waiting finished jobs included), needsOk those asking, blocked those blocked, failed those that failed', () => {
    const rows = [
      row(),
      row({ id: 'p', status: 'paused' }),
      row({ id: 'w', status: 'done', waiting_on_you: true, needs_ok: true }),
      row({ id: 'd', status: 'done' }),
      row({ id: 'x', status: 'done', needs_ok: true }),
      row({ id: 'b', status: 'failed', waiting_on_you: true, blocked: true }),
      row({ id: 'r', blocked: true }),
      row({ id: 'y', status: 'done', blocked: true }),
      // Both: its pill says "Needs your OK", so it is counted once, there.
      row({ id: 'both', blocked: true, needs_ok: true }),
      // #1219: failed and still scheduled, failed and waiting, and dismissed (on Done).
      row({ id: 'f1', failure: 'not_done' }),
      row({ id: 'f2', status: 'failed', failure: 'failed', waiting_on_you: true }),
      row({ id: 'f3', status: 'failed', failure: null }),
    ];
    expect(jobBadge(rows)).toEqual({ active: 8, needsOk: 2, blocked: 2, failed: 2 });
    expect(jobBadge([])).toEqual({ active: 0, needsOk: 0, blocked: 0, failed: 0 });
  });
});
