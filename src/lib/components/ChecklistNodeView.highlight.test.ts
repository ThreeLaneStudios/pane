/**
 * ChecklistNodeView.highlight.test.ts: #919 (part of #799), spec home-views.md
 * §42.5 and note-components.md §31.2.2. A task-list item opened from a
 * notification is highlighted once its list has loaded, with no timer and no
 * window event, and scrolled into view.
 *
 * `scrollIntoView` does not exist in jsdom, so the tests define it and read
 * which row it was called on. `animationend` is fired by hand; that the real
 * engine fires it is proved in the c65 real-engine test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import ChecklistNodeView from './ChecklistNodeView.svelte';
import * as api from '$lib/api';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { requestSubtaskHighlight, clearSubtaskHighlight } from '$lib/stores/pendingSubtaskHighlight';

// Shims the mocked window lacks (see KanbanBoard.folderTabs.test.ts).
const win = globalThis.window as any;
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const NOTE = 'note-1';
const item = (id: string, text: string) => ({
  id, note_id: NOTE, text, done: false, sort_order: 0, due_date: null, created_at: '', updated_at: '',
}) as any;

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await tick();
}
const routed = (c: HTMLElement) => Array.from(c.querySelectorAll('.nb-row.is-routed'));
const rowOf = (c: HTMLElement, text: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('.nb-row')).find((r) => r.textContent?.includes(text));

let scrolled: Element[] = [];
beforeEach(() => {
  scrolled = [];
  (Element.prototype as any).scrollIntoView = function () { scrolled.push(this); };
  activeNote.set({ meta: { id: NOTE, project_id: 'p1' } } as any);
  canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p1', noteId: NOTE } } as any);
  clearSubtaskHighlight();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeNote.set(null);
  clearSubtaskHighlight();
});

describe('#919 ChecklistNodeView highlight', () => {
  it('20: request first, items arrive later: the row flashes after the load, not before', async () => {
    let release!: (v: any[]) => void;
    vi.spyOn(api, 'listChecklistItems').mockReturnValue(new Promise((r) => { release = r; }));
    requestSubtaskHighlight(NOTE, 's2');
    const { container } = render(ChecklistNodeView);
    await flush();
    expect(container.querySelector('.nb-row')).toBeNull();
    expect(routed(container)).toHaveLength(0);
    release([item('s1', 'First'), item('s2', 'Second')]);
    await flush();
    expect(routed(container)).toEqual([rowOf(container, 'Second')]);
  });

  it('21: items loaded, request set later (the note is already open): the row flashes at once and is scrolled into view', async () => {
    vi.spyOn(api, 'listChecklistItems').mockResolvedValue([item('s1', 'First'), item('s2', 'Second')]);
    const { container } = render(ChecklistNodeView);
    await flush();
    expect(routed(container)).toHaveLength(0);
    requestSubtaskHighlight(NOTE, 's1');
    await flush();
    expect(routed(container)).toEqual([rowOf(container, 'First')]);
    expect(scrolled).toEqual([rowOf(container, 'First')]);
  });

  it('22: a request for another note, or for an item not in the list, flashes nothing; the right request then flashes', async () => {
    vi.spyOn(api, 'listChecklistItems').mockResolvedValue([item('s1', 'First')]);
    const { container } = render(ChecklistNodeView);
    await flush();
    requestSubtaskHighlight('some-other-note', 's1');
    await flush();
    expect(routed(container)).toHaveLength(0);
    requestSubtaskHighlight(NOTE, 'not-in-the-list');
    await flush();
    expect(routed(container)).toHaveLength(0);
    expect(scrolled).toHaveLength(0);
    requestSubtaskHighlight(NOTE, 's1');
    await flush();
    expect(routed(container)).toHaveLength(1);
  });

  it('23: the same request is not flashed twice after a remount', async () => {
    vi.spyOn(api, 'listChecklistItems').mockResolvedValue([item('s1', 'First')]);
    requestSubtaskHighlight(NOTE, 's1');
    const first = render(ChecklistNodeView);
    await flush();
    expect(routed(first.container)).toHaveLength(1);
    first.unmount();
    const second = render(ChecklistNodeView);
    await flush();
    expect(second.container.querySelector('.nb-row')).toBeTruthy();
    expect(routed(second.container)).toHaveLength(0);
  });

  it('24: the flash class is removed by animationend, and no timer runs', async () => {
    vi.spyOn(api, 'listChecklistItems').mockResolvedValue([item('s1', 'First')]);
    vi.useFakeTimers();
    requestSubtaskHighlight(NOTE, 's1');
    const { container } = render(ChecklistNodeView);
    await flush();
    expect(routed(container)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await fireEvent(rowOf(container, 'First')!, new Event('animationend', { bubbles: true }));
    await flush();
    expect(routed(container)).toHaveLength(0);
  });

  it('25: no pane-highlight-subtask listener or dispatch remains in the three files', () => {
    for (const f of ['ChecklistNodeView.svelte', 'DueTodayNodeView.svelte', 'NotificationPanel.svelte']) {
      const src = readFileSync(resolve(__dirname, f), 'utf-8');
      expect(src.includes('pane-highlight-subtask'), f).toBe(false);
    }
    expect(readFileSync(resolve(__dirname, 'ChecklistNodeView.svelte'), 'utf-8')).toContain('pendingSubtaskHighlight');
  });

  it('25b: no timer in the highlight path of the three files (the stretch each one names)', () => {
    const stretch = (f: string, from: string, to: string) => {
      const src = readFileSync(resolve(__dirname, f), 'utf-8');
      const a = src.indexOf(from);
      const b = src.indexOf(to, a);
      expect(a, `${f} has "${from}"`).toBeGreaterThan(-1);
      expect(b, `${f} has "${to}" after it`).toBeGreaterThan(a);
      return src.slice(a, b);
    };
    const parts = [
      stretch('ChecklistNodeView.svelte', '// #919: the request comes from', 'function onRowAnimationEnd'),
      stretch('DueTodayNodeView.svelte', '// #919: the request comes from', 'function onRowAnimationEnd'),
      stretch('DueTodayNodeView.svelte', 'function handleRowClick', '// ── Date chip'),
      stretch('NotificationPanel.svelte', "notif.target_kind === 'subtask'", "notif.target_kind === 'session'"),
    ];
    for (const part of parts) {
      expect(part).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
    }
  });
});
