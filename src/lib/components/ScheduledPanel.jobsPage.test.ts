/**
 * ScheduledPanel.jobsPage.test.ts: #927 (Part of #799), spec `docs/spec/home-views.md` §42.12.
 * Jobs is a page on the Desk: its rows, "Review", the New job window that survives leaving, and the
 * line it shows when the chat has no room.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import ScheduledPanel from './ScheduledPanel.svelte';
import { openNewJob } from './scheduledPanel.testHelpers';
import { deskActions } from '$lib/stores/deskActions';
import { deskNotice, clearDeskNotice } from '$lib/stores/deskNotice';
import { chatNoRoom } from '$lib/stores/jobs';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const win = globalThis.window as any;
  win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
  win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
  win.document ??= globalThis.document;
});

const { listMock, switchMock, openMock, createMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  switchMock: vi.fn(),
  openMock: vi.fn(),
  createMock: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/services/openInChat', () => ({ openSessionInChat: openMock }));
vi.mock('$lib/services/jobSessionBack', () => ({ recordJobSessionEntry: vi.fn() }));
vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: writable(null) };
});
vi.mock('$lib/api', () => ({
  listScheduledJobs: listMock,
  getAgents: vi.fn().mockResolvedValue([{ id: 'a-1', name: 'Agent One' }]),
  switchSession: switchMock,
  createScheduledJob: createMock,
  updateScheduledJob: vi.fn(),
}));

const row = (over: Record<string, unknown> = {}) => ({
  id: 'j1', title: 'Morning brief', kind: 'recurring', agent: 'Agent One', agent_id: 'a-1', project: 'Home',
  project_id: 'workspace', next_run_at: '2026-12-22 07:00:00', status: 'pending', missed_count: 0, started_at: null,
  finished_at: null, last_error: null, session_id: 's1', brief: 'b', cron: '0 7 * * *', run_at: null, ...over,
});

beforeEach(() => {
  listMock.mockReset().mockResolvedValue([row()]);
  switchMock.mockReset().mockImplementation(async (id: string) => ({ id, project_id: 'workspace' }));
  openMock.mockReset();
  createMock.mockReset().mockResolvedValue({});
  chatNoRoom.set(false);
  clearDeskNotice();
});
afterEach(cleanup);

async function mount() {
  const utils = render(ScheduledPanel, {});
  await waitFor(() => expect(utils.container.querySelector('[data-testid="scheduled-row"]')).toBeTruthy());
  return utils;
}
const modal = () => document.querySelector('[data-testid="new-schedule-modal"]');
const nameField = () => modal()!.querySelector<HTMLInputElement>('input.inp')!;
const rows = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[data-testid="scheduled-row"]'));

describe('#927 the Jobs page', () => {
  it('draws no header of its own and registers "New job" in the band while it is up', async () => {
    const { container, unmount } = await mount();
    expect(container.querySelector('.sp-head')).toBeNull();
    expect(get(deskActions)?.handlers.pageAction).toMatchObject({ label: 'New job', kind: 'outline' });
    unmount();
    expect(get(deskActions)).toBeNull();
  });

  it('a row reads project, agent, and schedule, in the form\'s own frequency names', async () => {
    listMock.mockResolvedValue([
      row(),
      row({ id: 'w', cron: '30 9 * * 1' }),
      row({ id: 'h', cron: '0 */4 * * *' }),
      row({ id: 'x', cron: '*/5 * * * *' }),
    ]);
    const { container } = await mount();
    const meta = (id: string) => container.querySelector(`[data-job-id="${id}"] .sc-m`)!.textContent!.replace(/\s+/g, ' ').trim();
    expect(meta('j1')).toBe('Home · Agent One · Daily at 07:00');
    expect(meta('w')).toBe('Home · Agent One · Weekly (Monday) at 09:30');
    expect(meta('h')).toBe('Home · Agent One · Every 4 hours');
    expect(meta('x')).toBe('Home · Agent One');
  });

  it('puts a job that needs your OK first, with "Review" that only opens its chat', async () => {
    listMock.mockResolvedValue([row(), row({ id: 'n', title: 'Funnel', session_id: 's-n', needs_ok: true, next_run_at: '2026-12-30 07:00:00' })]);
    const { container } = await mount();
    expect(rows(container).map((r) => r.dataset.jobId)).toEqual(['n', 'j1']);
    const review = rows(container)[0].querySelector<HTMLButtonElement>('button.review')!;
    expect(review.textContent?.trim()).toBe('Review');
    expect(rows(container)[0].textContent).not.toContain('Open session');
    expect(rows(container)[1].textContent).toContain('Open session');
    await fireEvent.click(review);
    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    expect(switchMock).toHaveBeenCalledWith('s-n');
    expect(switchMock).toHaveBeenCalledTimes(1);
  });

  it('says so on the Desk when the chat has no room, and says nothing when it has', async () => {
    const { container } = await mount();
    await fireEvent.click(rows(container)[0]);
    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    expect(get(deskNotice)).toBeNull();
    chatNoRoom.set(true);
    await fireEvent.click(rows(container)[0]);
    expect(get(deskNotice)).toEqual({
      message: 'Not enough room for the chat. Unpin the menu or make the window wider.',
      view: 'jobs',
    });
  });

  it('keeps a half-filled form when the Desk moves, and reopens it on return', async () => {
    const first = await mount();
    await openNewJob();
    await fireEvent.input(nameField(), { target: { value: 'Half typed' } });
    first.unmount();
    expect(modal()).toBeNull();
    await mount();
    expect(nameField().value).toBe('Half typed');
  });

  for (const [how, close] of [
    ['Cancel', () => fireEvent.click(Array.from(modal()!.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!)],
    ['the X', () => fireEvent.click(modal()!.querySelector('[aria-label="Close"]')!)],
    ['Escape', () => fireEvent.keyDown(nameField(), { key: 'Escape' })],
  ] as const) {
    it(`${how} clears the form, so returning opens nothing`, async () => {
      const first = await mount();
      await openNewJob();
      await close();
      expect(modal()).toBeNull();
      first.unmount();
      await mount();
      expect(modal()).toBeNull();
    });
  }

  it('a save that finishes after the Desk moved leaves no form behind', async () => {
    let finish!: () => void;
    createMock.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const first = await mount();
    await openNewJob();
    await fireEvent.input(modal()!.querySelector('textarea')!, { target: { value: 'do it' } });
    await fireEvent.click(Array.from(modal()!.querySelectorAll('button')).find((b) => b.textContent === 'Create job')!);
    first.unmount();
    finish();
    await new Promise((r) => setTimeout(r, 0));
    await mount();
    expect(modal()).toBeNull();
  });
});
