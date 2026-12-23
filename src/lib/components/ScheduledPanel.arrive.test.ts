/**
 * ScheduledPanel.arrive.test.ts: #1217, the row the Jobs page moves to (a notification, the receipt,
 * Back, or a row click) is scrolled into view and gets one light highlight, with no lasting fill. The
 * following itself is in `ScheduledPanel.followSession.test.ts`. That a real engine ends the animation,
 * and that Reduce Motion plays none, is in the c65 tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tick } from 'svelte';
import { render, waitFor, fireEvent } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';
import { activeChatThreadId } from '$lib/stores/app';

const win = globalThis.window as any;
win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
win.document ??= globalThis.document;

const { listeners, listJobs } = vi.hoisted(() => ({ listeners: new Map<string, () => void>(), listJobs: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: () => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock('$lib/services/navigation', () => ({ navigateTo: vi.fn() }));
vi.mock('$lib/api', () => ({ listScheduledJobs: listJobs, getAgents: async () => [] }));

const row = (over: Record<string, unknown>) => ({
  title: 'Morning brief', kind: 'recurring', cron: '0 7 * * *', run_at: null, agent: 'Agent', project: 'Home', project_id: 'workspace',
  next_run_at: '2099-01-01 07:00:00', status: 'pending', missed_count: 0, started_at: null, finished_at: null, last_error: null, needs_ok: false, ...over,
});
const ROWS = () => [
  row({ id: 'job-active', session_id: 'session-active' }),
  row({ id: 'job-done', session_id: 'session-done', status: 'done', next_run_at: null, finished_at: '2026-12-10 07:00:00' }),
];
const marked = (c: HTMLElement) => Array.from(c.querySelectorAll('[aria-current="true"]')).map((e) => e.getAttribute('data-job-id'));

beforeEach(() => { listJobs.mockReset().mockImplementation(async () => ROWS()); });
afterEach(() => activeChatThreadId.set(null as any));

/** #1217: the row the page moves to is scrolled into view and gets one light highlight, ended by `animationend`. */
describe('ScheduledPanel: one brief highlight on the row it moves to (#1217)', () => {
  const lit = (c: HTMLElement) => Array.from(c.querySelectorAll('.sc.arrived')).map((e) => e.getAttribute('data-job-id'));
  const rowEl = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-job-id="${id}"]`)!;
  const scrolled: (string | null)[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    (Element.prototype as any).scrollIntoView = function (this: Element) { scrolled.push(this.getAttribute('data-job-id')); };
  });
  afterEach(() => { delete (Element.prototype as any).scrollIntoView; });

  it('#1217 highlights and scrolls to the row, on the tab it is on, until its own animation ends; aria-current stays', async () => {
    activeChatThreadId.set('session-done');
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(lit(container)).toEqual(['job-done']));
    await waitFor(() => expect(scrolled).toEqual(['job-done']));
    // An animation inside the row is not the row's.
    await fireEvent(rowEl(container, 'job-done').querySelector('.sc-main')!, new Event('animationend', { bubbles: true }));
    expect(lit(container)).toEqual(['job-done']);
    await fireEvent(rowEl(container, 'job-done'), new Event('animationend', { bubbles: true }));
    expect(lit(container)).toEqual([]);
    expect(marked(container)).toEqual(['job-done']);
  });

  it('#1217 a refresh does not play it again, and neither does leaving the tab mid-way and coming back', async () => {
    activeChatThreadId.set('session-active');
    const { container, getByText } = render(ScheduledPanel, {});
    await waitFor(() => expect(lit(container)).toEqual(['job-active']));
    await fireEvent.click(getByText('Done').closest('span')!);
    await fireEvent.click(getByText('Active').closest('span')!);
    expect(lit(container)).toEqual([]);
    const calls = listJobs.mock.calls.length;
    listeners.get('pane-consent-changed')!();
    await waitFor(() => expect(listJobs.mock.calls.length).toBeGreaterThan(calls));
    await tick();
    expect(lit(container)).toEqual([]);
    expect(scrolled).toEqual(['job-active']);
  });
});
