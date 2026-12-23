/**
 * DeskHeader.test.ts: #1139 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.3.
 *
 * The Desk's header band, in jsdom: structure, test ids, what shows with and
 * without a project, the disabled-not-absent rule, the registry path, and the
 * hidden measuring row. jsdom has no layout, so sizes and positions are proven
 * in the c65 real-engine tests.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import DeskHeader from './DeskHeader.svelte';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, projects } from '$lib/stores/app';
import { deskActions, registerDeskActions, unregisterDeskActions } from '$lib/stores/deskActions';
import * as place from '$lib/services/openPlace';
import * as history from '$lib/stores/deskHistory';
import { mockData } from '../../../vitest-setup';
import type { NoteContent, Project } from '$lib/types';

const stamp = '2026-12-18T00:00:00Z';
const P1 = { id: 'p-one', name: 'Website Redesign', parent_id: null, created_at: stamp, updated_at: stamp } as unknown as Project;
const F1 = { id: 'f-one', name: 'Design', parent_id: 'p-one', is_system: false, created_at: stamp, updated_at: stamp } as unknown as Project;
const P2 = { id: 'p-two', name: 'Personal Journal', parent_id: null, created_at: stamp, updated_at: stamp } as unknown as Project;

const noteIn = (projectId: string | null, folderId: string | null): NoteContent => ({
  meta: { id: 'n-open', slug: 'n-open', title: 'Open note', project_id: projectId, folder_id: folderId, created_at: stamp, updated_at: stamp, tags: [] } as any,
  content: 'hello',
});

const q = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="desk-band-${id}"]`);

beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  projects.set([P1, F1, P2]);
  activeNote.set(null);
  deskActions.set(null);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-one', projectName: 'Website Redesign' } } as any);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  projects.set([]);
  activeNote.set(null);
  deskActions.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

async function mount() {
  const r = render(DeskHeader, { props: {} });
  await tick();
  return r;
}

describe('the project name moves you to the project (#1215)', () => {
  it('is a button on the board, a note, and the settings; the dot is not, and a page\'s own title is not', async () => {
    const go = vi.spyOn(place, 'openPlace').mockResolvedValue(undefined);
    await mount();
    const name = document.querySelector('[data-testid="desk-band-name"]') as HTMLElement;
    expect([name.tagName, name.parentElement!.tagName, document.querySelector('.desk-band__dot')!.tagName]).toEqual(['BUTTON', 'H2', 'SPAN']);
    await fireEvent.click(name);
    expect(go.mock.calls).toEqual([['p-one']]);
    canvasState.set({ view: 'all_tasks', data: {}, context: {} } as any);
    await tick();
    expect(document.querySelector('[data-testid="desk-band-title"]')!.tagName).toBe('H2');
    go.mockRestore();
  });
});

describe('the band on the board', () => {
  it('names the project and has New Sheet, New Note, and Project settings, with no Board button', async () => {
    await mount();
    expect(document.querySelector('[data-testid="desk-band-name"]')!.textContent).toBe('Website Redesign');
    expect(q('new-sheet')).not.toBeNull();
    expect(q('new-note')).not.toBeNull();
    expect(q('settings')).not.toBeNull();
    expect(q('board')).toBeNull();
    expect(document.querySelector('[data-testid="desk-band-folder"]')).toBeNull();
  });

  it('Project settings reads as settings and not the gear: the words, no icon, a lower-case title and label, last', async () => {
    await mount();
    const s = q('settings')!;
    expect(s.textContent?.trim()).toBe('Project settings');
    expect(s.querySelector('svg')).toBeNull();
    expect(s.getAttribute('title')).toBe('Project settings');
    expect(s.getAttribute('aria-label')).toBe('Project settings');
    expect(document.querySelector('.desk-band__actions')!.lastElementChild).toBe(s);
  });

  it('getByTitle("Settings") stays unique: no title or label in the band carries the capital-S word "Settings"', async () => {
    await mount();
    const matching = Array.from(document.querySelectorAll('[title], [aria-label]')).filter(
      (el) => (el.getAttribute('title') ?? '').includes('Settings') || (el.getAttribute('aria-label') ?? '').includes('Settings'),
    );
    expect(matching).toHaveLength(0);
  });

  it('all four button kinds are one .desk-btn box, and Board and New Note are the same class box', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-open' } } as any);
    await mount();
    for (const id of ['board', 'new-sheet', 'new-note', 'settings'] as const) {
      expect(q(id)!.classList.contains('desk-btn'), id).toBe(true);
    }
  });

  it('names no agent and never says Notebook in any title, label, or text', async () => {
    await mount();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/notebook/i);
    for (const el of Array.from(document.querySelectorAll('[title], [aria-label]'))) {
      expect(`${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''}`).not.toMatch(/notebook/i);
    }
  });
});

describe('the band on a note or sheet', () => {
  it('Board comes first, then New Sheet, New Note, and Project settings last; the folder is named', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-two', noteId: 'n-open' } } as any);
    await mount();
    expect(Array.from(document.querySelectorAll('.desk-band__actions > button')).map((b) => b.getAttribute('data-testid'))).toEqual([
      'desk-band-board', 'desk-band-new-sheet', 'desk-band-new-note', 'desk-band-settings',
    ]);
    // The note's own project, not the context's.
    expect(document.querySelector('[data-testid="desk-band-name"]')!.textContent).toBe('Website Redesign');
    expect(document.querySelector('[data-testid="desk-band-folder"]')!.textContent).toBe('Design');
  });

  it('a note with no project shows Board alone: no name, no dot, no New Sheet, New Note, or Project settings', async () => {
    activeNote.set(noteIn(null, null));
    canvasState.set({ view: 'note_editor', data: {}, context: { noteId: 'n-open' } } as any);
    await mount();
    expect(q('board')).not.toBeNull();
    for (const id of ['new-sheet', 'new-note', 'settings', 'caret'] as const) expect(q(id), id).toBeNull();
    expect(document.querySelector('[data-testid="desk-band-name"]')).toBeNull();
    expect(document.querySelector('.desk-band__dot')).toBeNull();
  });
});

describe('pages with no project show no project buttons', () => {
  it.each(['project_list', 'all_tasks', 'trash', 'search_results', 'settings', 'home'])('%s', async (view) => {
    canvasState.set({ view, data: {}, context: {} } as any);
    await mount();
    for (const id of ['board', 'new-sheet', 'new-note', 'settings', 'caret'] as const) expect(q(id), `${view}: ${id}`).toBeNull();
    expect(document.querySelector('[data-testid="desk-band-name"]')).toBeNull();
  });
});

describe('the registry: disabled, never absent, while no handler is registered', () => {
  it('with nothing registered every project button is there and disabled', async () => {
    await mount();
    for (const id of ['new-sheet', 'new-note', 'settings'] as const) {
      expect(q(id), id).not.toBeNull();
      expect(q(id)!.disabled, id).toBe(true);
    }
  });

  it('a button never appears or moves late: the same elements, enabled once a page registers', async () => {
    await mount();
    const before = ['new-sheet', 'new-note', 'settings'].map((id) => q(id as any));
    registerDeskActions({}, { newNote: () => {}, newSheet: () => {}, openSettings: () => {} });
    await tick();
    const after = ['new-sheet', 'new-note', 'settings'].map((id) => q(id as any));
    expect(after).toEqual(before);
    for (const b of after) expect(b!.disabled).toBe(false);
  });

  it('Board is disabled on a note until the note view registers it', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one' } } as any);
    await mount();
    expect(q('board')!.disabled).toBe(true);
    registerDeskActions({}, { board: () => {} });
    await tick();
    expect(q('board')!.disabled).toBe(false);
  });

  it('each button calls the handler its page registered, once', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one' } } as any);
    const h = { board: vi.fn(), newNote: vi.fn(), newSheet: vi.fn(), openSettings: vi.fn() };
    registerDeskActions({}, h);
    await mount();
    for (const [id, fn] of [['board', h.board], ['new-note', h.newNote], ['new-sheet', h.newSheet], ['settings', h.openSettings]] as const) {
      await fireEvent.click(q(id)!);
      await vi.waitFor(() => expect(fn, id).toHaveBeenCalledTimes(1));
    }
  });

  it('a handler that rejects is logged, not swallowed, and does not break the band', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    registerDeskActions({}, { newNote: () => Promise.reject(new Error('boom')) });
    await mount();
    await fireEvent.click(q('new-note')!);
    await vi.waitFor(() => expect(err).toHaveBeenCalledWith('[DESK-BAND] Button failed:', 'newNote', expect.any(Error)));
    expect(q('new-note')).not.toBeNull();
  });

  it('the old page\'s destroy does not disable the buttons of the page that replaced it', async () => {
    const board = {};
    const note = {};
    registerDeskActions(board, { newNote: () => {} });
    await mount();
    registerDeskActions(note, { newNote: () => {}, newSheet: () => {}, openSettings: () => {} });
    unregisterDeskActions(board);
    await tick();
    expect(q('new-note')!.disabled).toBe(false);
  });
});

describe('the hidden measuring row can never be reached', () => {
  it('every clone is inside one aria-hidden, inert row and carries no title and no data-testid', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one' } } as any);
    await mount();
    const row = document.querySelector('.desk-band__measure') as HTMLElement;
    expect(row, 'the measuring row').not.toBeNull();
    expect(row.getAttribute('aria-hidden')).toBe('true');
    expect(row.hasAttribute('inert')).toBe(true);
    const clones = Array.from(row.querySelectorAll('[data-measure]'));
    expect(clones.length).toBeGreaterThanOrEqual(8);
    for (const el of [row, ...Array.from(row.querySelectorAll('*'))]) {
      expect(el.hasAttribute('title'), `${el.className} has no title`).toBe(false);
      expect(el.hasAttribute('data-testid'), `${el.className} has no data-testid`).toBe(false);
      expect(el.tagName, 'a clone is never a button').not.toBe('BUTTON');
    }
  });

  it('a title or test id selector matches exactly one element: the real button', async () => {
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one' } } as any);
    await mount();
    for (const title of ['New Sheet', 'New Note', 'Project settings', 'Board']) {
      expect(document.querySelectorAll(`[title="${title}"]`), title).toHaveLength(1);
    }
    for (const id of ['board', 'new-sheet', 'new-note', 'settings']) {
      expect(document.querySelectorAll(`[data-testid="desk-band-${id}"]`), id).toHaveLength(1);
    }
  });

  it('the clones hold no text node of a label: a text query finds each label once', async () => {
    await mount();
    const row = document.querySelector('.desk-band__measure') as HTMLElement;
    expect(row.textContent?.trim()).toBe('');
    const src = readFileSync(resolve(__dirname, 'DeskHeader.svelte'), 'utf-8');
    expect(src).toContain('content: attr(data-label)');
  });
});

describe('the band is drawn from the frame, not from a page', () => {
  it('the one band element is the same node when the page it serves changes from the board to a note', async () => {
    await mount();
    const band = document.querySelector('[data-testid="desk-band"]');
    activeNote.set(noteIn('p-one', 'f-one'));
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one', noteId: 'n-open' } } as any);
    await tick();
    expect(document.querySelector('[data-testid="desk-band"]')).toBe(band);
    expect(q('board')).not.toBeNull();
    // The three project buttons are the very same elements: they did not move or remount.
    expect(document.querySelectorAll('[data-testid="desk-band-new-sheet"]')).toHaveLength(1);
  });
});

/**
 * #1139 PR 3 (part of #799): the other pages adopt the one band. A page with no
 * project names itself in the band's title; the project's settings page shows
 * the dot, the project name, and its way out, and none of the project buttons.
 */
