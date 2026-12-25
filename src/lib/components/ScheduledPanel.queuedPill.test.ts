/**
 * ScheduledPanel.queuedPill.test.ts, #834.
 *
 * A due job held back by the Concurrent jobs limit reads "Queued" (the
 * backend row flag `queued`), with the line "Starts when another job
 * finishes." Queued wins over "Starting…"; Running wins over both. Rows use a
 * past next_run_at, so they are due whatever the clock says.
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
    next_run_at: '2020-01-01 00:00:00',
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

const PAST = '2020-01-01 00:00:00';

function pillText(container: HTMLElement) {
  return container.querySelector('[data-testid="scheduled-row"] .st')?.textContent?.replace(/\s+/g, ' ').trim();
}

describe('ScheduledPanel: Queued pill (#834)', () => {
  it('a due row marked queued shows "Queued", not Starting', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST, queued: true })]);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Queued'));
    expect(utils.container.querySelector('.st.st-queued')).toBeTruthy();
    expect(utils.container.querySelector('.st-starting')).toBeNull();
    const note = utils.container.querySelector('[data-testid="queued-note"]');
    expect(note?.textContent?.trim()).toBe('Starts when another job finishes.');
  });

  it('a due row without the flag still shows Starting', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
    await fireEvent.click(await waitFor(() => utils.getAllByTitle('Run now')[0]));
    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));
    expect(utils.container.querySelector('[data-testid="queued-note"]')).toBeNull();
  });

  it('Run now on a queued row stays Queued and the button is not disabled', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST, queued: true })]);
    runJobNowMock.mockResolvedValue(undefined);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Queued'));
    await fireEvent.click(utils.getAllByTitle('Run now')[0]);
    await waitFor(() => expect(runJobNowMock).toHaveBeenCalledTimes(1));
    expect(pillText(utils.container)).toBe('Queued');
    await waitFor(() => expect((utils.getAllByTitle('Run now')[0] as HTMLButtonElement).disabled).toBe(false));
    expect(pillText(utils.container)).toBe('Queued');
  });

  /// #1219. Mutation: let the amber "Failed" win over the wait, and this reddens.
  it('a failed repeating job that is due says "Queued", then "Starting…" after Run now, not "Failed"', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ kind: 'recurring', next_run_at: PAST, queued: true, failure: 'failed' })]);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Queued'));
    expect(utils.container.querySelector('[data-testid="queued-note"]')).toBeTruthy();
    expect(utils.container.querySelector('[data-testid="failure-note"]')).toBeNull();
    listScheduledJobsMock.mockResolvedValue([activeRow({ kind: 'recurring', next_run_at: PAST, failure: 'failed' })]);
    await fireEvent.click(utils.getAllByTitle('Run now')[0]);
    await waitFor(() => expect(pillText(utils.container)).toBe('Starting…'));
  });

  it('a running row is Running even if the flag is stale', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST, status: 'running', queued: true })]);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Running'));
    expect(utils.container.querySelector('[data-testid="queued-note"]')).toBeNull();
  });

  it('Queued clears on its own when the next load drops the flag', async () => {
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST, queued: true })]);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(utils.container)).toBe('Queued'));
    listScheduledJobsMock.mockResolvedValue([activeRow({ next_run_at: PAST, status: 'running' })]);
    chipListeners.forEach((h) => h());
    await waitFor(() => expect(pillText(utils.container)).toBe('Running'));
    expect(utils.container.querySelector('[data-testid="queued-note"]')).toBeNull();
  });
});
