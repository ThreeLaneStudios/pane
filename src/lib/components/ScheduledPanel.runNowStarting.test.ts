/**
 * ScheduledPanel.runNowStarting.test.ts, #808.
 *
 * After a successful Run now the row reads "Starting…" and the lightning
 * button is disabled until the row shows Running, a finished status, or a
 * different next run time. No timers: the state clears on a list load.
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


const SAME_RUN_AT = '2026-12-11T10:00:00.000Z';

function pillText(container: HTMLElement) {
  return container.querySelector('[data-testid="scheduled-row"] .st')?.textContent?.replace(/\s+/g, ' ').trim();
}

async function clickRunNow(utils: ReturnType<typeof render>) {
  await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
  const btn = await waitFor(() => utils.getAllByTitle('Run now')[0]);
  await fireEvent.click(btn);
  return btn as HTMLButtonElement;
}

describe('ScheduledPanel: Run now shows Starting until the job runs (#808)', () => {
  it('shows Starting, disables the button, and a second click does not call the backend', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    const btn = await clickRunNow(utils);

    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));
    expect(utils.container.querySelector('.st.st-starting')).toBeTruthy();
    expect(btn.disabled).toBe(true);

    await fireEvent.click(btn);
    expect(runJobNowMock).toHaveBeenCalledTimes(1);
  });

  it('clears to Running when the next load shows the job running', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await clickRunNow(utils);
    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));

    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT, status: 'running' })]);
    chipListeners.forEach((h) => h());
    await waitFor(() => expect(pillText(utils.container)).toBe('Running'));
  });

  it('clears to Active when the next run time changed (a fast job finished between loads)', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await clickRunNow(utils);
    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));

    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: '2026-12-13T10:00:00.000Z' })]);
    chipListeners.forEach((h) => h());
    await waitFor(() => expect(pillText(utils.container)).toBe('Active'));
    expect((utils.getAllByTitle('Run now')[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it('a rejected click shows the error and never shows Starting', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT })]);
    runJobNowMock.mockRejectedValue(new Error('Run now is disabled while a run is already in flight'));
    const utils = render(ScheduledPanel, {});
    await clickRunNow(utils);

    await waitFor(() => expect(utils.container.querySelector('[data-testid="run-now-error"]')).toBeTruthy());
    expect(pillText(utils.container)).toBe('Active');
    // A refusal reloads the list (#833), so the row re-renders: read the button afresh.
    expect((utils.getAllByTitle('Run now')[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it('a Needs your OK row never shows Starting and never carries both classes', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: SAME_RUN_AT, needs_ok: true })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await clickRunNow(utils);
    await waitFor(() => expect(runJobNowMock).toHaveBeenCalledTimes(1));

    expect(pillText(utils.container)).toBe('Needs your OK');
    expect(utils.container.querySelector('.st.st-needs')).toBeTruthy();
    expect(utils.container.querySelector('.st-starting')).toBeNull();
  });

  it('source pin: the .st-starting style exists', async () => {
    const { readFileSync } = await import('node:fs');
    const svelte = readFileSync('src/lib/components/ScheduledPanel.svelte', 'utf8');
    expect(svelte).toMatch(/\.st-starting\s*\{/);
  });
});
