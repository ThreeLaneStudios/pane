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
  return { projects: writable([]), activeChatThreadId: writable(null) };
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

  const activeRowEl = async (c: HTMLElement) =>
    waitFor(() => {
      const el = c.querySelector('[data-job-id="job-1"]') as HTMLElement;
      expect(el).toBeTruthy();
      return el;
    });

  /// #1200. Mutation: let Running or Failed win over the request, and the pill reddens; drop the
  /// stripe's own state and `k-run` or `k-fail` reddens.
  it('#1200: replaces Running and Failed with Review, and keeps their stripes', async () => {
    for (const [over, stripe] of [[{ status: 'running' }, 'k-run'], [{ last_error: 'boom' }, 'k-fail']] as const) {
      listScheduledJobsMock.mockResolvedValue([row(over)]);
      const view = render(ScheduledPanel, {});
      const el = await activeRowEl(view.container);
      expect(pillText(view.container), stripe).toBe('Needs your OK');
      expect(el.querySelector('.st')?.classList.contains('st-needs'), stripe).toBe(true);
      expect(el.querySelector('button.review'), stripe).not.toBeNull();
      expect(el.textContent, stripe).not.toContain('Open session');
      expect([el.classList.contains(stripe), el.classList.contains('k-needs')], stripe).toEqual([true, true]);
      view.unmount();
    }
  });

  for (const kind of ['once', 'recurring', 'heartbeat', 'spawn', 'wake']) {
    it(`#1200: a running ${kind} job with a request shows "Needs your OK", Review, and its running stripe`, async () => {
      listScheduledJobsMock.mockResolvedValue([row({ kind, status: 'running' })]);
      const { container } = render(ScheduledPanel, {});
      const el = await activeRowEl(container);
      expect(pillText(container)).toBe('Needs your OK');
      expect(el.querySelector('button.review')).not.toBeNull();
      expect(el.classList.contains('k-run')).toBe(true);
    });
  }

  /// #1200: the pill, the sort, and Queued follow the request; the stripe or dim follows the job.
  for (const [name, over, mark] of [
    ['paused', { status: 'paused' }, 'k-pause'],
    ['missed and held by the limit', { missed_count: 2, queued: true, next_run_at: '2020-01-01 00:00:00' }, 'k-miss'],
  ] as const) {
    it(`#1200: a ${name} job with a request sorts first, keeps ${mark}, and is not "Queued"`, async () => {
      listScheduledJobsMock.mockResolvedValue([
        row({ id: 'job-2', needs_ok: false, last_error: 'boom', session_id: 'session-2' }),
        row(over),
      ]);
      const { container } = render(ScheduledPanel, {});
      const el = await activeRowEl(container);
      expect(container.querySelector('.sc:not(.done)')).toBe(el);
      expect(el.querySelector('.st')?.textContent?.trim()).toBe('Needs your OK');
      expect(el.querySelector('button.review')).not.toBeNull();
      expect(el.classList.contains(mark)).toBe(true);
      expect(el.textContent).not.toContain('Queued');
      expect(el.querySelector('[data-testid="queued-note"]')).toBeNull();
    });
  }

  /// The existing link still leads to the card (the row's own click opens
  /// the job's session), and the row has no Allow control.
  it('offers "Review" in place of "Open session", and no Allow button', async () => {
    const { container, getByText } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('.sc:not(.done)')).toBeTruthy());
    expect(getByText('Review')).toBeTruthy();
    expect(container.textContent).not.toContain('Open session');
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
  it('shows "Needs your OK" in place of "Completed", with Review', async () => {
    listScheduledJobsMock.mockResolvedValue([doneRow()]);
    const { container, getByText } = render(ScheduledPanel, {});
    await openDoneTab(container, getByText);
    expect(donePill(container)).toBe('Needs your OK');
    expect(container.querySelector('.sc.done .st')?.classList.contains('st-needs')).toBe(true);
    expect(container.textContent).toContain('Review');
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

  /// #1200. Mutation: keep `st-fail` or `st-del` on a row with a request, and the red rule paints the pill.
  for (const status of ['failed', 'stopped', 'cancelled'] as const) {
    it(`#1200: a ${status} row with a request shows "Needs your OK" in the warning class only, with Review`, async () => {
      listScheduledJobsMock.mockResolvedValue([doneRow({ status })]);
      const { container, getByText, queryByTestId } = render(ScheduledPanel, {});
      const tab = await waitFor(() => getByText('Done').closest('span')!);
      await fireEvent.click(tab);
      if (status === 'cancelled') await fireEvent.click(await waitFor(() => queryByTestId('show-deleted-toggle')!));
      await waitFor(() => expect(container.querySelector('.sc.done')).toBeTruthy());
      expect(donePill(container)).toBe('Needs your OK');
      const cls = container.querySelector('.sc.done .st')!.classList;
      expect([cls.contains('st-needs'), cls.contains('st-fail'), cls.contains('st-del'), cls.contains('st-done')]).toEqual([true, false, false, false]);
      expect(container.querySelector('.sc.done button.review')).not.toBeNull();
    });
  }

  it('says "Completed" when no request is pending, and keeps Failed and Stopped', async () => {
    listScheduledJobsMock.mockResolvedValue([doneRow({ needs_ok: false })]);
    const a = render(ScheduledPanel, {});
    await openDoneTab(a.container, a.getByText);
    expect(donePill(a.container)).toBe('Completed');
    a.unmount();
    listScheduledJobsMock.mockResolvedValue([doneRow({ status: 'failed', needs_ok: false })]);
    const b = render(ScheduledPanel, {});
    await openDoneTab(b.container, b.getByText);
    expect(donePill(b.container)).toBe('Failed');
  });
});