const title = () => document.querySelector('[data-testid="desk-band-title"]');
const pageAction = () => document.querySelector<HTMLButtonElement>('[data-testid="desk-band-page-action"]');

describe('the band on the pages with no project', () => {
  it.each([
    ['project_list', {}, 'All Projects'],
    ['all_tasks', {}, 'All Tasks'],
    ['trash', {}, 'Trash'],
    ['search_results', { searchQuery: 'plan' }, 'Search results'],
    ['project_config', {}, 'New Project'],
  ])('%s: the band names the page and draws no project name, dot, or project button', async (view, context, text) => {
    canvasState.set({ view, data: {}, context } as any);
    await mount();
    expect(title()!.textContent).toBe(text);
    expect(document.querySelector('[data-testid="desk-band-name"]')).toBeNull();
    expect(document.querySelector('.desk-band__dot')).toBeNull();
    for (const id of ['new-sheet', 'new-note', 'settings', 'caret'] as const) expect(q(id), `${view}: ${id}`).toBeNull();
  });

  it('search results put the query beside the title', async () => {
    canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'plan' } } as any);
    await mount();
    expect(document.querySelector('[data-testid="desk-band-sub"]')!.textContent).toBe('plan');
  });

  it('#1203 settings: the band is titled "Settings"', async () => {
    canvasState.set({ view: 'settings', data: {}, context: {} } as any);
    await mount();
    expect(title()!.textContent).toBe('Settings');
  });

  it('home: the band has no title of its own (the frame does not draw one there)', async () => {
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    await mount();
    expect(title()).toBeNull();
  });

  it('the page title is one heading, and nothing else in the band is a heading', async () => {
    canvasState.set({ view: 'trash', data: {}, context: {} } as any);
    await mount();
    expect(document.querySelectorAll('.desk-band h1, .desk-band h2')).toHaveLength(1);
  });
});

