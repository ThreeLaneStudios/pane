/**
 * ScheduledPanel.headerCount.test.ts - #773, as #927 left it: the number beside the old "Jobs"
 * heading (Active plus Done) is gone, and each tab keeps its own count.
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

beforeEach(() => {
  listScheduledJobsMock.mockReset();
  getAgentsMock.mockReset().mockResolvedValue([]);
});

async function mountWith(rows: any[]) {
  listScheduledJobsMock.mockResolvedValue(rows);
  const utils = render(ScheduledPanel, {});
  await waitFor(() => expect(utils.container.querySelector('.sp-tabs')).toBeTruthy());
  return utils;
}

const tabCounts = (c: HTMLElement) => Array.from(c.querySelectorAll('.sp-tabs em')).map((e) => e.textContent?.trim());

describe('#773 - each tab keeps its own count, and there is no header total (#927)', () => {
  it('draws no heading number', async () => {
    const { container } = await mountWith([row({ id: 'a', status: 'pending' })]);
    expect(container.querySelector('[data-testid="jobs-count"]')).toBeNull();
  });

  it('does not count a deleted job that neither tab shows', async () => {
    const { container } = await mountWith([row({ id: 'a', status: 'pending' }), row({ id: 'b', status: 'cancelled' })]);
    expect(tabCounts(container)).toEqual(['1', '0']);
  });

  it('counts the deleted job on Done once "Show deleted" is on', async () => {
    const { container, getByText } = await mountWith([row({ id: 'a', status: 'pending' }), row({ id: 'b', status: 'cancelled' })]);
    await fireEvent.click(getByText(/^Done/));
    await fireEvent.click(container.querySelector('[data-testid="show-deleted-toggle"]') as HTMLInputElement);
    await waitFor(() => expect(tabCounts(container)).toEqual(['1', '1']));
  });
});
