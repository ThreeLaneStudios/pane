/**
 * ScheduledPanel.deleteDone.test.ts: #936. A failed hard delete on the Done
 * tab is never silent. The command returns the fixed code `busy` or `failed`;
 * the panel shows one of two approved lines and never the raw error text.
 * The Yes button ignores a second click while a delete is in flight (this
 * does not touch the double-send root cause, which is #938).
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

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]) };
});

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

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]) };
});

function doneOnceRow(overrides: Partial<any> = {}) {
  return {
    id: 'job-done-1',
    title: 'A finished once-job',
    kind: 'once',
    agent: 'Agent A',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: null,
    status: 'done',
    missed_count: 0,
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
    last_error: null,
    session_id: 'session-done-1',
    ...overrides,
  };
}

const { listScheduledJobsMock, getAgentsMock } = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
  getAgentsMock: vi.fn(),
}));

const { deleteArchivedJobMock, clearDoneJobsMock } = vi.hoisted(() => ({
  deleteArchivedJobMock: vi.fn(),
  clearDoneJobsMock: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: listScheduledJobsMock,
  waitForRunningJobToStop: vi.fn().mockResolvedValue(undefined),
  pauseScheduledJob: vi.fn().mockResolvedValue(undefined),
  resumeScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteArchivedJob: deleteArchivedJobMock,
  clearDoneJobs: clearDoneJobsMock,
  getAgents: getAgentsMock,
  createScheduledJob: vi.fn(),
  runJobNow: vi.fn(),
}));

beforeEach(() => {
  listScheduledJobsMock.mockReset().mockResolvedValue([doneOnceRow()]);
  getAgentsMock.mockReset().mockResolvedValue([]);
  deleteArchivedJobMock.mockReset().mockResolvedValue(undefined);
  clearDoneJobsMock.mockReset().mockResolvedValue(0);
});


const BUSY_LINE = "Work that came from this job is still running, so it can't be deleted yet.";
const FAILED_LINE = "Pane couldn't delete this job. Try again in a moment.";

async function openYes(utils: ReturnType<typeof render>) {
  await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
  const doneTab = await waitFor(() => utils.getByText('Done').closest('span')!);
  await fireEvent.click(doneTab);
  await fireEvent.click(await waitFor(() => utils.getByTestId('delete-btn')));
  return await waitFor(() => utils.getByTitle('Confirm delete'));
}

describe('ScheduledPanel: Done tab delete failures (#936)', () => {
  it('shows the busy line for the code "busy"', async () => {
    deleteArchivedJobMock.mockRejectedValue('busy');
    const utils = render(ScheduledPanel, {});
    await fireEvent.click(await openYes(utils));
    const line = await waitFor(() => utils.getByTestId('delete-done-error'));
    expect(line.textContent?.trim()).toBe(BUSY_LINE);
  });

  it('shows the generic line for the code "failed"', async () => {
    deleteArchivedJobMock.mockRejectedValue('failed');
    const utils = render(ScheduledPanel, {});
    await fireEvent.click(await openYes(utils));
    const line = await waitFor(() => utils.getByTestId('delete-done-error'));
    expect(line.textContent?.trim()).toBe(FAILED_LINE);
  });

  it('shows the generic line and none of the raw text for an unknown error', async () => {
    deleteArchivedJobMock.mockRejectedValue(new Error('FOREIGN KEY constraint failed'));
    const utils = render(ScheduledPanel, {});
    await fireEvent.click(await openYes(utils));
    const line = await waitFor(() => utils.getByTestId('delete-done-error'));
    expect(line.textContent?.trim()).toBe(FAILED_LINE);
    expect(utils.container.textContent).not.toContain('FOREIGN KEY');
  });

  it('a second attempt clears the old line', async () => {
    deleteArchivedJobMock.mockRejectedValueOnce('failed');
    const utils = render(ScheduledPanel, {});
    await fireEvent.click(await openYes(utils));
    await waitFor(() => utils.getByTestId('delete-done-error'));
    let release: (v?: unknown) => void = () => {};
    deleteArchivedJobMock.mockReturnValueOnce(new Promise((r) => (release = r)));
    await fireEvent.click(await waitFor(() => utils.getByTestId('delete-btn')));
    await fireEvent.click(await waitFor(() => utils.getByTitle('Confirm delete')));
    await waitFor(() => expect(utils.queryByTestId('delete-done-error')).toBeNull());
    release();
  });

  it('two quick clicks on Yes send one delete', async () => {
    deleteArchivedJobMock.mockReturnValue(new Promise(() => {}));
    const utils = render(ScheduledPanel, {});
    const yes = await openYes(utils);
    await fireEvent.click(yes);
    await fireEvent.click(yes);
    expect(deleteArchivedJobMock).toHaveBeenCalledTimes(1);
  });
});