describe('the band on the project settings page', () => {
  beforeEach(() => {
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: 'p-one' } } as any);
  });

  it('shows the dot and the project name, and Board only: no New Sheet, New Note, or Project settings', async () => {
    registerDeskActions({}, { board: () => {} });
    await mount();
    expect(document.querySelector('.desk-band__dot')).not.toBeNull();
    expect(document.querySelector('[data-testid="desk-band-name"]')!.textContent).toBe('Website Redesign');
    expect(title()).toBeNull();
    expect(Array.from(document.querySelectorAll('.desk-band__actions > button')).map((b) => b.getAttribute('data-testid'))).toEqual(['desk-band-board']);
    expect(q('board')!.textContent?.trim()).toBe('Board');
  });

  it('Board is disabled until the page registers it, then calls the page\'s own way out', async () => {
    await mount();
    expect(q('board')!.disabled).toBe(true);
    const out = vi.fn();
    registerDeskActions({}, { board: out });
    await tick();
    await fireEvent.click(q('board')!);
    await vi.waitFor(() => expect(out).toHaveBeenCalledTimes(1));
  });

  it('the page names its own way out: "All Projects" when it was not opened from a board, with that as its title and name', async () => {
    registerDeskActions({}, { board: () => {}, boardLabel: 'All Projects' });
    await mount();
    expect(q('board')!.textContent?.trim()).toBe('All Projects');
    expect(q('board')!.getAttribute('aria-label')).toBe('All Projects');
    expect(q('board')!.getAttribute('title')).toBe('All Projects');
  });

  it('the new-project form has the same way out, and no project dot or name', async () => {
    canvasState.set({ view: 'project_config', data: {}, context: {} } as any);
    registerDeskActions({}, { board: () => {}, boardLabel: 'All Projects' });
    await mount();
    expect(title()!.textContent).toBe('New Project');
    expect(document.querySelector('.desk-band__dot')).toBeNull();
    expect(q('board')!.textContent?.trim()).toBe('All Projects');
  });
});

