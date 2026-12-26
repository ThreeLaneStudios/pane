/**
 * KanbanBoard.scrollReturn.test.ts: #915 (part of #799), spec home-views.md §42.4.
 * The board returns to its scroll position when the user comes back with
 * "Board" from a card or from the gear, and only then.
 *
 * jsdom has no layout, so the elements get `scrollLeft` and `scrollTop`
 * accessors that keep the value and log every assignment made by the app. The
 * restore is proved by those logs; the real positions are proved in the c65
 * real-engine tests and the real-Chrome check.
 *
 * PIN means the test passes on the old code too and holds an existing rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import KanbanBoard from './KanbanBoard.svelte';
import { mountBand } from './_mountBand';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import {
  boardReturn, clearBoardReturn, rememberBoardReturn, returnToBoard, takeBoardScroll,
  type BoardScroll,
} from '$lib/stores/boardReturn';
import { setEditorSavePromise } from '$lib/stores/editorSave';
import { mockData } from '../../../vitest-setup';

const hold = vi.hoisted(() => ({ collapse: null as null | Promise<void> }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any) => {
    if (cmd === 'get_ai_setting' && String((args as { key?: string })?.key).endsWith(':collapsed') && hold.collapse) await hold.collapse;
    return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
  },
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const PROJECT_ID = 'project-scroll';
const NOW = '2026-12-18T00:00:00Z';
const F = { alpha: 'folder-alpha', beta: 'folder-beta' };
const folder = (id: string, name: string) => ({ id, name, parent_id: PROJECT_ID, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false });
const ROWS = [
  { id: PROJECT_ID, name: 'Scroll Project', sort_order: 0, created_at: NOW, updated_at: NOW, default_folder_id: F.alpha },
  folder(F.alpha, 'Alpha'),
  folder(F.beta, 'Beta'),
];
const card = (id: string, title: string, status: string, folderId: string) => ({
  id, title, content_preview: '', status, priority: 'medium', due_date: null, project_id: PROJECT_ID,
  folder_id: folderId, parent_id: null, note_type: null, sort_order: 0, tags: [], pinned: false,
  word_count: 0, created_at: NOW, updated_at: NOW,
});

// ── scroll accessors ───────────────────────────────────────────────────────
type Pos = { left: number; top: number };
const positions = new WeakMap<Element, Pos>();
let assigned: Array<{ el: Element; prop: 'left' | 'top'; value: number }> = [];
const originals: Record<string, PropertyDescriptor | undefined> = {};
function posOf(el: Element): Pos {
  let p = positions.get(el);
  if (!p) { p = { left: 0, top: 0 }; positions.set(el, p); }
  return p;
}
function installScrollAccessors() {
  for (const [name, key] of [['scrollLeft', 'left'], ['scrollTop', 'top']] as const) {
    originals[name] = Object.getOwnPropertyDescriptor(Element.prototype, name);
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element) { return posOf(this)[key]; },
      set(this: Element, v: number) { posOf(this)[key] = v; assigned.push({ el: this, prop: key, value: v }); },
    });
  }
}
function restoreScrollAccessors() {
  for (const name of ['scrollLeft', 'scrollTop']) {
    if (originals[name]) Object.defineProperty(Element.prototype, name, originals[name]!);
    else delete (Element.prototype as any)[name];
  }
}
/** The test's own scrolling: sets the value without logging it as the app's. */
function scrollTo(el: Element, pos: Partial<Pos>) { Object.assign(posOf(el), pos); }

const COLUMN_ORDER = ['cabinet', 'todo', 'in_progress', 'review', 'done'];
const rowEl = (c: HTMLElement) => c.querySelector<HTMLElement>('.kanban-columns')!;
const contentOf = (c: HTMLElement, status: string) =>
  c.querySelectorAll<HTMLElement>('.kanban-column')[COLUMN_ORDER.indexOf(status)]?.querySelector<HTMLElement>('.column-content') ?? null;

// ── helpers ────────────────────────────────────────────────────────────────
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await tick();
}
const SCROLL: BoardScroll = { left: 120, top: 5, columns: { cabinet: 300, todo: 90 } };

let navSpy: ReturnType<typeof vi.spyOn>;
let release: { tasks: () => void } | null = null;

