/**
 * ScheduledPanel.onceDateTime.test.ts - #807. The "Once" frequency takes a
 * date field and a separate typed time field (the same time field Daily
 * uses), and the create call still receives `runAt` as local
 * `YYYY-MM-DDTHH:MM`.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';
import { openNewJob } from './scheduledPanel.testHelpers';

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

function row(overrides: Partial<any> = {}) {
  return {
    id: 'job-1',
    title: 'A job',
    kind: 'once',
    agent: 'Brit Freed',
    agent_id: 'agent-brit',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: '2026-12-20 14:30:00',
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'session-1',
    brief: 'brief',
    cron: null,
    run_at: '2026-12-20 14:30:00',
    ...overrides,
  };
}

const { listScheduledJobsMock, getAgentsMock, createScheduledJobMock } = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
  getAgentsMock: vi.fn(),
  createScheduledJobMock: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: listScheduledJobsMock,
  waitForRunningJobToStop: vi.fn().mockResolvedValue(undefined),
  pauseScheduledJob: vi.fn().mockResolvedValue(undefined),
  resumeScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteScheduledJob: vi.fn().mockResolvedValue(undefined),
  getAgents: getAgentsMock,
  createScheduledJob: createScheduledJobMock,
  updateScheduledJob: vi.fn(),
  runJobNow: vi.fn(),
}));

// #846: pin the clock (Date only). 2026-12-12 14:20 UTC.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-12T14:20:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  listScheduledJobsMock.mockReset().mockResolvedValue([]);
  getAgentsMock.mockReset().mockResolvedValue([{ id: 'agent-brit', name: 'Brit Freed' }]);
  createScheduledJobMock.mockReset().mockResolvedValue({ job_id: 'j', next_run_at: '2026-12-20 14:30:00' });
});

async function openOnceForm() {
  const utils = render(ScheduledPanel, { props: { editDatetimeTz: 'UTC' } });
  await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
  await openNewJob();
  await waitFor(() => expect(utils.container.querySelector('[data-testid="new-schedule-modal"]')).toBeTruthy());
  const sel = utils.container.querySelector('[data-testid="frequency-select"]') as HTMLSelectElement;
  await fireEvent.change(sel, { target: { value: 'once' } });
  const ta = utils.container.querySelector('textarea') as HTMLTextAreaElement;
  await fireEvent.input(ta, { target: { value: 'Do the thing' } });
  return utils;
}

describe('#807 - Once takes a date field and a time field', () => {
  it('shows one date input, one time input, and no datetime-local input', async () => {
    const { container } = await openOnceForm();
    expect(container.querySelectorAll('.when input[type="date"]').length).toBe(1);
    expect(container.querySelectorAll('.when input[type="time"]').length).toBe(1);
    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect((container.querySelector('.when input[type="time"]') as HTMLInputElement).value).toBe('15:00');
  });

  it('sends runAt as local YYYY-MM-DDTHH:MM from the two fields', async () => {
    const { container, getByText } = await openOnceForm();
    await fireEvent.input(container.querySelector('.when input[type="date"]') as HTMLInputElement, { target: { value: '2026-12-20' } });
    await fireEvent.input(container.querySelector('.when input[type="time"]') as HTMLInputElement, { target: { value: '14:30' } });
    await fireEvent.click(getByText('Create job'));
    await waitFor(() => expect(createScheduledJobMock).toHaveBeenCalled());
    expect(createScheduledJobMock.mock.calls[0][0].runAt).toBe('2026-12-20T14:30');
  });

  it('asks for a date and time when only the date is filled, and does not create', async () => {
    const { container, getByText } = await openOnceForm();
    await fireEvent.input(container.querySelector('.when input[type="date"]') as HTMLInputElement, { target: { value: '2026-12-20' } });
    // #846: the time now starts filled, so clear it to leave only the date.
    await fireEvent.input(container.querySelector('.when input[type="time"]') as HTMLInputElement, { target: { value: '' } });
    await fireEvent.click(getByText('Create job'));
    await waitFor(() => expect(getByText('Pick a date and time.')).toBeTruthy());
    expect(createScheduledJobMock).not.toHaveBeenCalled();
  });

  it('creates at the next full hour when Create is pressed without touching the fields (#846)', async () => {
    const { getByText } = await openOnceForm();
    await fireEvent.click(getByText('Create job'));
    await waitFor(() => expect(createScheduledJobMock).toHaveBeenCalled());
    expect(createScheduledJobMock.mock.calls[0][0].runAt).toBe('2026-12-12T15:00');
  });
});