describe('a page action the page registers (New Project, Empty Trash)', () => {
  it('is drawn in the band with the page\'s label and calls the page\'s handler', async () => {
    canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
    const run = vi.fn();
    registerDeskActions({}, { pageAction: { label: 'New Project', run, kind: 'primary' } });
    await mount();
    expect(pageAction()!.textContent?.trim()).toBe('New Project');
    expect(pageAction()!.classList.contains('desk-btn')).toBe(true);
    await fireEvent.click(pageAction()!);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it('is absent when the page registers none, and follows the page\'s own live value', async () => {
    canvasState.set({ view: 'trash', data: {}, context: {} } as any);
    let has = false;
    registerDeskActions({}, { get pageAction() { return has ? { label: 'Empty Trash', run: () => {}, kind: 'danger' as const } : undefined; } });
    await mount();
    expect(pageAction()).toBeNull();
    has = true;
    // The getter reads a plain value here, so a new registration tells the band to read it again.
    registerDeskActions({}, { get pageAction() { return has ? { label: 'Empty Trash', run: () => {}, kind: 'danger' as const } : undefined; } });
    await tick();
    expect(pageAction()!.textContent?.trim()).toBe('Empty Trash');
  });

  it('#927: an outline action (New job) is the outline button with a plus, measured with it', async () => {
    canvasState.set({ view: 'jobs', data: {}, context: {} } as any);
    registerDeskActions({}, { pageAction: { label: 'New job', run: () => {}, kind: 'outline' } });
    await mount();
    expect(title()!.textContent).toBe('Jobs');
    expect(pageAction()!.classList.contains('btn--outline')).toBe(true);
    expect(pageAction()!.classList.contains('btn--primary')).toBe(false);
    expect(pageAction()!.querySelector('[data-icon="plus"]')).not.toBeNull();
    expect(document.querySelector('[data-measure="page-action"] [data-icon="plus"]')).not.toBeNull();
  });

  it('its clone in the measuring row carries no title and no test id', async () => {
    canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
    registerDeskActions({}, { pageAction: { label: 'New Project', run: () => {} } });
    await mount();
    const row = document.querySelector('.desk-band__measure') as HTMLElement;
    expect(row.querySelector('[data-measure="page-action"]')).not.toBeNull();
    expect(row.textContent?.trim()).toBe('');
    expect(document.querySelectorAll('[data-testid="desk-band-page-action"]')).toHaveLength(1);
  });
});

describe('the back button on the project settings page: its icon follows its label', () => {
  const icon = () => q('board')!.querySelector('svg');
  const sidebar = readFileSync(resolve(__dirname, 'Sidebar.svelte'), 'utf-8');

  beforeEach(() => {
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: 'p-one' } } as any);
  });

  it('reads "All Projects" with the icon the left menu uses for All Projects (four squares), not the board icon', async () => {
    registerDeskActions({}, { board: () => {}, boardLabel: 'All Projects' });
    await mount();
    expect(icon()!.getAttribute('data-icon')).toBe('all-projects');
    expect(icon()!.querySelectorAll('rect')).toHaveLength(4);
    // The same four squares as the left menu's All Projects button.
    const menu = sidebar.slice(sidebar.indexOf('title="All Projects"'));
    const menuSvg = menu.slice(menu.indexOf('<svg'), menu.indexOf('</svg>'));
    const squares = (t: string) => Array.from(t.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)).map((m) => m.slice(1, 5).join(','));
    expect(squares(icon()!.outerHTML).sort()).toEqual(squares(menuSvg).sort());
  });

  it('reads "Board" with the board icon', async () => {
    registerDeskActions({}, { board: () => {}, boardLabel: 'Board' });
    await mount();
    expect(icon()!.getAttribute('data-icon')).toBe('board');
    expect(icon()!.querySelectorAll('rect')).toHaveLength(2);
  });

  it('follows the label when the page changes it', async () => {
    registerDeskActions({}, { board: () => {}, boardLabel: 'Board' });
    await mount();
    expect(icon()!.getAttribute('data-icon')).toBe('board');
    registerDeskActions({}, { board: () => {}, boardLabel: 'All Projects' });
    await tick();
    expect(icon()!.getAttribute('data-icon')).toBe('all-projects');
  });

  it('a note\'s Board button keeps the board icon', async () => {
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-one' } } as any);
    activeNote.set(noteIn('p-one', null));
    registerDeskActions({}, { board: () => {} });
    await mount();
    expect(icon()!.getAttribute('data-icon')).toBe('board');
  });

  it('the hidden measuring clones draw the same icon, so the measured width is the drawn width', async () => {
    registerDeskActions({}, { board: () => {}, boardLabel: 'All Projects' });
    await mount();
    for (const key of ['board-full', 'board-icon']) {
      const clone = document.querySelector(`.desk-band__measure [data-measure="${key}"] svg`);
      expect(clone!.getAttribute('data-icon'), key).toBe('all-projects');
    }
  });
});

