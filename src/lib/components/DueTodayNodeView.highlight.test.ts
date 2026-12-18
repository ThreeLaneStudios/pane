/**
 * DueTodayNodeView.highlight.test.ts: #919 (part of #799), spec home-views.md
 * §42.5 and note-components.md §31.2.2. A click on a task-list row asks for the
 * highlight before it navigates; the block flashes only a row it holds, once its
 * list has loaded; the flash ends by `animationend`. No timer, no window event.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import DueTodayNodeView from './DueTodayNodeView.svelte';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import {
  pendingSubtaskHighlight,
  requestSubtaskHighlight,
  clearSubtaskHighlight,
} from '$lib/stores/pendingSubtaskHighlight';

const win = globalThis.window as any;
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: any[]) => invokeMock(...a) }));
const navCalls: Array<{ dest: any; pending: any }> = [];
vi.mock('$lib/services/navigation', async () => {
  const { get: g } = await import('svelte/store');
  const { pendingSubtaskHighlight: store } = await import('$lib/stores/pendingSubtaskHighlight');
  return {
    navigateTo: vi.fn(async (dest: any) => { navCalls.push({ dest, pending: g(store) }); return {}; }),
  };
});

const OPEN_NOTE = 'note-open';
const dueItem = (id: string, title: string, noteId: string, kind: 'task' | 'subtask' = 'subtask') => ({
  id, title, done: false, kind, project_name: 'P', parent_note_title: 'Parent', parent_note_id: noteId, note_id: noteId,
});
const ITEMS = [dueItem('s1', 'Mine one', OPEN_NOTE), dueItem('s9', 'Elsewhere', 'note-other')];

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await tick();
}
const routed = (c: HTMLElement) => Array.from(c.querySelectorAll('.nb-row.is-routed'));
const rowOf = (c: HTMLElement, text: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('.nb-row')).find((r) => r.textContent?.includes(text))!;

beforeEach(() => {
  navCalls.length = 0;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'get_due_today_items' ? ITEMS : null));
  (Element.prototype as any).scrollIntoView = function () {};
  activeNote.set({ meta: { id: OPEN_NOTE, project_id: 'p1' } } as any);
  canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p1', noteId: OPEN_NOTE } } as any);
  clearSubtaskHighlight();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeNote.set(null);
  clearSubtaskHighlight();
});

describe('#919 DueTodayNodeView highlight', () => {
  it('26: a click on a task-list row requests the highlight before navigating, with no timer and no window event', async () => {
    vi.useFakeTimers();
    const dispatched: string[] = [];
    const orig = window.dispatchEvent.bind(window);
    window.dispatchEvent = ((e: Event) => { dispatched.push(e.type); return orig(e); }) as any;
    const { container } = render(DueTodayNodeView, { date: '2026-12-18' });
    await flush();
    rowOf(container, 'Elsewhere').querySelector<HTMLElement>('.nb-rowbody')!.click();
    await flush();
    expect(navCalls).toHaveLength(1);
    expect(navCalls[0].dest).toEqual({ view: 'note_editor', noteId: 'note-other' });
    expect(navCalls[0].pending).toEqual({ noteId: 'note-other', subtaskId: 's9' });
    expect(dispatched.filter((t) => t === 'pane-highlight-subtask')).toEqual([]);
    // Timers were faked and never advanced: the request and the navigation did not wait on one.
  });

  it('26b: PIN: a task row (not a subtask) requests no highlight', async () => {
    invokeMock.mockImplementation(async (cmd: string) => (cmd === 'get_due_today_items' ? [dueItem('t1', 'A task', 'note-t', 'task')] : null));
    const { container } = render(DueTodayNodeView, { date: '2026-12-18' });
    await flush();
    await fireEvent.click(rowOf(container, 'A task').querySelector('.nb-rowbody')!);
    await flush();
    expect(navCalls).toHaveLength(1);
    expect(navCalls[0].pending).toBeNull();
  });

  it('27: the block flashes only a row it holds, for the open note, once its list has loaded', async () => {
    let release!: (v: any[]) => void;
    invokeMock.mockImplementation((cmd: string) => (cmd === 'get_due_today_items' ? new Promise((r) => { release = r; }) : Promise.resolve(null)));
    requestSubtaskHighlight(OPEN_NOTE, 's1');
    const { container } = render(DueTodayNodeView, { date: '2026-12-18' });
    await flush();
    expect(routed(container)).toHaveLength(0);
    release(ITEMS);
    await flush();
    expect(routed(container)).toEqual([rowOf(container, 'Mine one')]);
    // A request for an item the block does not hold, or for another note, flashes nothing.
    requestSubtaskHighlight(OPEN_NOTE, 'not-here');
    await flush();
    expect(get(pendingSubtaskHighlight)).not.toBeNull();
    requestSubtaskHighlight('note-other', 's9');
    await flush();
    expect(routed(container)).toEqual([rowOf(container, 'Mine one')]);
  });

  it('28: the flash ends by animationend, and no timer runs', async () => {
    vi.useFakeTimers();
    requestSubtaskHighlight(OPEN_NOTE, 's1');
    const { container } = render(DueTodayNodeView, { date: '2026-12-18' });
    await flush();
    expect(routed(container)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await fireEvent(rowOf(container, 'Mine one'), new Event('animationend', { bubbles: true }));
    await flush();
    expect(routed(container)).toHaveLength(0);
  });
});
