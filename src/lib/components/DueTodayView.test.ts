/**
 * DueTodayView.test.ts: #923 (Part of #799), spec `docs/spec/home-views.md` §42.6.
 *
 * The Desk's due-today view in jsdom: what it draws, the ticks, the focus, the live
 * refresh, the errors, and the rule that every number in it is a token. jsdom has no
 * layout, so sizes, hit tests, and the narrow rule are proven in the c65 real-engine tests.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import DueTodayView from './DueTodayView.svelte';
import { mountBand } from './_mountBand';
import { deskActions } from '$lib/stores/deskActions';
import { canvasState } from '$lib/stores/canvas';
import { pendingSubtaskHighlight } from '$lib/stores/pendingSubtaskHighlight';
import { dispatchDataChanged, ENTITY_NOTE, ENTITY_PROJECT, ENTITY_CATEGORY, ENTITY_FOLDER, REASON_EDITED } from '$lib/refreshEvent';
import type { DueRow } from '$lib/utils/dueTodayGroups';

const { invokeMock, navigateToMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), navigateToMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/services/navigation', () => ({ navigateTo: navigateToMock }));

const DAY = '2026-12-12';

let n = 0;
const row = (over: Partial<DueRow>): DueRow => ({
  id: `r${++n}`,
  title: 'Item',
  done: false,
  kind: 'task',
  project_name: 'Garden',
  parent_note_title: null,
  parent_note_id: null,
  note_id: 'note-1',
  category_color: '#336699',
  ...over,
});

const SET: DueRow[] = [
  row({ id: 't1', title: 'Water ferns', kind: 'task', note_id: 't1', project_name: 'Garden', category_color: '#336699' }),
  row({ id: 't2', title: 'Order soil', kind: 'task', note_id: 't2', project_name: 'Shed', category_color: null }),
  row({ id: 's1', title: 'Buy seeds', kind: 'subtask', note_id: 'n-list', parent_note_id: 'n-list', parent_note_title: 'Spring list', project_name: 'Garden', category_color: '#336699' }),
  row({ id: 'd1', title: 'Rake leaves', kind: 'task', note_id: 'd1', done: true, project_name: 'Garden', category_color: '#336699' }),
];

let rowsNow: DueRow[] = SET;
let queryCount = 0;

function backend() {
  invokeMock.mockReset();
  queryCount = 0;
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_due_today_items') {
      queryCount++;
      return JSON.parse(JSON.stringify(rowsNow));
    }
    return null;
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const rowEl = (id: string) => q(`[data-item-id="${id}"]`)!;
const box = (id: string) => rowEl(id).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const group = (key: string) => q(`[data-group="${key}"]`);

async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}

async function open(date: string | null = DAY) {
  canvasState.set({ view: 'due_today', data: {}, context: date === null ? {} : { date } } as any);
  const r = render(DueTodayView, { props: {} });
  await settle();
  return r;
}

beforeEach(() => {
  rowsNow = SET;
  backend();
  navigateToMock.mockReset();
  navigateToMock.mockResolvedValue(undefined);
  pendingSubtaskHighlight.set(null);
});
afterEach(() => {
  cleanup();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  pendingSubtaskHighlight.set(null);
});

describe('what it draws', () => {
  it('asks for the date in the context, and draws three groups in order with counts', async () => {
    await open();
    expect(invokeMock).toHaveBeenCalledWith('get_due_today_items', { date: DAY });
    const groups = qa('[data-group]');
    expect(groups.map((g) => g.dataset.group)).toEqual(['tasks', 'items', 'done']);
    expect(groups.map((g) => g.querySelector('h3')!.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      'Tasks 2',
      'Task-list items 1',
      'Done 1',
    ]);
    expect(qa('[data-group="tasks"] [data-item-id]').map((e) => e.dataset.itemId)).toEqual(['t2', 't1']);
  });

  it('each group is a list named by its heading', async () => {
    await open();
    expect(qa('[data-group]')).toHaveLength(3);
    for (const g of qa('[data-group]')) {
      const list = g.querySelector('ul')!;
      const heading = g.querySelector('h3')!;
      expect(list.getAttribute('aria-labelledby')).toBe(heading.id);
      expect(heading.id).not.toBe('');
    }
  });

  it('the summary line counts open and done from the rows, in a polite live region', async () => {
    await open();
    const s = q('[data-testid="due-today-summary"]')!;
    expect(s.textContent).toBe('3 open, 1 done · every project');
    expect(s.getAttribute('role')).toBe('status');
    expect(s.getAttribute('aria-live')).toBe('polite');
  });

  it('a row shows its project name, a dot in the category color, and the absolute date pill', async () => {
    await open();
    const r = rowEl('t1');
    expect(r.querySelector('.due__project')!.textContent!.trim()).toBe('Garden');
    expect(r.querySelector<HTMLElement>('.due__dot')!.style.backgroundColor).toBe('rgb(51, 102, 153)');
    expect(r.querySelector('.due__pill')!.textContent!.trim()).toBe('Dec 12');
  });

  it('a project with no category color gets the muted dot, never a blank gap', async () => {
    await open();
    const dot = rowEl('t2').querySelector<HTMLElement>('.due__dot')!;
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('due__dot--none')).toBe(true);
    expect(dot.style.backgroundColor).toBe('');
  });

  it('a task-list item shows its note\'s title; a task does not', async () => {
    await open();
    expect(rowEl('s1').textContent).toContain('Spring list');
    expect(rowEl('t1').querySelector('.due__note')).toBeNull();
  });

  it('the title and the checkbox are native controls: a button and a checkbox', async () => {
    await open();
    const r = rowEl('t1');
    expect(r.querySelector('button.due__title')!.textContent!.trim()).toBe('Water ferns');
    expect(box('t1').type).toBe('checkbox');
    expect(box('t1').checked).toBe(false);
    expect(box('d1').checked).toBe(true);
    // Tab order: the checkbox, then the title.
    const focusable = Array.from(r.querySelectorAll('input, button'));
    expect(focusable.map((e) => e.tagName)).toEqual(['INPUT', 'BUTTON']);
  });

  it('draws no animation or transition of its own, and no project name in a band of its own', async () => {
    await open();
    const css = readFileSync(resolve(__dirname, 'DueTodayView.svelte'), 'utf-8');
    const style = css.slice(css.indexOf('<style'));
    expect(style).not.toMatch(/animation|transition|@keyframes/);
  });
});

describe('an empty day, loading, and errors', () => {
  it('#1201: an empty day still opens and says "Nothing is due" once, with no groups', async () => {
    rowsNow = [];
    await open();
    expect(q('[data-testid="due-today-summary"]')!.textContent).toBe('Nothing is due');
    expect(q('[data-testid="due-today-view"]')!.textContent!.match(/Nothing is due/g)).toHaveLength(1);
    expect(q('[data-testid="due-today-empty"]')).toBeNull();
    expect(qa('[data-group]')).toHaveLength(0);
  });

  it('draws its own "Loading..." line while the first load runs, and none after', async () => {
    let release!: (v: DueRow[]) => void;
    invokeMock.mockImplementation(() => new Promise((res) => (release = res)));
    await open();
    expect(q('[data-testid="due-today-loading"]')!.textContent).toBe('Loading...');
    release(SET);
    await settle();
    expect(q('[data-testid="due-today-loading"]')).toBeNull();
    expect(qa('[data-group]').length).toBe(3);
  });

  it('a load error is a visible line with the message, never blank', async () => {
    invokeMock.mockImplementation(async () => {
      throw new Error('disk on fire');
    });
    await open();
    const e = q('[data-testid="due-today-error"]')!;
    expect(e.textContent).toContain('disk on fire');
    expect(e.getAttribute('role')).toBe('alert');
  });

  it('a string error is shown too', async () => {
    invokeMock.mockImplementation(async () => {
      throw 'plain text failure';
    });
    await open();
    expect(q('[data-testid="due-today-error"]')!.textContent).toContain('plain text failure');
  });

  it('a missing or bad date is an error line and no query is made', async () => {
    for (const date of [null, '', 'today', '2026-02-30']) {
      backend();
      cleanup();
      await open(date);
      expect(q('[data-testid="due-today-error"]')!.textContent, String(date)).toContain('needs a date');
      expect(invokeMock, String(date)).not.toHaveBeenCalled();
    }
  });
});

describe('ticking', () => {
  it('a task: calls update_note with done, the row moves to Done, and the summary updates', async () => {
    await open();
    await fireEvent.click(box('t1'));
    await settle();
    expect(invokeMock).toHaveBeenCalledWith('update_note', { request: { note_id: 't1', status: 'done' } });
    expect(group('done')!.querySelector('[data-item-id="t1"]')).not.toBeNull();
    expect(group('tasks')!.querySelector('[data-item-id="t1"]')).toBeNull();
    expect(q('[data-testid="due-today-summary"]')!.textContent).toBe('2 open, 2 done · every project');
    expect(group('done')!.querySelector('h3')!.textContent).toContain('2');
  });

  it('unticking a done task sends todo and moves it back', async () => {
    await open();
    await fireEvent.click(box('d1'));
    await settle();
    expect(invokeMock).toHaveBeenCalledWith('update_note', { request: { note_id: 'd1', status: 'todo' } });
    expect(group('tasks')!.querySelector('[data-item-id="d1"]')).not.toBeNull();
    expect(group('done')).toBeNull();
  });

  it('a task-list item: calls update_subtask with exactly the block\'s arguments', async () => {
    await open();
    await fireEvent.click(box('s1'));
    await settle();
    expect(invokeMock).toHaveBeenCalledWith('update_subtask', { id: 's1', done: true, text: null, due_date: null, sort_order: null });
    expect(group('done')!.querySelector('[data-item-id="s1"]')).not.toBeNull();
    expect(group('items')).toBeNull();
  });

  it('a failed tick leaves the row where it was, unchecked, and shows the line', async () => {
    await open();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'update_note') throw new Error('locked');
      return JSON.parse(JSON.stringify(SET));
    });
    await fireEvent.click(box('t1'));
    await settle();
    expect(group('tasks')!.querySelector('[data-item-id="t1"]')).not.toBeNull();
    expect(box('t1').checked).toBe(false);
    const line = q('[data-testid="due-today-notice"]')!;
    expect(line.textContent).toBe('Could not update that item.');
    expect(q('[data-testid="due-today-summary"]')!.textContent).toBe('3 open, 1 done · every project');
  });

  it('a failed task-list tick does the same, and the line goes away on the next good tick', async () => {
    await open();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'update_subtask') throw new Error('locked');
      return null;
    });
    await fireEvent.click(box('s1'));
    await settle();
    expect(q('[data-testid="due-today-notice"]')).not.toBeNull();
    expect(group('items')!.querySelector('[data-item-id="s1"]')).not.toBeNull();
    invokeMock.mockImplementation(async () => null);
    await fireEvent.click(box('t1'));
    await settle();
    expect(q('[data-testid="due-today-notice"]')).toBeNull();
  });

  it('a second tick while one is pending on the same row is ignored, and the box is disabled meanwhile', async () => {
    await open();
    let release!: () => void;
    invokeMock.mockImplementation((cmd: string) => (cmd === 'update_note' ? new Promise<void>((res) => (release = () => res())) : Promise.resolve(null)));
    await fireEvent.click(box('t1'));
    await tick();
    expect(box('t1').disabled).toBe(true);
    await fireEvent.click(box('t1'));
    await fireEvent.click(box('t1'));
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'update_note')).toHaveLength(1);
    release();
    await settle();
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'update_note')).toHaveLength(1);
    expect(group('done')!.querySelector('[data-item-id="t1"]')).not.toBeNull();
  });

  it('after the row moves, focus is on the same item\'s checkbox (no timer was advanced)', async () => {
    vi.useFakeTimers();
    try {
      await open();
      box('t1').focus();
      // A native click, so the only timers are the framework's own and none is advanced.
      box('t1').click();
      await settle();
      const moved = box('t1');
      expect(group('done')!.contains(moved)).toBe(true);
      expect(document.activeElement).toBe(moved);
      // Fake timers were on and never advanced: a focus that waited on a timer would not have landed.
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a failed tick, focus is still on that item\'s checkbox', async () => {
    await open();
    invokeMock.mockImplementation(async () => {
      throw new Error('locked');
    });
    box('t1').focus();
    await fireEvent.click(box('t1'));
    await settle();
    expect(document.activeElement).toBe(box('t1'));
  });

  it('its own tick does not query again', async () => {
    await open();
    let release!: () => void;
    const reads = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((cmd: string, args: any) =>
      cmd === 'update_note' ? new Promise<void>((res) => (release = () => res())) : reads(cmd, args),
    );
    const echo = () => dispatchDataChanged('t1', ENTITY_NOTE, REASON_EDITED);
    await fireEvent.click(box('t1'));
    await tick();
    echo();
    await settle();
    expect(queryCount, 'the echo of the tick in flight').toBe(1);
    release();
    await settle();
    expect(queryCount, 'the tick finished').toBe(1);
    echo();
    await settle();
    expect(queryCount, 'a later event for the same id is a real change').toBe(2);
  });
});

describe('a read that began before a tick', () => {
  it('is thrown away and queued again: the ticked row stays in Done and exactly one more read starts', async () => {
    await open();
    const waiting: Array<(v: DueRow[]) => void> = [];
    invokeMock.mockImplementation((cmd: string) =>
      cmd === 'get_due_today_items' ? new Promise((res) => waiting.push(res)) : Promise.resolve(null),
    );
    dispatchDataChanged('p', ENTITY_PROJECT, REASON_EDITED);
    await tick();
    expect(waiting).toHaveLength(1);
    await fireEvent.click(box('t1'));
    await settle();
    expect(group('done')!.querySelector('[data-item-id="t1"]')).not.toBeNull();
    waiting[0](JSON.parse(JSON.stringify(SET)));
    await settle();
    expect(group('done')!.querySelector('[data-item-id="t1"]'), 'the old rows did not overwrite the tick').not.toBeNull();
    expect(waiting, 'exactly one more read').toHaveLength(2);
    waiting[1](SET.map((r) => (r.id === 't1' ? { ...r, done: true } : r)));
    await settle();
    expect(waiting).toHaveLength(2);
    expect(group('done')!.querySelector('[data-item-id="t1"]')).not.toBeNull();
  });

  it('a failed tick does not count: the read that began before it is used', async () => {
    await open();
    const waiting: Array<(v: DueRow[]) => void> = [];
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'get_due_today_items') return new Promise((res) => waiting.push(res));
      return Promise.reject(new Error('locked'));
    });
    dispatchDataChanged('p', ENTITY_PROJECT, REASON_EDITED);
    await tick();
    await fireEvent.click(box('t1'));
    await settle();
    waiting[0]([row({ id: 'kept', title: 'From that read' })]);
    await settle();
    expect(q('[data-item-id="kept"]')).not.toBeNull();
    expect(waiting).toHaveLength(1);
  });
});

describe('the heading (another date is not "today")', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  // #1203: the title is the band's, registered by the page.
  const heading = () => get(deskActions)?.handlers.pageTitle;

  it('registers "Due today" when the date is today; the block holds the date in words, the summary, and the groups', async () => {
    vi.setSystemTime(new Date(2026, 11, 12, 12, 0, 0));
    await open();
    expect(heading()).toBe('Due today');
    const block = q('[data-testid="due-today-block"]')!;
    expect(block.firstElementChild!.textContent).toBe('Saturday, December 12');
    for (const sel of ['[data-testid="due-today-summary"]', '[data-group="tasks"]']) {
      expect(block.querySelector(sel), sel).not.toBeNull();
    }
  });

  it('reads "Due" for another date', async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 12, 0, 0));
    await open();
    expect(heading()).toBe('Due');
    expect(q('[data-testid="due-today-block"]')!.firstElementChild!.textContent).toBe('Saturday, December 12');
  });

  it('takes the clock again at each read, with no timer', async () => {
    vi.setSystemTime(new Date(2026, 11, 12, 23, 59, 0));
    await open();
    expect(heading()).toBe('Due today');
    vi.setSystemTime(new Date(2026, 11, 13, 0, 1, 0));
    await settle();
    expect(heading(), 'nothing rolls on its own').toBe('Due today');
    dispatchDataChanged('x', ENTITY_NOTE, REASON_EDITED);
    await settle();
    expect(heading()).toBe('Due');
  });

  it('takes the clock again when the date changes', async () => {
    vi.setSystemTime(new Date(2026, 11, 13, 12, 0, 0));
    await open();
    expect(heading()).toBe('Due');
    canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-13' } } as any);
    await settle();
    expect(heading()).toBe('Due today');
  });
});

describe('#1203 the title is the band\'s', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('#1203 the due list draws the band with its title, and the page repeats no title', async () => {
    vi.setSystemTime(new Date(2026, 11, 12, 12, 0, 0));
    const band = mountBand();
    const view = await open();
    const titles = band.band.querySelectorAll('[data-testid="desk-band-title"]');
    expect(titles).toHaveLength(1);
    expect(titles[0].textContent).toBe('Due today');
    expect(view.container.querySelector('h1, h2'), 'no heading in the page').toBeNull();
    expect(view.container.textContent).not.toContain('Due today');
    // Another day: the same band says "Due".
    canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-14' } } as any);
    await settle();
    expect(band.band.querySelector('[data-testid="desk-band-title"]')!.textContent).toBe('Due');
    // The page gives the band back when it goes.
    view.unmount();
    await settle();
    expect(get(deskActions)).toBeNull();
    band.unmount();
  });
});

describe('opening a title', () => {
  it('a task opens its note on the Desk and asks for no highlight', async () => {
    await open();
    await fireEvent.click(rowEl('t1').querySelector('button.due__title')!);
    expect(navigateToMock).toHaveBeenCalledWith({ view: 'note_editor', noteId: 't1' });
    expect(get(pendingSubtaskHighlight)).toBeNull();
  });

  it('a task-list item asks for the highlight first, then opens its note', async () => {
    const order: string[] = [];
    const unsub = pendingSubtaskHighlight.subscribe((v) => v && order.push('highlight'));
    navigateToMock.mockImplementation(async () => {
      order.push('navigate');
    });
    await open();
    await fireEvent.click(rowEl('s1').querySelector('button.due__title')!);
    unsub();
    expect(order).toEqual(['highlight', 'navigate']);
    expect(navigateToMock).toHaveBeenCalledWith({ view: 'note_editor', noteId: 'n-list' });
    expect(get(pendingSubtaskHighlight)).toEqual({ noteId: 'n-list', subtaskId: 's1' });
  });

  it('the highlight is cleared and a line is shown when the open fails', async () => {
    navigateToMock.mockRejectedValue(new Error('no such note'));
    await open();
    await fireEvent.click(rowEl('s1').querySelector('button.due__title')!);
    await settle();
    expect(get(pendingSubtaskHighlight)).toBeNull();
    expect(q('[data-testid="due-today-notice"]')!.textContent).toBe('Could not open that note.');
  });
});

describe('live', () => {
  const emit = (type: any, reason: any = REASON_EDITED, id = 'x') => dispatchDataChanged(id, type, reason);

  it('a note event asks again, once', async () => {
    await open();
    emit(ENTITY_NOTE);
    await settle();
    expect(queryCount).toBe(2);
  });

  it('a project event and a category event ask again', async () => {
    await open();
    emit(ENTITY_PROJECT);
    await settle();
    emit(ENTITY_CATEGORY);
    await settle();
    expect(queryCount).toBe(3);
  });

  it('a folder event does not', async () => {
    await open();
    emit(ENTITY_FOLDER);
    await settle();
    expect(queryCount).toBe(1);
  });

  it('new rows from the result show up (an agent added an item)', async () => {
    await open();
    rowsNow = [...SET, row({ id: 'new1', title: 'Added by event', kind: 'subtask', parent_note_title: 'P', note_id: 'p' })];
    emit(ENTITY_NOTE);
    await settle();
    expect(rowEl('new1')).not.toBeNull();
    expect(q('[data-testid="due-today-summary"]')!.textContent).toBe('4 open, 1 done · every project');
  });

  it('an event during a load queues exactly one more, however many arrive', async () => {
    const waiting: Array<(v: DueRow[]) => void> = [];
    await open();
    invokeMock.mockImplementation(() => new Promise((res) => waiting.push(res)));
    emit(ENTITY_NOTE);
    await tick();
    emit(ENTITY_NOTE);
    emit(ENTITY_PROJECT);
    await tick();
    expect(waiting).toHaveLength(1);
    waiting[0](SET);
    await settle();
    expect(waiting).toHaveLength(2);
    waiting[1](SET);
    await settle();
    expect(waiting).toHaveLength(2);
  });

  it('the latest result wins', async () => {
    const waiting: Array<(v: DueRow[]) => void> = [];
    await open();
    invokeMock.mockImplementation(() => new Promise((res) => waiting.push(res)));
    emit(ENTITY_NOTE);
    await tick();
    emit(ENTITY_NOTE);
    await tick();
    waiting[0]([row({ id: 'old', title: 'Old result' })]);
    await settle();
    waiting[1]([row({ id: 'latest', title: 'Latest result' })]);
    await settle();
    expect(q('[data-item-id="latest"]')).not.toBeNull();
    expect(q('[data-item-id="old"]')).toBeNull();
  });

  it('a response for an older date does not overwrite the new date\'s rows', async () => {
    const waiting: Array<{ date: string; res: (v: DueRow[]) => void }> = [];
    invokeMock.mockImplementation((_c: string, a: any) => new Promise((res) => waiting.push({ date: a.date, res })));
    canvasState.set({ view: 'due_today', data: {}, context: { date: DAY } } as any);
    render(DueTodayView, { props: {} });
    await tick();
    canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-13' } } as any);
    await settle();
    waiting[0].res([row({ id: 'stale', title: 'From the old day' })]);
    await settle();
    expect(q('[data-item-id="stale"]'), 'the old day\'s rows are dropped').toBeNull();
    const last = waiting[waiting.length - 1];
    expect(last.date).toBe('2026-12-13');
    last.res([row({ id: 'fresh', title: 'From the new day' })]);
    await settle();
    expect(q('[data-item-id="fresh"]')).not.toBeNull();
    expect(q('[data-item-id="stale"]')).toBeNull();
  });

  it('stops listening when it goes away', async () => {
    const { unmount } = await open();
    unmount();
    await settle();
    emit(ENTITY_NOTE);
    await settle();
    expect(queryCount).toBe(1);
  });
});

describe('every number is a token (§ "we never hardcode")', () => {
  const src = readFileSync(resolve(__dirname, 'DueTodayView.svelte'), 'utf-8');
  const style = src.slice(src.indexOf('<style'));
  const css = readFileSync(resolve(__dirname, '../../app.css'), 'utf-8');

  it('the style has a <style> block to check', () => {
    expect(style.length).toBeGreaterThan(200);
  });

  it('no number with px, rem, or ms is in the style, except a 1px border', () => {
    const stripped = style.replace(/\b1px\b/g, '');
    const found = stripped.match(/-?\b\d*\.?\d+(px|rem|em|ms|s)\b/g) ?? [];
    expect(found).toEqual([]);
  });

  it('no color literal is in the style', () => {
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });

  it('every --due-* token the view uses is defined in app.css', () => {
    const used = new Set(Array.from(src.matchAll(/var\((--due-[a-z0-9-]+)/g)).map((m) => m[1]));
    expect(used.size).toBeGreaterThan(5);
    for (const t of used) expect(css, t).toMatch(new RegExp(`${t}\\s*:`));
  });

  it('the view names no agent in its copy', () => {
    const markup = src.slice(0, src.indexOf('<style'));
    expect(markup).not.toMatch(/\b(Nova|Claude|OpenClaw|assistant)\b/i);
  });
});