describe('the band on the due-today page (#923)', () => {
  beforeEach(() => {
    canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-12' } } as any);
  });

  it('#1203 draws the title the page registered, and no sub', async () => {
    registerDeskActions({}, { pageTitle: 'Due today' });
    await mount();
    expect(q('title')!.textContent).toBe('Due today');
    expect(q('sub')).toBeNull();
    expect(document.querySelector('[data-testid="desk-band"]')).not.toBeNull();
  });

  it('names no project: no dot, project name, New Sheet, New Note, Project settings, or Board', async () => {
    await mount();
    expect(document.querySelector('.desk-band__dot')).toBeNull();
    expect(document.querySelector('[data-testid="desk-band-name"]')).toBeNull();
    for (const id of ['new-sheet', 'new-note', 'settings', 'board', 'page-action']) expect(q(id), id).toBeNull();
  });

  it('the hidden measuring row carries no labels', async () => {
    await mount();
    expect(document.querySelectorAll('.desk-band__measure .desk-band__label')).toHaveLength(0);
  });

  it('a project in the context does not give the page a project', async () => {
    canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-12', projectId: 'p-one' } } as any);
    await mount();
    expect(document.querySelector('[data-testid="desk-band-name"]')).toBeNull();
    expect(q('new-note')).toBeNull();
  });
});

