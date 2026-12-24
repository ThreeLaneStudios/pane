/**
 * Sidebar.openProject.test.ts: #1244 (part of #799), the left menu's closed rail and open list.
 *
 * Matt's rulings, Dec 24: the closed menu shows category dots only; the category that holds the open
 * project has a ring; in the open menu only the open project has a caret; and the category that holds
 * the open project is always shown open, without rewriting the stored fold.
 *
 * jsdom has no layout, so this checks elements, attributes, and classes. Positions and the drawn ring
 * are measured in the real engine (c65, "#1244").
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import Sidebar from './Sidebar.svelte';
import * as api from '$lib/api';
import { activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import type { Project } from '$lib/types';

const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') {
  win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
}
if (typeof win.removeEventListener !== 'function') {
  win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
}

const row = (over: Record<string, unknown>): Project => ({
  category: null,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  is_system: false,
  is_favorite: true,
  ...over,
}) as any;

const SITE = row({ id: 'p-site', name: 'Site', category: 'Work' });
const DOCS = row({ id: 'p-docs', name: 'Docs', category: 'Work' });
const DIARY = row({ id: 'p-diary', name: 'Diary', category: 'Personal' });
const LOOSE = row({ id: 'p-loose', name: 'Loose' });
const HIDDEN = row({ id: 'p-hidden', name: 'Hidden', category: 'Work', is_favorite: false });
const ALL = [SITE, DOCS, DIARY, LOOSE, HIDDEN];

const COLORS = [{ category: 'Work', color: '#336699' }, { category: 'Personal', color: '#993366' }];

const board = (projectId: string) => ({ view: 'kanban', data: {}, context: { projectId } }) as any;
const page = (view: string, projectId?: string) => ({ view, data: {}, context: { projectId } }) as any;
const noteOf = (projectId: string) => ({ meta: { id: 'n1', title: 'N', project_id: projectId }, content: '' }) as any;

async function mount(rows: Project[] = ALL) {
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue(COLORS as any);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue(rows);
  const view = render(Sidebar, { props: {} });
  await screen.findAllByText(rows.find((r) => r.is_favorite)!.name);
  await tick();
  return view.container;
}

const railButtons = (c: HTMLElement) => [...c.querySelectorAll<HTMLButtonElement>('.ps-rail button')];
/** The names of the rail buttons that carry the ring, and of those that say they are current. */
const ringed = (c: HTMLElement) => ({
  ring: railButtons(c).filter((b) => b.querySelector('.ps-rail__dot--open')).map((b) => b.getAttribute('aria-label')),
  current: railButtons(c).filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.getAttribute('aria-label')),
});
/** The names of the rows with a caret, a current link, and the active class. */
const marked = (c: HTMLElement) => {
  const rows = [...c.querySelectorAll('.project-item')];
  const name = (r: Element) => r.querySelector('.project-label')!.textContent!.trim();
  return {
    caret: rows.filter((r) => r.querySelector('.project-caret')).map(name),
    current: rows.filter((r) => r.querySelector('.project-name-link[aria-current="page"]')).map(name),
    active: rows.filter((r) => r.classList.contains('active')).map(name),
  };
};
const rowNames = (c: HTMLElement) => [...c.querySelectorAll('.project-label')].map((e) => e.textContent!.trim());
const header = (c: HTMLElement, name: string) =>
  [...c.querySelectorAll<HTMLButtonElement>('.ps-cat')].find((b) => b.getAttribute('aria-label') === name)!;
const FOLD_WORK = 'sidebar-cat-collapsed:Work';