/** Holds a record for PROJECT_ID the way the Board button does, without moving the view. */
function holdScroll(folderId: string | null, scroll: BoardScroll = SCROLL) {
  rememberBoardReturn(PROJECT_ID, folderId, scroll);
  expect(returnToBoard(PROJECT_ID)).toBe(true);
}

interface MountOpts {
  contextFolder?: string;
  holdTasks?: boolean;
  holdCollapse?: boolean;
  projectsLoaded?: boolean;
}
async function mountBoard(opts: MountOpts = {}) {
  mockData.projects = ROWS as any[];
  projects.set(opts.projectsLoaded === false ? [] : (ROWS as any));
  canvasState.set({
    view: 'kanban', data: {},
    context: { projectId: PROJECT_ID, projectName: 'Scroll Project', ...(opts.contextFolder ? { folderId: opts.contextFolder } : {}) },
  } as any);
}
function renderBoard(opts: MountOpts = {}) {
  let releaseTasks!: () => void;
  if (opts.holdTasks) {
    const gate = new Promise<void>((r) => { releaseTasks = r; });
    vi.spyOn(api, 'listNotesForKanban').mockImplementation(async () => { await gate; return mockData.tasks as any; });
  }
  let releaseCollapse!: () => void;
  hold.collapse = opts.holdCollapse ? new Promise<void>((r) => { releaseCollapse = r; }) : null;
  const result = render(KanbanBoard, { props: {} });
  // #1139: Project settings is the Desk band's button now; the band calls the board's own registered handler.
  mountBand();
  return { ...result, releaseTasks: () => releaseTasks(), releaseCollapse: () => releaseCollapse() };
}
/** The board has its columns and the collapse state, with no timer. */
async function settled(c: HTMLElement) {
  await vi.waitFor(() => expect(c.querySelectorAll('.kanban-column.collapsed')).toHaveLength(1));
  await flush();
}
async function readyBoard(opts: MountOpts = {}) {
  await mountBoard(opts);
  const r = renderBoard(opts);
  await settled(r.container);
  return r;
}
// #1139: the band's button, reached through the real band and the board's registered openSettings.
const gear = (_c: HTMLElement) => document.querySelector<HTMLButtonElement>('[data-testid="desk-band-settings"]')!;
const cardEl = (title: string) => screen.getByText(title).closest('.pane-card') as HTMLElement;
const tabByName = (c: HTMLElement, name: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')).find((t) => t.querySelector('.folder-tab-name')?.textContent === name)!;

const SOURCE = readFileSync(resolve(__dirname, 'KanbanBoard.svelte'), 'utf-8');
const codeOnly = (src: string) => src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
function between(src: string, from: string, to: string): string {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a);
  expect(a, `marker "${from}"`).toBeGreaterThan(-1);
  expect(b, `marker "${to}"`).toBeGreaterThan(a);
  return src.slice(a, b);
}

beforeEach(() => {
  assigned = [];
  installScrollAccessors();
  mockData.tasks = [
    card('c1', 'Cabinet one', 'cabinet', F.alpha),
    card('c2', 'Todo one', 'todo', F.alpha),
    card('c3', 'Todo two', 'todo', F.beta),
  ] as any[];
  mockData.aiSettings = {};
  mockData.noteContents = {};
  activeNote.set(null);
  activeProject.set(ROWS[0] as any);
  clearBoardReturn();
  takeBoardScroll(PROJECT_ID);
  setEditorSavePromise(Promise.resolve());
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
  release = null;
});
afterEach(() => {
  cleanup();
  hold.collapse = null;
  restoreScrollAccessors();
  vi.restoreAllMocks();
  projects.set([]);
  clearBoardReturn();
  takeBoardScroll(PROJECT_ID);
  setEditorSavePromise(Promise.resolve());
});

/** Mounts with a held scroll, waits for the board to settle, returns what the app assigned. */
async function restoreRun(opts: MountOpts & { holderFolder: string | null; scroll?: BoardScroll }) {
  await mountBoard(opts);
  holdScroll(opts.holderFolder, opts.scroll);
  const r = renderBoard(opts);
  await settled(r.container);
  return r;
}