describe('Back (#1222)', () => {
  const show = (view: string, context: Record<string, unknown> = {}) => canvasState.set({ view, data: {}, context } as any);
  const back = () => q('back');
  let stop: () => void;
  // The backend has the project too: Back never offers one that is gone.
  beforeEach(() => { mockData.projects = [P1, F1, P2] as any; show('home'); stop = history.startDeskHistory(); });
  afterEach(() => { stop(); mockData.projects = []; });

  it('#1222 no history, no button; with history Back is first, names the place, and its title does not', async () => {
    show('kanban', { projectId: 'p-one' });
    await mount();
    expect(back()).toBeNull();
    expect(document.querySelector('[data-measure^="back"]')).toBeNull();
    show('jobs');
    await tick();
    expect(back()!.textContent!.trim()).toBe('Website Redesign');
    expect(back()!.getAttribute('aria-label')).toBe('Back to Website Redesign');
    expect(back()!.getAttribute('title')).toBe('Back (⌘[)');
    expect(document.querySelector('[data-testid="desk-band"] button')).toBe(back());
    expect(back()!.closest('.desk-band__left'), 'a group of its own, before the title').toBeNull();
    expect(document.querySelector('[data-testid="desk-band"]')!.firstElementChild!.contains(back())).toBe(true);
    // The pane-driver finds a control by part of its title: no place is ever in Back's.
    for (const view of ['settings', 'trash', 'all_tasks', 'project_list']) {
      show(view);
      await tick();
      expect(back()!.getAttribute('title')).toMatch(/^Back( \(⌘\[\))?$/);
    }
    expect(back()!.getAttribute('aria-label')).toBe('Back to All Tasks');
    show('home');
    await tick();
    expect(back()).toBeNull();
  });

  it('a press is Back, once, and the name follows a rename', async () => {
    const go = vi.spyOn(history, 'goBackOnDesk').mockResolvedValue(undefined);
    show('kanban', { projectId: 'p-one' });
    show('jobs');
    await mount();
    await fireEvent.click(back()!);
    expect(go).toHaveBeenCalledTimes(1);
    projects.set([{ ...P1, name: 'Site 2027' } as Project, F1, P2]);
    await tick();
    expect(back()!.textContent!.trim()).toBe('Site 2027');
  });

  it('the measuring row has Back\'s three forms, with no text, title, or test id', async () => {
    show('kanban', { projectId: 'p-one' });
    show('jobs');
    await mount();
    const row = document.querySelector('.desk-band__measure') as HTMLElement;
    expect(Array.from(row.querySelectorAll('[data-measure^="back"]')).map((e) => e.getAttribute('data-measure'))).toEqual(['back-words', 'back-floor', 'back-arrow']);
    expect(row.textContent!.trim()).toBe('');
    expect(row.querySelector('[title], [data-testid], button')).toBeNull();
  });

  it('types no size: its room, floor, line, and pull are tokens', () => {
    const src = readFileSync(resolve(__dirname, 'DeskHeader.svelte'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = Array.from(src.matchAll(/[^{}]*\.desk-band__back[^{]*\{([^}]*)\}/g), (m) => m[1]).join('\n');
    for (const token of ['--desk-back-max-width', '--desk-back-words-min', '--desk-back-divider-h']) {
      expect(rules, token).toContain(`var(${token})`);
      expect(readFileSync(resolve(__dirname, '../../app.css'), 'utf-8')).toMatch(new RegExp(`^\\s*${token}:`, 'm'));
    }
    expect(rules.replace(/1px solid/g, '')).not.toMatch(/\d(px|rem|em)\b|#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
