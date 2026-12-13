/**
 * ScheduledPanel.onceFormReset.test.ts - #822. The Once date and time must
 * not carry over from the last job edited.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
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
  return { projects: writable([]), activeChatThreadId: writable(null) };
});

function activeRow(overrides: Partial<any> = {}) {
  return {
    id: 'job-active-1',
    title: 'Morning brief',
    kind: 'once',
    agent: 'Brit Freed',
    agent_id: 'agent-brit',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: '2026-12-01 14:00:00',
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'session-active-1',
    brief: 'The stored brief text',
    cron: null,
    run_at: '2026-12-01 14:00:00',
    ...overrides,
  };
}

const {
  listScheduledJobsMock,
  getAgentsMock,
  createScheduledJobMock,
  updateScheduledJobMock,
} = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
  getAgentsMock: vi.fn(),
  createScheduledJobMock: vi.fn(),
  updateScheduledJobMock: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: listScheduledJobsMock,
  waitForRunningJobToStop: vi.fn().mockResolvedValue(undefined),
  pauseScheduledJob: vi.fn().mockResolvedValue(undefined),
  resumeScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteScheduledJob: vi.fn().mockResolvedValue(undefined),
  getAgents: getAgentsMock,
  createScheduledJob: createScheduledJobMock,
  updateScheduledJob: updateScheduledJobMock,
  runJobNow: vi.fn(),
  switchSession: vi.fn(),
}));

// #846: pin the clock (Date only, so waitFor keeps working). 2026-12-12 14:20 UTC.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-12T14:20:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  listScheduledJobsMock.mockReset().mockResolvedValue([activeRow()]);
  getAgentsMock.mockReset().mockResolvedValue([{ id: 'agent-brit', name: 'Brit Freed' }]);
  createScheduledJobMock.mockReset().mockResolvedValue({ job_id: 'job-active-1', next_run_at: '2026-12-01 14:00:00' });
  updateScheduledJobMock.mockReset().mockResolvedValue({ job_id: 'job-active-1', next_run_at: '2026-12-01 14:00:00' });
});


const EDIT_TZ = 'UTC';

async function setup(rows: any[]) {
  listScheduledJobsMock.mockResolvedValue(rows);
  const utils = render(ScheduledPanel, { props: { editDatetimeTz: EDIT_TZ } });
  await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
  return utils;
}

function modal(c: HTMLElement) {
  return c.querySelector('[data-testid="new-schedule-modal"]');
}

async function editRow(utils: any, id: string) {
  const btn = await waitFor(() => {
    const b = utils.container.querySelector(`[data-job-id="${id}"] [data-testid="edit-btn"]`);
    expect(b).toBeTruthy();
    return b as HTMLElement;
  });
  await fireEvent.click(btn);
  await waitFor(() => expect(modal(utils.container)).toBeTruthy());
}

async function closeAndWait(utils: any) {
  await fireEvent.click(utils.getAllByText('Cancel')[0]);
  await waitFor(() => expect(modal(utils.container)).toBeNull());
}

async function pickFrequency(c: HTMLElement, value: string) {
  const sel = c.querySelector('[data-testid="frequency-select"]') as HTMLSelectElement;
  await fireEvent.change(sel, { target: { value } });
}

function onceInputs(c: HTMLElement) {
  return {
    date: c.querySelector('.when input[type="date"]') as HTMLInputElement,
    time: c.querySelector('.when input[type="time"]') as HTMLInputElement,
  };
}

const onceRow = () => activeRow({ id: 'job-once', kind: 'once', run_at: '2026-06-15 18:00:00' });
const dailyRow = () =>
  activeRow({ id: 'job-daily', kind: 'recurring', run_at: null, cron: '0 7 * * *' });

describe('#822 - Once date and time reset', () => {
  it('New job after editing a once job shows the default Once date and time, not that job\'s', async () => {
    const utils = await setup([onceRow()]);
    await editRow(utils, 'job-once');
    expect(onceInputs(utils.container).date.value).toBe('2026-06-15');
    await closeAndWait(utils);

    await fireEvent.click(utils.getByText('New job'));
    await waitFor(() => expect(modal(utils.container)).toBeTruthy());
    await pickFrequency(utils.container, 'once');
    const { date, time } = onceInputs(utils.container);
    expect(date.value).toBe('2026-12-12');
    expect(time.value).toBe('15:00');
    expect(date.value).not.toBe('2026-06-15');
    expect(time.value).not.toBe('18:00');
  });

  it('editing a daily job after a once job shows the default Once date and time, not the once job\'s', async () => {
    const utils = await setup([onceRow(), dailyRow()]);
    await editRow(utils, 'job-once');
    await closeAndWait(utils);

    await editRow(utils, 'job-daily');
    await pickFrequency(utils.container, 'once');
    const { date, time } = onceInputs(utils.container);
    expect(date.value).toBe('2026-12-12');
    expect(time.value).toBe('15:00');
    expect(date.value).not.toBe('2026-06-15');
    expect(time.value).not.toBe('18:00');
  });

  it('switching an edited once job to Daily shows the 09:00 default time', async () => {
    const utils = await setup([onceRow(), dailyRow()]);
    // Leave a non-default recurring time behind first.
    await editRow(utils, 'job-daily');
    expect((utils.container.querySelector('.when input[type="time"]') as HTMLInputElement).value).toBe('07:00');
    await closeAndWait(utils);

    await editRow(utils, 'job-once');
    await pickFrequency(utils.container, 'daily');
    expect((utils.container.querySelector('.when input[type="time"]') as HTMLInputElement).value).toBe('09:00');
  });

  it('editing a once job still pre-fills the date and time', async () => {
    const utils = await setup([onceRow()]);
    await editRow(utils, 'job-once');
    const { date, time } = onceInputs(utils.container);
    expect(date.value).toBe('2026-06-15');
    expect(time.value).toBe('18:00');
  });

  it('New job set to Once creates a job at the next full hour without touching the fields', async () => {
    const utils = await setup([]);
    await fireEvent.click(utils.getByText('New job'));
    await waitFor(() => expect(modal(utils.container)).toBeTruthy());
    await pickFrequency(utils.container, 'once');
    await fireEvent.input(utils.container.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'Do the thing' } });
    await fireEvent.click(utils.getByText('Create job'));
    await waitFor(() => expect(createScheduledJobMock).toHaveBeenCalled());
    expect(createScheduledJobMock.mock.calls[0][0].runAt).toBe('2026-12-12T15:00');
  });

  it('switching a daily job edit to Once saves at the next full hour without touching the fields', async () => {
    const utils = await setup([dailyRow()]);
    await editRow(utils, 'job-daily');
    await pickFrequency(utils.container, 'once');
    await fireEvent.click(utils.getByText('Save changes'));
    await waitFor(() => expect(updateScheduledJobMock).toHaveBeenCalled());
    expect(JSON.stringify(updateScheduledJobMock.mock.calls[0])).toContain('2026-12-12T15:00');
  });
});