describe('#915 leaving the board writes its scroll into the return record', () => {
  it('7: the gear writes the columns row\'s and each column\'s scroll, keyed by status', async () => {
    const { container } = await readyBoard();
    scrollTo(rowEl(container), { left: 140, top: 6 });
    scrollTo(contentOf(container, 'cabinet')!, { top: 300 });
    scrollTo(contentOf(container, 'todo')!, { top: 90 });
    expect(contentOf(container, 'done')).toBeNull(); // collapsed: no column content
    await fireEvent.click(gear(container));
    expect(get(boardReturn)).toEqual({
      projectId: PROJECT_ID,
      folderId: null,
      scroll: { left: 140, top: 6, columns: { cabinet: 300, todo: 90, in_progress: 0, review: 0 } },
    });
  });

  it('8: leaving by a card writes the same, and nothing else in the file writes a record', async () => {
    const { container } = await readyBoard();
    scrollTo(rowEl(container), { left: 75, top: 0 });
    scrollTo(contentOf(container, 'todo')!, { top: 41 });
    let atNavigate: any = null;
    navSpy.mockImplementation((() => { atNavigate = get(boardReturn); return Promise.resolve({}); }) as any);
    await fireEvent.click(cardEl('Todo one'));
    await flush();
    expect(atNavigate).toEqual({
      projectId: PROJECT_ID,
      folderId: null,
      scroll: { left: 75, top: 0, columns: { cabinet: 0, todo: 41, in_progress: 0, review: 0 } },
    });
    expect(codeOnly(SOURCE).match(/rememberBoardReturn\(/g) ?? []).toHaveLength(1);
    expect(SOURCE).toContain('rememberThisBoard(');
  });

  it('9: PIN: a board that is still loading writes a record with no scroll key', async () => {
    await mountBoard();
    const { container, releaseTasks } = renderBoard({ holdTasks: true });
    await vi.waitFor(() => expect(container.textContent).toContain('Loading tasks...'));
    expect(container.querySelector('.kanban-columns')).toBeNull();
    await fireEvent.click(gear(container));
    expect(Object.keys(get(boardReturn) ?? {}).sort()).toEqual(['folderId', 'projectId']);
    releaseTasks();
  });
});

describe('#915 the restore', () => {
  it('10: the restore waits for the cards, the collapse state, and the projects; the last one sets it', async () => {
    await mountBoard({ projectsLoaded: false });
    holdScroll(null);
    const r = renderBoard({ holdTasks: true, holdCollapse: true, projectsLoaded: false });
    await flush();
    // Bound with no cards yet, loading, collapse and projects pending: nothing is set.
    expect(assigned).toEqual([]);
    r.releaseTasks();
    await vi.waitFor(() => expect(r.container.querySelector('.kanban-columns')).toBeTruthy());
    await flush();
    expect(r.container.querySelectorAll('.column-content').length).toBeGreaterThan(0);
    expect(assigned).toEqual([]); // cards are in; the collapse state and the projects are not
    r.releaseCollapse();
    await settled(r.container);
    expect(assigned).toEqual([]); // the projects are not loaded
    projects.set(ROWS as any);
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    expect(assigned.find((a) => a.el === rowEl(r.container) && a.prop === 'left')?.value).toBe(SCROLL.left);
  });

  it('11: it sets the columns row and each remembered column once the cards render, and not again when the tasks reload', async () => {
    const r = await restoreRun({ holderFolder: null });
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    const row = rowEl(r.container);
    const got = assigned.map((a) => [a.el, a.prop, a.value]);
    expect(got).toEqual(expect.arrayContaining([
      [row, 'left', SCROLL.left],
      [row, 'top', SCROLL.top],
      [contentOf(r.container, 'cabinet'), 'top', 300],
      [contentOf(r.container, 'todo'), 'top', 90],
    ]));
    expect(assigned).toHaveLength(4); // in_progress and review were not remembered
    // A failed trash reloads every card (the board shows its loading state, then rebuilds).
    const listSpy = vi.spyOn(api, 'listNotesForKanban');
    vi.spyOn(api, 'moveToTrash').mockRejectedValue(new Error('no'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await fireEvent.contextMenu(cardEl('Todo one'), { clientX: 10, clientY: 10 });
    await fireEvent.click(screen.getByText('Move to Trash'));
    await fireEvent.click(screen.getAllByText('Move to Trash').at(-1)!);
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await settled(r.container);
    expect(assigned).toHaveLength(4);
  });

  it('12: a remembered status with no column content (collapsed now) is skipped without an error', async () => {
    const err = vi.spyOn(console, 'error');
    const r = await restoreRun({ holderFolder: null, scroll: { left: 10, top: 0, columns: { cabinet: 300, done: 77 } } });
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    expect(contentOf(r.container, 'done')).toBeNull();
    expect(assigned.map((a) => [a.prop, a.value])).toEqual(expect.arrayContaining([['left', 10], ['top', 300]]));
    expect(assigned).toHaveLength(3); // row left, row top, cabinet
    expect(err).not.toHaveBeenCalled();
  });

  it('13: a folder tab that is no longer a tab: the board falls back to All cards and the scroll is not applied', async () => {
    // Control: the same hand-over on a tab that exists is applied.
    const ok = await restoreRun({ holderFolder: F.beta, contextFolder: F.beta });
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    cleanup();
    assigned = [];
    clearBoardReturn();
    takeBoardScroll(PROJECT_ID);
    expect(ok).toBeTruthy();
    const r = await restoreRun({ holderFolder: 'folder-deleted', contextFolder: 'folder-deleted' });
    await flush();
    expect(assigned).toEqual([]);
    expect(r.container.querySelector('.kanban-columns')).toBeTruthy();
  });

  it('14: the user picks another tab before the load ends: the scroll is not applied', async () => {
    const run = async (pickAlpha: boolean) => {
      assigned = [];
      await mountBoard({ contextFolder: F.beta });
      holdScroll(F.beta);
      const r = renderBoard({ holdTasks: true, contextFolder: F.beta });
      await vi.waitFor(() => expect(tabByName(r.container, 'Alpha')).toBeTruthy());
      if (pickAlpha) await fireEvent.click(tabByName(r.container, 'Alpha'));
      r.releaseTasks();
      await settled(r.container);
      await flush();
    };
    // Control: left on the remembered tab, the scroll is applied.
    await run(false);
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    cleanup();
    clearBoardReturn();
    takeBoardScroll(PROJECT_ID);
    await run(true);
    expect(assigned).toEqual([]);
  });

  it('15: PIN: a board opened with nothing in the holder (a sidebar click) sets no scroll', async () => {
    await readyBoard();
    expect(assigned).toEqual([]);
  });

  it('16: the board\'s project changes while mounted: a held scroll is dropped', async () => {
    const run = async (switchProject: boolean) => {
      assigned = [];
      await mountBoard();
      holdScroll(null);
      const r = renderBoard({ holdTasks: true });
      await flush();
      if (switchProject) {
        canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'project-other', projectName: 'Other' } } as any);
      }
      r.releaseTasks();
      await flush();
      await flush();
    };
    // Control: the same mount without the switch applies the scroll.
    await run(false);
    await vi.waitFor(() => expect(assigned.length).toBeGreaterThan(0));
    cleanup();
    clearBoardReturn();
    takeBoardScroll(PROJECT_ID);
    await run(true);
    expect(assigned).toEqual([]);
  });

  it('17: no timer, frame, or numeric scroll literal in the write or the restore, and the restore exists', () => {
    const write = between(SOURCE, '// #915 write: begin', '// #915 write: end');
    const restore = between(SOURCE, '// #915 restore: begin', '// #915 restore: end');
    expect(restore).toContain('scrollLeft');
    // The take is in onMount, before the record is cleared.
    const onMount = between(SOURCE, 'onMount(() => {', 'window.addEventListener(\'pane-new-task\'');
    expect(onMount.indexOf('takeBoardScroll(')).toBeGreaterThan(-1);
    expect(onMount.indexOf('takeBoardScroll(')).toBeLessThan(onMount.indexOf('clearBoardReturn()'));
    for (const part of [write, restore]) {
      const code = codeOnly(part);
      expect(code).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|queueMicrotask/);
      expect(code).not.toMatch(/\b\d+(\.\d+)?\b/);
    }
  });
});
