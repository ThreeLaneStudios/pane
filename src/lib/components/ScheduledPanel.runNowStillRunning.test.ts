/**
 * ScheduledPanel.runNowStillRunning.test.ts, #833 PR 2.
 *
 * A repeating job stays `running` for its whole run. A click on a stale row
 * that still looks Active is refused by the backend; the panel reloads the
 * list and, when the row is now `running`, says "This job is still running."
 * instead of the backend's own text. Setup copied from
 * ScheduledPanel.runNowStartAtOnce.test.ts.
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



function pillText(container: HTMLElement) {
  return container.querySelector('[data-testid="scheduled-row"] .st')?.textContent?.replace(/\s+/g, ' ').trim();
}

const RAW = 'Job job-active-1 is not pending or paused (status: running)';

describe('ScheduledPanel: a running repeating job (#833)', () => {
  it('a repeating row with status running shows Running and a disabled Run now', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ status: 'running', next_run_at: '2999-01-01 00:00:00' })]);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Running'));
    expect((utils.getAllByTitle('Run now')[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('Run now on a repeating job answers with the still-running message, no Starting pill', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
    try {
      // The first list is stale: the row still looks Active and due.
      const stale = activeRow({ next_run_at: '2026-12-12 09:59:00' });
      const running = activeRow({ status: 'running', next_run_at: '2026-12-12 10:01:00' });
      listScheduledJobsMock.mockResolvedValueOnce([stale]).mockResolvedValue([running]);
      runJobNowMock.mockRejectedValue(new Error(RAW));
      const utils = render(ScheduledPanel, {});
      await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
      const btn = await waitFor(() => utils.getAllByTitle('Run now')[0]);
      await fireEvent.click(btn);

      await waitFor(() => {
        const err = utils.container.querySelector('[data-testid="run-now-error"][data-job-id="job-active-1"]');
        expect(err?.textContent?.trim()).toBe('This job is still running.');
      });
      expect(utils.container.textContent).not.toContain('not pending or paused');
      expect(utils.container.querySelector('.st-starting')).toBeNull();
      expect(pillText(utils.container)).toBe('Running');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refusal for another reason, with the row not running, shows the fixed start line (#941)', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow()]);
    runJobNowMock.mockRejectedValue(new Error('Database is locked'));
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
    await fireEvent.click(await waitFor(() => utils.getAllByTitle('Run now')[0]));
    await waitFor(() => {
      const err = utils.container.querySelector('[data-testid="run-now-error"]');
      // #941: the command's own text never reaches the screen.
      expect(err?.textContent?.trim()).toBe("Pane couldn't start this job. Try again in a moment.");
      expect(utils.container.textContent).not.toContain('Database is locked');
    });
  });
});
