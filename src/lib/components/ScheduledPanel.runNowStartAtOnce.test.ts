/**
 * ScheduledPanel.runNowStartAtOnce.test.ts, #820.
 *
 * Run now starts the job at once, so by the time the list reloads the tick
 * may already have claimed it. A repeating job is then `pending` again with
 * its NEXT run time, in the future. "Starting…" shows only while the row is
 * still due to start, so that row shows its normal pill and a working
 * button. Setup copied from ScheduledPanel.runNowStarting.test.ts.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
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

const { chipListeners } = vi.hoisted(() => ({ chipListeners: [] as Array<() => void> }));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((event: string, handler: () => void) => {
    if (event === 'pane-chip-changed') chipListeners.push(handler);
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

function activeRow(overrides: Partial<any> = {}) {
  return {
    id: 'job-active-1',
    title: 'Morning brief',
    kind: 'recurring',
    agent: 'Brit Freed',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'session-active-1',
    ...overrides,
  };
}

const { listScheduledJobsMock, runJobNowMock, getAgentsMock } = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
  runJobNowMock: vi.fn(),
  getAgentsMock: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: listScheduledJobsMock,
  waitForRunningJobToStop: vi.fn().mockResolvedValue(undefined),
  pauseScheduledJob: vi.fn().mockResolvedValue(undefined),
  resumeScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteScheduledJob: vi.fn().mockResolvedValue(undefined),
  getAgents: getAgentsMock,
  createScheduledJob: vi.fn(),
  runJobNow: runJobNowMock,
}));

beforeEach(() => {
  listScheduledJobsMock.mockReset().mockResolvedValue([activeRow()]);
  getAgentsMock.mockReset().mockResolvedValue([]);
  runJobNowMock.mockReset();
  chipListeners.length = 0;
});



/** Stored format, as `list_scheduled_jobs` returns it (UTC, no zone suffix). */
function stored(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function pillText(container: HTMLElement) {
  return container.querySelector('[data-testid="scheduled-row"] .st')?.textContent?.replace(/\s+/g, ' ').trim();
}

async function clickRunNow(utils: ReturnType<typeof render>) {
  await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
  const btn = await waitFor(() => utils.getAllByTitle('Run now')[0]);
  await fireEvent.click(btn);
  return btn as HTMLButtonElement;
}

describe('ScheduledPanel: Run now on a job the tick already claimed (#820)', () => {
  it('a repeating job already claimed (pending, next run in the future) shows no Starting and a working button', async () => {
    const nextCron = stored(new Date(Date.now() + 24 * 3600_000));
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: nextCron })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await clickRunNow(utils);

    await waitFor(() => expect(runJobNowMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listScheduledJobsMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    // The row re-renders after the reload, so read the button afresh.
    const runNow = () => utils.getAllByTitle('Run now')[0] as HTMLButtonElement;
    await waitFor(() => expect(runNow().disabled).toBe(false));
    expect(pillText(utils.container)).toBe('Active');
    expect(utils.container.querySelector('.st-starting')).toBeNull();

    await fireEvent.click(runNow());
    expect(runJobNowMock).toHaveBeenCalledTimes(2);
  });

  it('a row still due to start (pending, next run now) shows Starting and a disabled button', async () => {
    const dueNow = stored(new Date(Date.now() - 1000));
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: dueNow })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    const btn = await clickRunNow(utils);

    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));
    expect(btn.disabled).toBe(true);
  });
});
