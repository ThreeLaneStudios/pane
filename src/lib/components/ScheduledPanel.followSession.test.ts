/**
 * ScheduledPanel.followSession.test.ts: #939 Part 1.
 *
 * The panel follows the open chat session. Whenever `activeChatThreadId`
 * is a listed job's own session, the panel shows that job's tab and marks
 * the row (`aria-current`, teal outline and tint). It switches when the
 * open session changes or the row first appears, never on a refresh.
 * Same render and mock shape as `ScheduledPanel.needsOkPill.test.ts`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor, fireEvent } from '@testing-library/svelte/svelte5';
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

const { listenersByEvent, listenMock } = vi.hoisted(() => ({
  listenersByEvent: new Map<string, () => void>(),
  listenMock: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));
vi.mock('$lib/services/navigation', () => ({ navigateTo: vi.fn() }));

const { openSessionStore } = vi.hoisted(() => {
  const subscribers = new Set<(v: string | null) => void>();
  let value: string | null = null;
  return {
    openSessionStore: {
      subscribe(fn: (v: string | null) => void) {
        subscribers.add(fn);
        fn(value);
        return () => subscribers.delete(fn);
      },
      set(v: string | null) {
        value = v;
        subscribers.forEach((f) => f(v));
      },
    },
  };
});
vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: openSessionStore };
});

const { listScheduledJobsMock, getAgentsMock } = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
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
  runJobNow: vi.fn(),
}));

function row(overrides: Partial<any> = {}) {
  return {
    id: 'job-active',
    title: 'Morning brief',
    kind: 'recurring',
    agent: 'Agent',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'session-active',
    needs_ok: false,
    ...overrides,
  };
}
const doneRow = (overrides: Partial<any> = {}) =>
  row({
    id: 'job-done',
    title: 'A finished job',
    kind: 'once',
    status: 'done',
    next_run_at: null,
    finished_at: '2026-12-10 07:00:00',
    session_id: 'session-done',
    ...overrides,
  });

const ROWS = () => [row(), doneRow()];
const onTab = (c: HTMLElement) => (c.querySelector('.sp-tabs span.on')?.textContent ?? '').replace(/\s+/g, ' ').trim();
const marked = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('[data-testid="scheduled-row"][aria-current="true"]')).map((e) => e.getAttribute('data-job-id'));

beforeEach(() => {
  listenMock.mockReset();
  listenersByEvent.clear();
  listenMock.mockImplementation(async (name: string, handler: () => void) => {
    listenersByEvent.set(name, handler);
    return () => listenersByEvent.delete(name);
  });
  listScheduledJobsMock.mockReset().mockResolvedValue(ROWS());
  getAgentsMock.mockReset().mockResolvedValue([]);
  openSessionStore.set(null);
});

describe('ScheduledPanel: the panel follows the open session (#939)', () => {
  /// Mutation: never set the tab from the session and the panel stays on
  /// Active, so this reddens.
  it('shows the Done tab and marks the row when a done job\'s session is open', async () => {
    openSessionStore.set('session-done');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(onTab(container)).toMatch(/^Done/));
    await waitFor(() => expect(marked(container)).toEqual(['job-done']));
  });

  it('shows the Active tab and marks the row when an active job\'s session is open', async () => {
    openSessionStore.set('session-active');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(marked(container)).toEqual(['job-active']));
    expect(onTab(container)).toMatch(/^Active/);
  });

  /// A session that is no job's session leaves the tab alone and marks nothing.
  it('does nothing when no listed row has the open session', async () => {
    openSessionStore.set('some-chat');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('[data-testid="scheduled-row"]')).toBeTruthy());
    expect(onTab(container)).toMatch(/^Active/);
    expect(marked(container)).toEqual([]);
  });

  /// Mutation: follow only at mount and the later session change is missed.
  it('switches tab and moves the mark when the open session changes', async () => {
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('[data-testid="scheduled-row"]')).toBeTruthy());
    openSessionStore.set('session-done');
    await waitFor(() => expect(onTab(container)).toMatch(/^Done/));
    expect(marked(container)).toEqual(['job-done']);
    openSessionStore.set('session-active');
    await waitFor(() => expect(onTab(container)).toMatch(/^Active/));
    expect(marked(container)).toEqual(['job-active']);
  });

  it('clears the mark when the open session is no job\'s session', async () => {
    openSessionStore.set('session-active');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(marked(container)).toEqual(['job-active']));
    openSessionStore.set('some-chat');
    await waitFor(() => expect(marked(container)).toEqual([]));
  });

  /// Mutation: re-apply the follow on every refresh and the click on the
  /// other tab is undone, so this reddens.
  it('lets the user click the other tab, and a refresh does not undo it', async () => {
    openSessionStore.set('session-done');
    const { container, getByText } = render(ScheduledPanel, {});
    await waitFor(() => expect(onTab(container)).toMatch(/^Done/));
    await fireEvent.click(getByText('Active').closest('span')!);
    expect(onTab(container)).toMatch(/^Active/);
    const calls = listScheduledJobsMock.mock.calls.length;
    listScheduledJobsMock.mockResolvedValue(ROWS());
    listenersByEvent.get('pane-consent-changed')!();
    await waitFor(() => expect(listScheduledJobsMock.mock.calls.length).toBeGreaterThan(calls));
    await new Promise((r) => setTimeout(r, 0));
    expect(onTab(container)).toMatch(/^Active/);
  });

  /// The row is not in the first read (a job created a moment ago): the
  /// panel follows once the row first appears.
  it('follows when the row first appears in a later read', async () => {
    listScheduledJobsMock.mockResolvedValue([row()]);
    openSessionStore.set('session-done');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('[data-testid="scheduled-row"]')).toBeTruthy());
    expect(onTab(container)).toMatch(/^Active/);
    listScheduledJobsMock.mockResolvedValue(ROWS());
    listenersByEvent.get('pane-consent-changed')!();
    await waitFor(() => expect(onTab(container)).toMatch(/^Done/));
    expect(marked(container)).toEqual(['job-done']);
  });

  /// A finished job waiting on the user is on Active, so the panel shows Active.
  it('shows Active for a waiting job\'s session', async () => {
    listScheduledJobsMock.mockResolvedValue([doneRow({ needs_ok: true, waiting_on_you: true })]);
    openSessionStore.set('session-done');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(marked(container)).toEqual(['job-done']));
    expect(onTab(container)).toMatch(/^Active/);
  });

  /// A deleted job is hidden while "Show deleted" is off: nothing to follow.
  it('does nothing for a deleted job that "Show deleted" hides', async () => {
    listScheduledJobsMock.mockResolvedValue([row(), doneRow({ status: 'cancelled' })]);
    openSessionStore.set('session-done');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('[data-testid="scheduled-row"]')).toBeTruthy());
    expect(onTab(container)).toMatch(/^Active/);
    expect(marked(container)).toEqual([]);
  });
});
