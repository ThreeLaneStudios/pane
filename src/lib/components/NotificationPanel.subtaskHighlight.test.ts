/**
 * NotificationPanel.subtaskHighlight.test.ts: #919 (part of #799), spec
 * home-views.md §42.5 and note-components.md §31.2.2. A subtask notification
 * asks for the highlight, then opens the parent note. No timer, no window event.
 *
 * The handler is never awaited to the end: the old code waited on a timer, and
 * these tests must fail by assertion on it, not hang.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import NotificationPanel from './NotificationPanel.svelte';
import { pendingSubtaskHighlight, clearSubtaskHighlight } from '$lib/stores/pendingSubtaskHighlight';

const win = globalThis.window as any;
if (!win.document && typeof document !== 'undefined') win.document = document;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: any[]) => invokeMock(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
const nav = vi.hoisted(() => ({ calls: [] as any[], impl: null as null | (() => Promise<any>) }));
vi.mock('$lib/services/navigation', async (importOriginal) => {
  const { get: g } = await import('svelte/store');
  const { pendingSubtaskHighlight: store } = await import('$lib/stores/pendingSubtaskHighlight');
  return {
    ...((await importOriginal()) as object),
    navigateTo: vi.fn((dest: any) => {
      nav.calls.push({ dest, pending: g(store) });
      return nav.impl ? nav.impl() : Promise.resolve({});
    }),
  };
});

const notif = {
  id: 'n-1', type: 'reminder', title: 'Due', body: 'b', source: 'system', read: 0,
  created_at: '2026-12-18 12:00:00', target_kind: 'subtask', target_id: 'sub-1',
};

async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await tick();
}

function mockInvoke(parent: string | null) {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_notifications') return [notif];
    if (cmd === 'get_subtask_parent_note_id') return parent;
    return null;
  });
}

beforeEach(() => {
  nav.calls.length = 0;
  nav.impl = null;
  clearSubtaskHighlight();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearSubtaskHighlight();
});

describe('#919 NotificationPanel subtask routing', () => {
  it('29: requests the highlight, then navigates to note_editor with the parent id; fake timers are never advanced', async () => {
    vi.useFakeTimers();
    mockInvoke('parent-1');
    const dispatched: string[] = [];
    const orig = window.dispatchEvent?.bind(window);
    if (orig) window.dispatchEvent = ((e: Event) => { dispatched.push(e.type); return orig(e); }) as any;
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    void (component as any).handleRowClick(notif);
    await flush();
    expect(nav.calls).toHaveLength(1);
    expect(nav.calls[0].dest).toEqual({ view: 'note_editor', noteId: 'parent-1' });
    expect(nav.calls[0].pending).toEqual({ noteId: 'parent-1', subtaskId: 'sub-1' });
    expect(dispatched).not.toContain('pane-highlight-subtask');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('30: PIN: a missing parent note requests nothing and navigates nowhere', async () => {
    mockInvoke(null);
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    void (component as any).handleRowClick(notif);
    await flush();
    expect(nav.calls).toHaveLength(0);
    expect(get(pendingSubtaskHighlight)).toBeNull();
  });

  it('31: a rejected navigation clears the request (it was set when navigation started)', async () => {
    mockInvoke('parent-1');
    nav.impl = () => Promise.reject(new Error('nope'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    void (component as any).handleRowClick(notif);
    await flush();
    expect(nav.calls).toHaveLength(1);
    expect(nav.calls[0].pending).toEqual({ noteId: 'parent-1', subtaskId: 'sub-1' });
    expect(get(pendingSubtaskHighlight)).toBeNull();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