beforeEach(() => {
  localStorage.clear();
  activeNote.set(null as any);
  canvasState.set(page('home'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  activeNote.set(null as any);
});

describe('#1244 the closed rail', () => {
  it('#1244 the closed rail has one button per category and no arrow', async () => {
    const c = await mount();
    expect(railButtons(c).map((b) => b.getAttribute('aria-label'))).toEqual(['Personal', 'Work', 'Uncategorized projects']);
    expect(c.querySelectorAll('.ps-rail svg').length).toBe(0);
  });

  it.each([
    ['a board', board('p-site'), null, 'Work'],
    ['a note of it', page('note_editor'), noteOf('p-diary'), 'Personal'],
    ['its settings', page('project_config', 'p-site'), null, 'Work'],
    ['a board of a favourite with no category', board('p-loose'), null, 'Uncategorized projects'],
  ])('#1244 the ring is on the open project\'s category only: %s', async (_l, state, note, label) => {
    canvasState.set(state);
    activeNote.set(note as any);
    const c = await mount();
    expect(ringed(c)).toEqual({ ring: [label], current: [label] });
  });

  it.each([
    ['Home', page('home', 'p-site')],
    ['Jobs', page('jobs', 'p-site')],
    ['a project that is not a favourite', board('p-hidden')],
  ])('#1244 no ring on %s', async (_l, state) => {
    canvasState.set(state);
    const c = await mount();
    expect(railButtons(c).length).toBe(3);
    expect(ringed(c)).toEqual({ ring: [], current: [] });
  });

  it('#1244 the ring moves when the Desk moves', async () => {
    canvasState.set(board('p-site'));
    const c = await mount();
    canvasState.set(board('p-diary'));
    await tick();
    expect(ringed(c).ring).toEqual(['Personal']);
  });
});

describe('#1244 the open list', () => {
  it('#1244 the open row alone has a caret, grouped', async () => {
    canvasState.set(board('p-site'));
    const c = await mount();
    expect(marked(c)).toEqual({ caret: ['Site'], current: ['Site'], active: ['Site'] });
  });

  it('#1244 the open row alone has a caret, flat', async () => {
    canvasState.set(board('p-loose'));
    const c = await mount([LOOSE, row({ id: 'p-other', name: 'Other' })]);
    expect(c.querySelector('.ps-rail')).toBeNull();
    expect(marked(c)).toEqual({ caret: ['Loose'], current: ['Loose'], active: ['Loose'] });
  });

  it.each([
    ['Home', page('home', 'p-site')],
    ['a project that is not a favourite', board('p-hidden')],
  ])('#1244 no row is marked on %s', async (_l, state) => {
    canvasState.set(state);
    const c = await mount();
    expect(rowNames(c)).toContain('Site');
    expect(marked(c)).toEqual({ caret: [], current: [], active: [] });
  });

  it('#1244 the menu and the band name the same project: a note of another project than the context\'s', async () => {
    canvasState.set(page('note_editor', 'p-site'));
    activeNote.set(noteOf('p-diary'));
    const c = await mount();
    expect(marked(c)).toEqual({ caret: ['Diary'], current: ['Diary'], active: ['Diary'] });
    expect(ringed(c).ring).toEqual(['Personal']);
  });
});

describe('#1244 folding', () => {
  it('#1244 a folded category shows open while its project is open, and folds again after', async () => {
    localStorage.setItem(FOLD_WORK, '1');
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    canvasState.set(board('p-site'));
    // Wait on a row that shows either way, so a fold that wins fails on the list below.
    const c = await mount([DIARY, SITE, DOCS, LOOSE, HIDDEN]);
    expect(rowNames(c)).toEqual(['Diary', 'Docs', 'Site', 'Loose']);
    expect(header(c, 'Work').getAttribute('aria-expanded')).toBe('true');
    expect(header(c, 'Work').getAttribute('aria-disabled')).toBe('true');
    expect(header(c, 'Personal').hasAttribute('aria-disabled')).toBe(false);
    expect(localStorage.getItem(FOLD_WORK)).toBe('1');

    canvasState.set(page('home'));
    await tick();
    expect(rowNames(c)).toEqual(['Diary', 'Loose']);
    expect(header(c, 'Work').getAttribute('aria-expanded')).toBe('false');
    expect(header(c, 'Work').hasAttribute('aria-disabled')).toBe(false);
    expect(localStorage.getItem(FOLD_WORK)).toBe('1');
    // Neither opening nor leaving the project wrote a fold key.
    const keys = [...set.mock.calls, ...remove.mock.calls].map((call) => call[0]);
    expect(keys.filter((k) => k.startsWith('sidebar-cat-collapsed:'))).toEqual([]);
  });

  it('#1244 a click on a held-open header writes nothing', async () => {
    canvasState.set(board('p-site'));
    const c = await mount();
    await fireEvent.click(header(c, 'Work'));
    expect(localStorage.getItem(FOLD_WORK)).toBeNull();
    expect(rowNames(c)).toContain('Site');
    canvasState.set(page('home'));
    await tick();
    expect(rowNames(c)).toContain('Site');
  });

  it('#1244 another category still folds and unfolds by its header', async () => {
    canvasState.set(board('p-site'));
    const c = await mount();
    await fireEvent.click(header(c, 'Personal'));
    expect(localStorage.getItem('sidebar-cat-collapsed:Personal')).toBe('1');
    expect(rowNames(c)).not.toContain('Diary');
    await fireEvent.click(header(c, 'Personal'));
    expect(localStorage.getItem('sidebar-cat-collapsed:Personal')).toBeNull();
    expect(rowNames(c)).toContain('Diary');
  });
});
