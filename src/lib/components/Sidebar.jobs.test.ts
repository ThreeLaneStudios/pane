/**
 * Sidebar.jobs.test.ts: #928 (Part of #799), spec `docs/spec/home-views.md` §42.12. "Jobs" is in the
 * menu under Home, with the Active count, amber when one needs the user's OK.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { tick } from 'svelte';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import Sidebar from './Sidebar.svelte';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';

const win = globalThis.window as any;
win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
win.document ??= globalThis.document;

const row = (over: Record<string, unknown> = {}) =>
  ({ id: 'j', status: 'pending', needs_ok: false, missed_count: 0, last_error: null, ...over }) as any;

beforeEach(() => {
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(jobRows: any[]) {
  const list = vi.spyOn(api, 'listScheduledJobs').mockResolvedValue(jobRows);
  const utils = render(Sidebar, { props: {} });
  await waitFor(() => expect(list).toHaveBeenCalled());
  await tick();
  return utils;
}
const jobsButton = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('.nav-item[title="Jobs"]')!;
const badge = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-testid="jobs-badge"]');

describe('#928 Jobs in the left menu', () => {
  it('sits right after Home', async () => {
    const { container } = await mount([]);
    const titles = Array.from(container.querySelectorAll('.nav-section .nav-item')).map((b) => b.getAttribute('title'));
    expect(titles.slice(titles.indexOf('Home'), titles.indexOf('Home') + 2)).toEqual(['Home', 'Jobs']);
  });

  it('counts the Active tab, green when nothing waits', async () => {
    const { container } = await mount([row(), row({ id: 'p', status: 'paused' }), row({ id: 'd', status: 'done' })]);
    expect(badge(container)!.textContent?.trim()).toBe('2');
    expect(badge(container)!.getAttribute('aria-label')).toBe('2 active, 0 need your OK');
    expect(badge(container)!.classList.contains('jobs-badge--needs-ok')).toBe(false);
  });

  it('turns amber and says how many need your OK', async () => {
    const { container } = await mount([row(), row({ id: 'n', needs_ok: true }), row({ id: 'm' })]);
    expect(badge(container)!.getAttribute('aria-label')).toBe('3 active, 1 needs your OK');
    expect(badge(container)!.classList.contains('jobs-badge--needs-ok')).toBe(true);
  });

  /// #1219. Mutation: leave blocked jobs out of the amber number or its label, and this reddens.
  it('turns amber for a blocked job too, and says how many are blocked', async () => {
    const blocked = row({ id: 'b', status: 'done', waiting_on_you: true, blocked: true });
    const only = await mount([row(), blocked]);
    expect(badge(only.container)!.getAttribute('aria-label')).toBe('2 active, 0 need your OK, 1 blocked');
    expect(badge(only.container)!.classList.contains('jobs-badge--needs-ok')).toBe(true);
    only.unmount();
    const both = await mount([row(), row({ id: 'n', needs_ok: true }), blocked]);
    expect(badge(both.container)!.getAttribute('aria-label')).toBe('3 active, 1 needs your OK, 1 blocked');
  });

  /// #1219. Mutation: leave failed jobs out of the amber number or its label, and this reddens.
  it('turns amber for a failed job too, and says how many failed', async () => {
    const failed = row({ id: 'f', status: 'failed', waiting_on_you: true, failure: 'failed' });
    const only = await mount([row(), failed]);
    expect(badge(only.container)!.getAttribute('aria-label')).toBe('2 active, 0 need your OK, 1 failed');
    expect(badge(only.container)!.classList.contains('jobs-badge--needs-ok')).toBe(true);
    only.unmount();
    const all = await mount([row({ id: 'n', needs_ok: true }), row({ id: 'b', blocked: true }), row({ id: 'r', failure: 'limit' })]);
    expect(badge(all.container)!.getAttribute('aria-label')).toBe('3 active, 1 needs your OK, 1 blocked, 1 failed');
  });

  it('shows no number at zero', async () => {
    const { container } = await mount([row({ status: 'done' })]);
    expect(badge(container)).toBeNull();
  });

  it('opens Jobs from any page, and is marked active there', async () => {
    const go = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    canvasState.set({ view: 'settings', data: {}, context: {} } as any);
    const { container } = await mount([]);
    expect(jobsButton(container).classList.contains('active')).toBe(false);
    await fireEvent.click(jobsButton(container));
    expect(go).toHaveBeenCalledWith({ view: 'jobs' });
    canvasState.set({ view: 'jobs', data: {}, context: {} } as any);
    await tick();
    expect(jobsButton(container).classList.contains('active')).toBe(true);
  });
});
