/**
 * Sidebar.notificationClose.test.ts: #1217, the left menu closes with the notification box.
 *
 * The box is inside the menu, so when it goes away under the pointer the menu may get no
 * "leave" and stayed open over the chat. That the pointer really gets no "leave" is the
 * engine's part and is in the c65 real-engine tests; here no `mouseleave` is sent at all.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { tick } from 'svelte';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import Sidebar from './Sidebar.svelte';
import * as api from '$lib/api';
import { sidebarMenuOpen } from '$lib/stores/app';

const win = globalThis.window as any;
win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
win.document ??= globalThis.document;

const BELL = {
  id: 'n1', type: 'connection_consent', title: 'Morning brief needs your OK', body: 'Allow background actions on Linear',
  source: 'system', read: 0, created_at: '2026-12-22 12:00:00', target_kind: 'session', target_id: 's-job',
};
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    if (cmd === 'get_notifications') return [BELL];
    if (cmd === 'get_unread_count') return 1;
    if (cmd === 'switch_session') return { id: 's-job', project_id: 'workspace', origin: 'schedule' };
    return null;
  },
}));
vi.mock('$lib/services/openInChat', () => ({ openSessionInChat: async () => {} }));
vi.mock('$lib/services/navigation', () => ({ navigateTo: async () => {} }));

beforeEach(() => {
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([]);
  vi.spyOn(api, 'listScheduledJobs').mockResolvedValue([]);
  sidebarMenuOpen.set(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sidebarMenuOpen.set(false);
});

/** The menu, hovered, with the notification box open and its one bell listed. */
async function openBox() {
  const { container } = render(Sidebar, { props: {} });
  const menu = container.querySelector<HTMLElement>('[data-testid="sidebar"]')!;
  const bell = container.querySelector<HTMLElement>('.nav-item[title="Notifications"]')!;
  await fireEvent.mouseEnter(menu);
  await fireEvent.click(bell);
  await waitFor(() => expect(container.querySelector('.nt-row')).toBeTruthy());
  const isOpen = () => menu.classList.contains('expanded');
  expect(isOpen(), 'the menu is open with the box').toBe(true);
  return { container, menu, bell, isOpen, boxGone: () => waitFor(() => expect(container.querySelector('.nt-panel')).toBeNull()) };
}

describe('#1217 the menu closes after a notification click and after a click outside, a pinned menu stays, and the next hover opens it', () => {
  const CLOSERS = { 'a notification click': '.nt-row', 'a click outside': '.panel-overlay' };

  for (const [name, selector] of Object.entries(CLOSERS)) {
    it(`#1217 closes after ${name}, and the next hover opens it`, async () => {
      const m = await openBox();
      await fireEvent.click(m.container.querySelector(selector)!);
      await m.boxGone();
      expect(m.isOpen(), 'the menu closed with the box').toBe(false);
      await fireEvent.mouseEnter(m.menu);
      expect(m.isOpen(), 'the next hover opens it').toBe(true);
    });

    it(`#1217 a pinned menu stays open after ${name}`, async () => {
      sidebarMenuOpen.set(true);
      const m = await openBox();
      await fireEvent.click(m.container.querySelector(selector)!);
      await m.boxGone();
      expect(m.isOpen()).toBe(true);
    });
  }

  it('#1217 closing the box with the bell button leaves the hovered menu open', async () => {
    const m = await openBox();
    await fireEvent.click(m.bell);
    await m.boxGone();
    await tick();
    expect(m.isOpen()).toBe(true);
  });
});
