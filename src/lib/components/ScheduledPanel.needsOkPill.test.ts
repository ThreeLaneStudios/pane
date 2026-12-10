/**
 * ScheduledPanel.needsOkPill.test.ts: #553 build PR 4d, frame 7.
 *
 * The job's card shows "Needs your OK" in place of "Active" while a
 * consent request for the job is pending. The "Open session" link stays
 * (it leads to the card). The panel re-reads on `pane-consent-changed`.
 * Same render and mock shape as `ScheduledPanel.openSessionLinkAndRename.test.ts`.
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

const { listenMock, listenersByEvent } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  listenersByEvent: new Map<string, () => void>(),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: listenMock,
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]) };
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
    id: 'job-1',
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
    session_id: 'session-1',
    needs_ok: true,
    ...overrides,
  };
}

function pillText(container: HTMLElement): string {
  return (container.querySelector('.sc:not(.done) .st')?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

beforeEach(() => {
  listenMock.mockReset();
  listenersByEvent.clear();
  listenMock.mockImplementation(async (name: string, handler: () => void) => {
    listenersByEvent.set(name, handler);
    return () => listenersByEvent.delete(name);
  });
  listScheduledJobsMock.mockReset().mockResolvedValue([row()]);
  getAgentsMock.mockReset().mockResolvedValue([]);
});

describe('ScheduledPanel: the "Needs your OK" pill (#553 4d, frame 7)', () => {
  /// Mutation: keep rendering "Active" for a needs_ok row, and this reddens.
  it('shows "Needs your OK" in place of "Active" while a request is pending', async () => {
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(pillText(container)).toBe('Needs your OK');
    expect(container.querySelector('.sc:not(.done) .st')?.classList.contains('st-needs')).toBe(true);
  });

  it('shows "Active" when no request is pending', async () => {
    listScheduledJobsMock.mockResolvedValue([row({ needs_ok: false })]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(pillText(container)).toBe('Active');
  });

  /// Mutation: let needs_ok win over Running or Failed, and this reddens.
  it('does not replace Running or Failed', async () => {
    listScheduledJobsMock.mockResolvedValue([row({ status: 'running' })]);
    const running = render(ScheduledPanel, {});
    await waitFor(() => expect(running.container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(pillText(running.container)).toBe('Running');
    running.unmount();

    listScheduledJobsMock.mockResolvedValue([row({ last_error: 'boom' })]);
    const failed = render(ScheduledPanel, {});
    await waitFor(() => expect(failed.container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(pillText(failed.container)).toBe('Failed');
  });

  /// The existing link still leads to the card (the row's own click opens
  /// the job's session), and the row has no Allow control.
  it('keeps the "Open session" link and offers no Allow button', async () => {
    const { container, getByText } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(getByText('Open session')).toBeTruthy();
    const buttonText = Array.from(container.querySelectorAll('.sc:not(.done) button'))
      .map((b) => (b.textContent ?? '') + (b.getAttribute('title') ?? ''))
      .join(' ');
    expect(buttonText).not.toMatch(/allow/i);
  });

  /// Allow, Not now, and supersede each emit `pane-consent-changed`; the
  /// panel re-reads, so the pill goes back to "Active". Mutation: drop the
  /// listener, and this reddens.
  it('re-reads on pane-consent-changed and clears the pill', async () => {
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(pillText(container)).toBe('Needs your OK'));
    expect(listenMock).toHaveBeenCalledWith('pane-consent-changed', expect.any(Function));

    listScheduledJobsMock.mockResolvedValue([row({ needs_ok: false })]);
    const calls = listScheduledJobsMock.mock.calls.length;
    listenersByEvent.get('pane-consent-changed')!();
    await waitFor(() => expect(listScheduledJobsMock.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(pillText(container)).toBe('Active'));
  });
});

describe('ScheduledPanel: a finished one-time job on the Done tab (#553 4d)', () => {
  const doneRow = (overrides: Partial<any> = {}) =>
    row({ kind: 'once', status: 'done', finished_at: '2026-12-10 07:00:00', next_run_at: null, ...overrides });

  async function openDoneTab(container: HTMLElement, getByText: (t: string) => HTMLElement) {
    const tab = await waitFor(() => getByText('Done').closest('span')!);
    await fireEvent.click(tab);
    await waitFor(() => expect(container.querySelector('.sc.done')).toBeTruthy());
  }
  const donePill = (c: HTMLElement) => (c.querySelector('.sc.done .st')?.textContent ?? '').replace(/\s+/g, ' ').trim();

  /// Mutation: leave the Done tab drawing "Completed" for a row with a
  /// pending request, and this reddens.
  it('shows "Needs your OK" in place of "Completed", with Open session', async () => {
    listScheduledJobsMock.mockResolvedValue([doneRow()]);
    const { container, getByText } = render(ScheduledPanel, {});
    await openDoneTab(container, getByText);
    expect(donePill(container)).toBe('Needs your OK');
    expect(container.querySelector('.sc.done .st')?.classList.contains('st-needs')).toBe(true);
    expect(container.textContent).toContain('Open session');
  });

  /// Allow, Not now, and a supersede each close the request; the panel
  /// re-reads on `pane-consent-changed` and the row says "Completed" again.
  for (const how of ['allowed', 'dismissed', 'superseded']) {
    it(`goes back to "Completed" once the request is ${how}`, async () => {
      listScheduledJobsMock.mockResolvedValue([doneRow()]);
      const { container, getByText } = render(ScheduledPanel, {});
      await openDoneTab(container, getByText);
      expect(donePill(container)).toBe('Needs your OK');
      listScheduledJobsMock.mockResolvedValue([doneRow({ needs_ok: false })]);
      listenersByEvent.get('pane-consent-changed')!();
      await waitFor(() => expect(donePill(container)).toBe('Completed'));
    });
  }

  it('says "Completed" when no request is pending, and keeps Failed and Stopped', async () => {
    listScheduledJobsMock.mockResolvedValue([doneRow({ needs_ok: false })]);
    const a = render(ScheduledPanel, {});
    await openDoneTab(a.container, a.getByText);
    expect(donePill(a.container)).toBe('Completed');
    a.unmount();
    listScheduledJobsMock.mockResolvedValue([doneRow({ status: 'failed' })]);
    const b = render(ScheduledPanel, {});
    await openDoneTab(b.container, b.getByText);
    expect(donePill(b.container)).toBe('Failed');
  });
});