describe('ScheduledPanel: a finished one-time job waiting on the user (#939)', () => {
  const waitingRow = (overrides: Partial<any> = {}) =>
    row({
      kind: 'once',
      status: 'done',
      finished_at: '2026-12-10 07:00:00',
      next_run_at: null,
      needs_ok: true,
      waiting_on_you: true,
      ...overrides,
    });
  const tabLabels = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('.sp-tabs span')).map((t) => (t.textContent ?? '').replace(/\s+/g, ' ').trim());
  const rowEl = (c: HTMLElement) => c.querySelector('[data-testid="scheduled-row"]') as HTMLElement | null;

  /// Mutation: ignore `waiting_on_you` in the partition and the row is on
  /// the Done tab, so the Active tab is empty and this reddens.
  it('lists the row under Active with the "Needs your OK" pill, and counts it there', async () => {
    listScheduledJobsMock.mockResolvedValue([waitingRow()]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(rowEl(container)).toBeTruthy());
    expect(tabLabels(container)).toEqual(['Active1', 'Done0']);
    expect(rowEl(container)!.querySelector('.st')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Needs your OK');
    expect(rowEl(container)!.querySelector('.st')?.classList.contains('st-needs')).toBe(true);
  });

  /// Mutation: give the row the Active row's body and "Next" appears, or
  /// "Ended" is lost, so this reddens.
  it('uses the Done row body: Ended and Review, no Next or Last', async () => {
    listScheduledJobsMock.mockResolvedValue([waitingRow()]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(rowEl(container)).toBeTruthy());
    const text = rowEl(container)!.textContent ?? '';
    expect(text).toContain('Ended');
    expect(text).toContain('Review');
    expect(text).not.toContain('Next');
    expect(text).not.toContain('Last');
  });

  /// Mutation: draw the Active row's buttons on a waiting row and Run now,
  /// Pause, or Edit appears, so this reddens. Delete stays.
  it('has Delete and no Run now, Pause, or Edit button', async () => {
    listScheduledJobsMock.mockResolvedValue([waitingRow()]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(rowEl(container)).toBeTruthy());
    const titles = Array.from(rowEl(container)!.querySelectorAll('button')).map((b) => b.getAttribute('title') ?? '');
    expect(titles.some((t) => /^Delete/.test(t))).toBe(true);
    expect(titles.some((t) => /Run now|Pause|Resume|Edit|Stop/.test(t))).toBe(false);
    expect(rowEl(container)!.querySelector('[data-testid="edit-btn"]')).toBeNull();
    expect(rowEl(container)!.querySelector('[data-testid="pause-resume-btn"]')).toBeNull();
  });

  /// A delete-only request never makes a job wait: the row stays on Done.
  it('keeps a delete-only one-time job on the Done tab', async () => {
    listScheduledJobsMock.mockResolvedValue([waitingRow({ waiting_on_you: false })]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(tabLabels(container)).toEqual(['Active0', 'Done1']));
    expect(container.querySelector('.sp-list [data-testid="scheduled-row"]')).toBeNull();
  });

  /// Answering the request clears `waiting_on_you`; the panel re-reads and
  /// the row leaves Active for Done.
  it('moves to Done once the request is answered', async () => {
    listScheduledJobsMock.mockResolvedValue([waitingRow()]);
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(tabLabels(container)).toEqual(['Active1', 'Done0']));
    listScheduledJobsMock.mockResolvedValue([waitingRow({ needs_ok: false, waiting_on_you: false })]);
    listenersByEvent.get('pane-consent-changed')!();
    await waitFor(() => expect(tabLabels(container)).toEqual(['Active0', 'Done1']));
  });
});

/// #1184: a background helper or wake-up job is listed only while it waits for the user's OK. It
/// reads "Needs your OK" with Review, and has no Run now (there is nothing to run again).
describe('ScheduledPanel: a waiting helper or wake-up job (#1184)', () => {
  for (const kind of ['spawn', 'wake']) {
    it(`a ${kind} row shows "Needs your OK" and Review, and no Run now`, async () => {
      listScheduledJobsMock.mockResolvedValue([row({ kind, status: 'running' }), row({ id: 'job-2', kind, session_id: 'session-2' })]);
      const { container } = render(ScheduledPanel, {});
      await waitFor(() => expect(container.querySelectorAll('.sc:not(.done)')).toHaveLength(2));
      const running = container.querySelector('[data-job-id="job-1"]') as HTMLElement;
      expect(running.querySelector('.st')?.textContent?.trim()).toBe('Needs your OK');
      expect(running.querySelector('button.review')).not.toBeNull();
      const pending = container.querySelector('[data-job-id="job-2"]') as HTMLElement;
      expect(pending.querySelector('.st')?.textContent?.trim()).toBe('Needs your OK');
      expect(pending.querySelector('button.review')).not.toBeNull();
      expect(container.querySelectorAll('[title="Run now"]')).toHaveLength(0);
      expect(pending.querySelector('[data-testid="pause-resume-btn"]')).not.toBeNull();
      expect(pending.querySelector('[data-testid="delete-btn"]')).not.toBeNull();
    });
  }

  it('an ordinary job waiting for the OK keeps Run now', async () => {
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(container.querySelector('[title="Run now"]')).not.toBeNull());
  });
});
