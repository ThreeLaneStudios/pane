/**
 * ScheduledPanel.loadError.test.ts: #957. When the Jobs panel cannot read its
 * list it says so in two fixed lines, offers "Try again", keeps the last good
 * list on a failed refresh, does not blank the list during a refresh, and
 * ignores a read that is not the latest. The command's own text never shows.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
});

const handlers = vi.hoisted(() => ({ map: new Map<string, () => void>() }));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, cb: () => void) => {
    handlers.map.set(name, cb);
    return Promise.resolve(() => {});
  }),
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: writable(null) };
});

const m = vi.hoisted(() => ({ list: vi.fn(), agents: vi.fn() }));

vi.mock('$lib/api', () => ({
  listScheduledJobs: m.list,
  getAgents: m.agents,
  waitForRunningJobToStop: vi.fn(),
  pauseScheduledJob: vi.fn(),
  resumeScheduledJob: vi.fn(),
  deleteScheduledJob: vi.fn(),
  deleteArchivedJob: vi.fn(),
  clearDoneJobs: vi.fn(),
  createScheduledJob: vi.fn(),
  runJobNow: vi.fn(),
}));

const FIRST_LOAD_LINE = "Pane couldn't load your jobs. Try again in a moment.";
const REFRESH_LINE =
  "Pane couldn't refresh your jobs. What you see may be out of date. Try again in a moment.";
const RAW = 'list_scheduled_jobs prepare: no such table: agent_jobs';

function row(id: string, title: string) {
  return {
    id,
    title,
    kind: 'recurring',
    agent: 'Agent A',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: `session-${id}`,
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function refresh() {
  await waitFor(() => expect(handlers.map.has('pane-chip-changed')).toBe(true));
  handlers.map.get('pane-chip-changed')!();
}

const loadLine = (c: HTMLElement) => c.querySelector('[data-testid="jobs-load-error"]');
const titles = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('[data-testid="scheduled-row"] .sc-t')).map((e) => e.textContent?.trim());

beforeEach(() => {
  handlers.map.clear();
  m.list.mockReset();
  m.agents.mockReset().mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('#957 first load fails', () => {
  it.each([
    ['a plain string', RAW],
    ['an Error', new Error(RAW)],
  ])('shows the fixed line and no internal text (%s)', async (_n, rejection) => {
    m.list.mockRejectedValue(rejection);
    const { container, findByText } = render(ScheduledPanel);
    await findByText(FIRST_LOAD_LINE);
    const text = container.textContent ?? '';
    expect(text).not.toContain('no such table');
    expect(text).not.toContain('prepare');
    expect(text).not.toContain('schedules:');
    expect(text).not.toContain(REFRESH_LINE);
  });

  it('Try again reads the list again and the line goes away on success', async () => {
    m.list.mockRejectedValueOnce('failed').mockResolvedValueOnce([row('j1', 'Morning brief')]);
    const { container, findByText, getByText } = render(ScheduledPanel);
    await findByText(FIRST_LOAD_LINE);
    await fireEvent.click(getByText('Try again'));
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    expect(m.list).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain(FIRST_LOAD_LINE);
    expect(container.textContent).not.toContain('Try again');
  });

  it('Try again that fails again leaves exactly one line and one button', async () => {
    m.list.mockRejectedValue('failed');
    const { container, findByText, getByText } = render(ScheduledPanel);
    await findByText(FIRST_LOAD_LINE);
    await fireEvent.click(getByText('Try again'));
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    await findByText(FIRST_LOAD_LINE);
    expect(container.querySelectorAll('[data-testid="jobs-load-error"]').length).toBe(1);
    expect(container.querySelectorAll('[data-testid="jobs-load-retry"]').length).toBe(1);
  });

  it('shows Loading… before the first read settles, then the list', async () => {
    const d = deferred<any[]>();
    m.list.mockReturnValue(d.promise);
    const { container } = render(ScheduledPanel);
    expect(container.textContent).toContain('Loading…');
    d.resolve([row('j1', 'Morning brief')]);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    expect(container.textContent).not.toContain('Loading…');
  });

  it('logs only the rejection it was given', async () => {
    m.list.mockRejectedValue('failed');
    const { findByText } = render(ScheduledPanel);
    await findByText(FIRST_LOAD_LINE);
    const logged = JSON.stringify((console.error as any).mock.calls);
    expect(logged).toContain('failed');
    expect(logged).not.toContain('no such table');
  });
});

describe('#957 a refresh', () => {
  it('that fails keeps the rows and shows the refresh line, not the first-load line', async () => {
    m.list.mockResolvedValueOnce([row('j1', 'Morning brief')]).mockRejectedValueOnce(RAW);
    const { container, findByText } = render(ScheduledPanel);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    await refresh();
    await findByText(REFRESH_LINE);
    expect(titles(container)).toEqual(['Morning brief']);
    expect(container.textContent).not.toContain(FIRST_LOAD_LINE);
    expect(container.textContent).not.toContain('no such table');
    // The line sits above the tabs.
    const line = loadLine(container)!;
    const tabs = container.querySelector('.sp-tabs')!;
    expect(line.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the rows and shows no Loading… while it is pending', async () => {
    const d = deferred<any[]>();
    m.list.mockResolvedValueOnce([row('j1', 'Morning brief')]).mockReturnValueOnce(d.promise);
    const { container } = render(ScheduledPanel);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    await refresh();
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    expect(titles(container)).toEqual(['Morning brief']);
    expect(container.textContent).not.toContain('Loading…');
    d.resolve([row('j1', 'Morning brief'), row('j2', 'Evening brief')]);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief', 'Evening brief']));
  });

  it('that succeeds after a failed one clears the line', async () => {
    m.list
      .mockResolvedValueOnce([row('j1', 'Morning brief')])
      .mockRejectedValueOnce('failed')
      .mockResolvedValueOnce([row('j2', 'Evening brief')]);
    const { container, findByText } = render(ScheduledPanel);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    await refresh();
    await findByText(REFRESH_LINE);
    await fireEvent.click(container.querySelector('[data-testid="jobs-load-retry"]')!);
    await waitFor(() => expect(titles(container)).toEqual(['Evening brief']));
    expect(loadLine(container)).toBeNull();
    expect(container.textContent).not.toContain('Try again');
  });

  it('Try again beside the refresh line reads the list again', async () => {
    m.list.mockResolvedValueOnce([row('j1', 'Morning brief')]).mockRejectedValueOnce('failed');
    const { container, findByText, getByText } = render(ScheduledPanel);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    await refresh();
    await findByText(REFRESH_LINE);
    m.list.mockResolvedValueOnce([row('j1', 'Morning brief')]);
    await fireEvent.click(getByText('Try again'));
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(loadLine(container)).toBeNull());
  });
});

describe('#957 a read that is not the latest is ignored', () => {
  it('an older failure after a newer good read shows no line', async () => {
    const a = deferred<any[]>();
    const b = deferred<any[]>();
    m.list.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const { container } = render(ScheduledPanel);
    await refresh();
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    b.resolve([row('j1', 'Morning brief')]);
    await waitFor(() => expect(titles(container)).toEqual(['Morning brief']));
    a.reject(RAW);
    await Promise.resolve();
    await Promise.resolve();
    expect(titles(container)).toEqual(['Morning brief']);
    expect(loadLine(container)).toBeNull();
  });

  it('an older good read after a newer one does not replace its rows', async () => {
    const a = deferred<any[]>();
    const b = deferred<any[]>();
    m.list.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const { container } = render(ScheduledPanel);
    await refresh();
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    b.resolve([row('j2', 'Newer')]);
    await waitFor(() => expect(titles(container)).toEqual(['Newer']));
    a.resolve([row('j1', 'Older')]);
    await Promise.resolve();
    await Promise.resolve();
    expect(titles(container)).toEqual(['Newer']);
  });
});
