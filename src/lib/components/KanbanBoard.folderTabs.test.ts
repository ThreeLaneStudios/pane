/**
 * KanbanBoard.folderTabs.test.ts: #910 (folder tabs with More) and #911 (new
 * cards go into the selected folder), part of #799. Spec home-views.md §42.4.
 *
 * jsdom has no layout, so the wiring tests run with every box at 0 wide (all
 * tabs fit). The tests about More stub box sizes through `stubLayout` and a
 * ResizeObserver whose callbacks the test can fire. Real fit is proven in the
 * c65 real-engine tests and the real-Chrome check, not here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import KanbanBoard from './KanbanBoard.svelte';
import { mountBand } from './_mountBand';
import * as api from '$lib/api';
import * as entityService from '$lib/services/entityService';
import * as navigation from '$lib/services/navigation';
import * as noteService from '$lib/services/noteService';
import { canvasState } from '$lib/stores/canvas';
import { boardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { mockData, simulateTauriEvent } from '../../../vitest-setup';
import { EVENT_DATA_CHANGED, ENTITY_NOTE, REASON_EDITED } from '$lib/refreshEvent';

/** #915: the record now also carries where the board was scrolled (jsdom has no layout, so all zero). */
const BOARD_SCROLL = { left: 0, top: 0, columns: expect.any(Object) };

// Shims the mocked window lacks (see KanbanBoard.editor-survives-reload.test.ts).
const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

// A ResizeObserver the test can fire.
const resizeCallbacks: Array<() => void> = [];
(globalThis as any).ResizeObserver = class {
  constructor(cb: (entries: unknown[]) => void) { resizeCallbacks.push(() => cb([])); }
  observe() {}
  unobserve() {}
  disconnect() {}
};
function fireResize() { resizeCallbacks.forEach(cb => cb()); }

const PROJECT_ID = 'project-tabs';
const NOW = '2026-12-17T00:00:00Z';
const F = {
  alpha: 'folder-alpha',
  beta: 'folder-beta',
  general: 'folder-general',
  sys: 'folder-attachments',
};

function row(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, name, parent_id: PROJECT_ID, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false, ...extra };
}
const PROJECT_ROW = {
  id: PROJECT_ID, name: 'Tabs Project', sort_order: 0, created_at: NOW, updated_at: NOW,
  default_folder_id: F.general,
};
// Listed out of name order on purpose, with a system folder that is never a tab.
function folderRows() {
  return [row(F.general, 'General'), row(F.beta, 'Beta'), row(F.sys, 'Attachments', { is_system: true }), row(F.alpha, 'Alpha')];
}

function card(id: string, title: string, folder: string | null, status: string, sort = 0) {
  return {
    id, title, content_preview: '', status, priority: 'medium', due_date: null,
    project_id: PROJECT_ID, folder_id: folder, parent_id: null, note_type: null, sort_order: sort,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW,
  };
}
function seedCards() {
  mockData.tasks = [
    card('c-a1', 'Alpha one', F.alpha, 'cabinet', 0),
    card('c-a2', 'Alpha two', F.alpha, 'todo'),
    card('c-b1', 'Beta one', F.beta, 'cabinet', 1000),
    card('c-g1', 'General one', F.general, 'review'),
    card('c-n1', 'Loose one', null, 'in_progress'),
  ];
}

// A test that wants a different set of folders calls setProjects before it
// mounts; mountBoard uses that set instead of the default one.
let rowsOverride: any[] | null = null;
function setProjects(rows: any[]) {
  rowsOverride = rows;
  mockData.projects = rows;
  projects.set(rows as any);
}

async function mountBoard(context: Record<string, unknown> = {}, opts: { loadProjects?: boolean } = {}) {
  const rows = rowsOverride ?? [PROJECT_ROW, ...folderRows()];
  mockData.projects = rows as any[];
  projects.set(opts.loadProjects === false ? [] : (rows as any));
  canvasState.set({
    view: 'kanban', data: {},
    context: { projectId: PROJECT_ID, projectName: 'Tabs Project', ...context },
  } as any);
  const result = render(KanbanBoard, { props: {} });
  // #1139: New Note and New Sheet are the Desk band's buttons; they call the board's registered handlers.
  mountBand();
  await vi.waitFor(() => {
    expect(result.container.querySelector('.kanban-columns')).toBeTruthy();
  });
  return result;
}

function tabs(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'));
}
function tabName(t: HTMLElement): string {
  return t.querySelector('.folder-tab-name')?.textContent ?? '';
}
function tabCount(t: HTMLElement): string {
  return t.querySelector('.folder-tab-count')?.textContent ?? '';
}
function tabByName(container: HTMLElement, name: string): HTMLElement {
  const t = tabs(container).find(x => tabName(x) === name);
  expect(t, `a tab named ${name}`).toBeTruthy();
  return t as HTMLElement;
}
function column(container: HTMLElement, title: string): HTMLElement {
  const c = Array.from(container.querySelectorAll<HTMLElement>('.kanban-column'))
    .find(x => x.querySelector('.column-title')?.textContent === title);
  if (!c) throw new Error(`no column ${title}`);
  return c;
}
function columnCount(container: HTMLElement, title: string): number {
  return Number(column(container, title).querySelector('.column-count')?.textContent);
}
function cardTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.pane-card')).map(
    el => (el.textContent ?? '').trim(),
  );
}
function shownTitles(container: HTMLElement): string[] {
  const all = ['Alpha one', 'Alpha two', 'Beta one', 'General one', 'Loose one'];
  const text = cardTitles(container).join('|');
  return all.filter(t => text.includes(t));
}

/** Box sizes for the More tests: the row's width, and each measured tab and More. */
function stubLayout(rowWidth: { value: number }, tabWidth = 100, moreWidth = 60) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    let width = 0;
    if (this.hasAttribute('data-fit-row')) width = rowWidth.value;
    else if (this.dataset.measure === 'tab') width = tabWidth;
    else if (this.dataset.measure === 'more') width = moreWidth;
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
  });
}

beforeEach(() => {
  rowsOverride = null;
  seedCards();
  mockData.noteContents = {};
  mockData.nextId = 1;
  activeNote.set(null);
  activeProject.set(PROJECT_ROW as any);
  resizeCallbacks.length = 0;
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
});

describe('#910 the tab row', () => {
  it('renders a Folders tablist: All cards first and selected, one tab per folder in name order, with counts', async () => {
    const { container } = await mountBoard();
    const list = container.querySelector('[role="tablist"]');
    expect(list?.getAttribute('aria-label')).toBe('Folders');
    const ts = tabs(container);
    expect(ts.map(tabName)).toEqual(['All cards', 'Alpha', 'Beta', 'General']);
    expect(ts.map(tabCount)).toEqual(['5', '2', '1', '1']);
    expect(ts.map(t => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
  });

  it('the columns area is a tabpanel labelled by the selected tab', async () => {
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'Beta'));
    const panel = container.querySelector('[role="tabpanel"]') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.getAttribute('aria-labelledby')).toBe(tabByName(container, 'Beta').id);
    expect(tabByName(container, 'Beta').id).not.toBe('');
  });

  it('one folder: the row shows All cards, that folder, and the "+", and the board is as before', async () => {
    setProjects([PROJECT_ROW, row(F.general, 'General'), row(F.sys, 'Attachments', { is_system: true })]);
    const { container } = await mountBoard();
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'General']);
    expect(container.querySelector('[aria-label="New folder"]')).not.toBeNull();
    expect(container.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(columnCount(container, 'Cabinet')).toBe(2);
    expect(shownTitles(container)).toHaveLength(5);
  });

  it('a project with no folders at all shows All cards with its count, and the "+"', async () => {
    setProjects([PROJECT_ROW]);
    const { container } = await mountBoard();
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs(container).map(tabName)).toEqual(['All cards']);
    expect(tabCount(tabByName(container, 'All cards'))).toBe('5');
    expect(container.querySelector('[aria-label="New folder"]')).not.toBeNull();
  });

  it('clicking a folder tab shows only that folder\'s cards, in every column, and the column counts match', async () => {
    const { container } = await mountBoard();
    expect(shownTitles(container)).toHaveLength(5);
    await fireEvent.click(tabByName(container, 'Alpha'));
    expect(shownTitles(container).sort()).toEqual(['Alpha one', 'Alpha two']);
    expect(columnCount(container, 'Cabinet')).toBe(1);
    expect(columnCount(container, 'To Do')).toBe(1);
    expect(columnCount(container, 'In Progress')).toBe(0);
    expect(columnCount(container, 'Review')).toBe(0);
    expect(columnCount(container, 'Done')).toBe(0);
    expect(tabByName(container, 'Alpha').getAttribute('aria-selected')).toBe('true');
    expect(tabByName(container, 'All cards').getAttribute('aria-selected')).toBe('false');
    // Back to All cards: every card, including the one with no folder.
    await fireEvent.click(tabByName(container, 'All cards'));
    expect(shownTitles(container)).toHaveLength(5);
    expect(columnCount(container, 'In Progress')).toBe(1);
  });

  it('a tab\'s column counts add up to the number on the tab', async () => {
    const { container } = await mountBoard();
    for (const name of ['All cards', 'Alpha', 'Beta', 'General']) {
      await fireEvent.click(tabByName(container, name));
      const sum = ['Cabinet', 'To Do', 'In Progress', 'Review', 'Done']
        .reduce((n, t) => n + columnCount(container, t), 0);
      expect(String(sum)).toBe(tabCount(tabByName(container, name)));
    }
  });

  it('a card with no folder shows under All cards only and is counted there', async () => {
    const { container } = await mountBoard();
    expect(shownTitles(container)).toContain('Loose one');
    expect(tabCount(tabByName(container, 'All cards'))).toBe('5');
    for (const name of ['Alpha', 'Beta', 'General']) {
      await fireEvent.click(tabByName(container, name));
      expect(shownTitles(container)).not.toContain('Loose one');
    }
  });
});

describe('#910 a tab switch does not reload', () => {
  it('a tab switch calls listNotesForKanban zero more times and never shows "Loading tasks..."', async () => {
    const listSpy = vi.spyOn(api, 'listNotesForKanban');
    const foldersSpy = vi.spyOn(api, 'listFolders');
    const { container } = await mountBoard();
    const callsBefore = listSpy.mock.calls.length;
    const foldersBefore = foldersSpy.mock.calls.length;
    expect(callsBefore).toBe(1);
    const columnsBefore = container.querySelector('.kanban-columns');
    const cabinetBefore = column(container, 'Cabinet');

    const seen: string[] = [];
    const mo = new MutationObserver(records => {
      for (const r of records) {
        r.addedNodes.forEach(n => { if ((n.textContent ?? '').includes('Loading tasks...')) seen.push('loading'); });
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    await fireEvent.click(tabByName(container, 'Alpha'));
    await fireEvent.click(tabByName(container, 'Beta'));
    await fireEvent.click(tabByName(container, 'All cards'));
    await tick();
    mo.disconnect();

    expect(listSpy.mock.calls.length).toBe(callsBefore);
    expect(foldersSpy.mock.calls.length).toBe(foldersBefore);
    expect(seen).toEqual([]);
    expect(screen.queryByText('Loading tasks...')).toBeNull();
    expect(container.querySelector('.kanban-columns')).toBe(columnsBefore);
    expect(column(container, 'Cabinet')).toBe(cabinetBefore);
  });

  it('PIN: a tab switch with no note open keeps the columns\' DOM node (the board has no Editor to keep since #917)', async () => {
    const { container } = await mountBoard();
    const columnsBefore = container.querySelector('.kanban-columns');
    const cabinetBefore = column(container, 'Cabinet');
    expect(columnsBefore).toBeTruthy();
    expect(container.querySelector('.kanban-editor-panel')).toBeNull();

    await fireEvent.click(tabByName(container, 'Beta'));
    await tick();

    expect(container.querySelector('.kanban-columns')).toBe(columnsBefore);
    expect(column(container, 'Cabinet')).toBe(cabinetBefore);
    expect(screen.queryByTestId('note-editor')).toBeNull();
    expect(get(activeNote)).toBeNull();
  });

  it('a canvasState write that only changes folderId does not re-run the load, and the same for an unrelated context write', async () => {
    const listSpy = vi.spyOn(api, 'listNotesForKanban');
    await mountBoard();
    expect(listSpy.mock.calls.length).toBe(1);

    canvasState.update(s => ({ ...s, context: { ...s.context, folderId: F.beta, folderName: 'Beta' } }));
    await tick();
    expect(listSpy.mock.calls.length).toBe(1);

    canvasState.update(s => ({ ...s, context: { ...s.context, searchQuery: 'unrelated', noteTitle: 'x' } }));
    await tick();
    expect(listSpy.mock.calls.length).toBe(1);

    // Control: a different project still reloads.
    canvasState.update(s => ({ ...s, context: { ...s.context, projectId: 'some-other-project' } }));
    await tick();
    expect(listSpy.mock.calls.length).toBe(2);
  });

  it('a tab click changes no view, calls navigateTo zero times, and never calls switch_session', async () => {
    const navSpy = vi.spyOn(navigation, 'navigateTo');
    const sessionSpy = vi.spyOn(api, 'switchSession');
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'Beta'));
    await fireEvent.click(tabByName(container, 'Alpha'));
    expect(navSpy).not.toHaveBeenCalled();
    expect(sessionSpy).not.toHaveBeenCalled();
    const s = get(canvasState);
    expect(s.view).toBe('kanban');
    expect(s.context.projectId).toBe(PROJECT_ID);
    expect(s.context.folderId).toBe(F.alpha);
    expect(s.context.folderName).toBe('Alpha');
  });

  it('clicking All cards clears the folder from the context', async () => {
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' });
    await fireEvent.click(tabByName(container, 'All cards'));
    expect(get(canvasState).context.folderId).toBeUndefined();
    expect(get(canvasState).context.folderName).toBeUndefined();
  });
});

describe('#910 the selection', () => {
  it('a board mounted with context.folderId set opens on that tab', async () => {
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' });
    expect(tabByName(container, 'Beta').getAttribute('aria-selected')).toBe('true');
    expect(shownTitles(container)).toEqual(['Beta one']);
  });

  it('a folder id that is not a tab opens on All cards and the context is corrected once projects are loaded', async () => {
    for (const bad of [F.sys, 'folder-of-another-project', 'folder-deleted']) {
      cleanup();
      const { container } = await mountBoard({ folderId: bad, folderName: 'x' });
      expect(tabByName(container, 'All cards').getAttribute('aria-selected')).toBe('true');
      expect(shownTitles(container)).toHaveLength(5);
      await vi.waitFor(() => expect(get(canvasState).context.folderId).toBeUndefined());
    }
  });

  it('with projects not loaded the board shows All cards and leaves the context alone, then honours a valid folder once loaded', async () => {
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' }, { loadProjects: false });
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(shownTitles(container)).toHaveLength(5);
    await tick();
    expect(get(canvasState).context.folderId).toBe(F.beta);

    projects.set([PROJECT_ROW, ...folderRows()] as any);
    await tick();
    expect(get(canvasState).context.folderId).toBe(F.beta);
    expect(tabByName(container, 'Beta').getAttribute('aria-selected')).toBe('true');
    expect(shownTitles(container)).toEqual(['Beta one']);
  });

  it('a folder id with a single-folder project is that tab, selected, with its cards', async () => {
    setProjects([PROJECT_ROW, row(F.general, 'General')]);
    const { container } = await mountBoard({ folderId: F.general, folderName: 'General' });
    expect(tabByName(container, 'General').getAttribute('aria-selected')).toBe('true');
    expect(shownTitles(container)).toEqual(['General one']);
  });

  it('a folder created, renamed, or deleted in $projects while the board is open updates the tabs; deleting the selected folder falls back to All cards', async () => {
    const { container } = await mountBoard();
    // Created.
    projects.set([PROJECT_ROW, ...folderRows(), row('folder-delta', 'Delta')] as any);
    await tick();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Alpha', 'Beta', 'Delta', 'General']);
    expect(tabCount(tabByName(container, 'Delta'))).toBe('0');
    // Renamed.
    projects.set([PROJECT_ROW, ...folderRows().map(f => f.id === F.beta ? { ...f, name: 'Zeta' } : f), row('folder-delta', 'Delta')] as any);
    await tick();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Alpha', 'Delta', 'General', 'Zeta']);
    // Select Zeta, then delete it.
    await fireEvent.click(tabByName(container, 'Zeta'));
    expect(get(canvasState).context.folderId).toBe(F.beta);
    projects.set([PROJECT_ROW, ...folderRows().filter(f => f.id !== F.beta), row('folder-delta', 'Delta')] as any);
    await tick();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Alpha', 'Delta', 'General']);
    expect(tabByName(container, 'All cards').getAttribute('aria-selected')).toBe('true');
    expect(shownTitles(container)).toHaveLength(5);
    await vi.waitFor(() => expect(get(canvasState).context.folderId).toBeUndefined());
  });

  it('a card moved out of the folder by a data-changed event leaves the tab and the count falls; a card moved in joins it', async () => {
    const { container } = await mountBoard({ folderId: F.alpha, folderName: 'Alpha' });
    expect(shownTitles(container).sort()).toEqual(['Alpha one', 'Alpha two']);
    expect(tabCount(tabByName(container, 'Alpha'))).toBe('2');
    expect(tabCount(tabByName(container, 'Beta'))).toBe('1');

    // Move c-a2 out to Beta.
    (mockData.tasks.find((t: any) => t.id === 'c-a2') as any).folder_id = F.beta;
    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: 'c-a2', entity_type: ENTITY_NOTE, reason: REASON_EDITED, origin_tag: 't' });
    await vi.waitFor(() => expect(tabCount(tabByName(container, 'Alpha'))).toBe('1'));
    expect(shownTitles(container)).toEqual(['Alpha one']);
    expect(tabCount(tabByName(container, 'Beta'))).toBe('2');

    // Move it back in.
    (mockData.tasks.find((t: any) => t.id === 'c-a2') as any).folder_id = F.alpha;
    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: 'c-a2', entity_type: ENTITY_NOTE, reason: REASON_EDITED, origin_tag: 't' });
    await vi.waitFor(() => expect(tabCount(tabByName(container, 'Alpha'))).toBe('2'));
    expect(shownTitles(container).sort()).toEqual(['Alpha one', 'Alpha two']);
  });
});

describe('#910 the row\'s items are real buttons carrying their folder id; #912 added the "+" and the tab menu', () => {
  it('every folder tab and every More item carries data-folder-id and is a focusable button', async () => {
    setProjects([PROJECT_ROW, ...['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map((n, i) => row(`f-${i}`, n))]);
    const width = { value: 350 }; // All cards, One, then More (5 under it)
    stubLayout(width);
    const { container } = await mountBoard();
    const folderTabs = tabs(container).filter(t => !t.hasAttribute('data-all-cards'));
    expect(folderTabs.length).toBeGreaterThan(0);
    for (const t of folderTabs) {
      expect(t.tagName).toBe('BUTTON');
      expect(t.getAttribute('data-folder-id')).toMatch(/^f-\d$/);
      expect(t.tabIndex).toBeGreaterThanOrEqual(-1);
    }
    const more = container.querySelector('[aria-label="More folders"]') as HTMLButtonElement;
    expect(more, 'the More button').toBeTruthy();
    expect(more.tagName).toBe('BUTTON');
    await fireEvent.click(more);
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items.length).toBe(5);
    for (const it of items) {
      expect(it.tagName).toBe('BUTTON');
      expect(it.getAttribute('data-folder-id')).toMatch(/^f-\d$/);
    }
  });
});

describe('#910 More and the keyboard', () => {
  const SIX = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
  async function mountSix(width = { value: 350 }) {
    setProjects([PROJECT_ROW, ...SIX.map((n, i) => row(`f-${i}`, n))]);
    stubLayout(width);
    const result = await mountBoard();
    return { ...result, width };
  }
  const moreBtn = (c: HTMLElement) => {
    const b = c.querySelector('[aria-label="More folders"]') as HTMLButtonElement | null;
    expect(b, 'the More button').toBeTruthy();
    return b as HTMLButtonElement;
  };

  it('the folders that do not fit go under More, with the number of folders under it', async () => {
    const { container } = await mountSix();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Alpha']);
    const more = moreBtn(container);
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.textContent).toContain('5');
    await fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(Array.from(container.querySelectorAll('[role="menuitem"]')).map(i => i.querySelector('.folder-more-item-name')?.textContent))
      .toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']);
  });

  it('choosing a folder from More selects it, brings it into the row, and moves focus to its tab', async () => {
    const { container } = await mountSix();
    await fireEvent.click(moreBtn(container));
    const item = container.querySelector('[role="menuitem"][data-folder-id="f-4"]') as HTMLElement;
    await fireEvent.click(item);
    await tick();
    expect(get(canvasState).context.folderId).toBe('f-4');
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Echo']);
    expect(tabByName(container, 'Echo').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabByName(container, 'Echo'));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(moreBtn(container).textContent).toContain('5');
  });

  it('the selected folder stays visible as the row narrows', async () => {
    const { container, width } = await mountSix({ value: 900 });
    expect(tabs(container).map(tabName)).toEqual(['All cards', ...SIX]);
    expect(container.querySelector('[aria-label="More folders"]')).toBeNull();
    await fireEvent.click(tabByName(container, 'Foxtrot'));
    width.value = 350;
    fireResize();
    await tick();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Foxtrot']);
    expect(tabByName(container, 'Foxtrot').getAttribute('aria-selected')).toBe('true');
    expect(moreBtn(container).textContent).toContain('5');
  });

  it('All cards is never under More', async () => {
    const { container } = await mountSix({ value: 10 });
    expect(tabs(container).map(tabName)).toEqual(['All cards']);
    await fireEvent.click(moreBtn(container));
    const names = Array.from(container.querySelectorAll('[role="menuitem"]')).map(i => i.querySelector('.folder-more-item-name')?.textContent);
    expect(names).not.toContain('All cards');
    expect(names).toHaveLength(6);
  });

  it('keyboard: Right, Left, Home, End move and select; the tab with focus is the only one in the tab order', async () => {
    const { container } = await mountSix({ value: 900 });
    const first = tabByName(container, 'All cards');
    first.focus();
    expect(tabs(container).filter(t => t.tabIndex === 0)).toEqual([first]);

    await fireEvent.keyDown(first, { key: 'ArrowRight' });
    await vi.waitFor(() => expect(document.activeElement).toBe(tabByName(container, 'Alpha')));
    expect(tabByName(container, 'Alpha').getAttribute('aria-selected')).toBe('true');
    expect(tabs(container).filter(t => t.tabIndex === 0)).toEqual([tabByName(container, 'Alpha')]);

    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    await vi.waitFor(() => expect(document.activeElement).toBe(first));
    expect(first.getAttribute('aria-selected')).toBe('true');

    // Wraps at the ends.
    await fireEvent.keyDown(first, { key: 'ArrowLeft' });
    await vi.waitFor(() => expect(document.activeElement).toBe(tabByName(container, 'Foxtrot')));
    await fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await vi.waitFor(() => expect(document.activeElement).toBe(first));

    await fireEvent.keyDown(first, { key: 'End' });
    await vi.waitFor(() => expect(document.activeElement).toBe(tabByName(container, 'Foxtrot')));
    await fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    await vi.waitFor(() => expect(document.activeElement).toBe(first));
    expect(get(canvasState).context.folderId).toBeUndefined();
  });

  it('keyboard: from the last visible tab Right moves to More; the More menu opens with Enter and Down, Escape closes it and returns focus, choosing an item selects the folder and moves focus to its tab', async () => {
    const { container } = await mountSix();
    const one = tabByName(container, 'Alpha');
    one.focus();
    await fireEvent.keyDown(one, { key: 'ArrowRight' }); // All cards is first, so this goes to More? No: One is last visible.
    expect(document.activeElement).toBe(moreBtn(container));
    expect(moreBtn(container).tabIndex).toBe(0);
    expect(tabs(container).every(t => t.tabIndex === -1)).toBe(true);

    // Down opens the menu and focuses the first item.
    await fireEvent.keyDown(moreBtn(container), { key: 'ArrowDown' });
    await tick();
    expect(container.querySelector('[role="menu"]')).toBeTruthy();
    expect(moreBtn(container).getAttribute('aria-expanded')).toBe('true');
    const items = () => Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(document.activeElement).toBe(items()[0]);

    await fireEvent.keyDown(items()[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[1]);
    await fireEvent.keyDown(items()[1], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[0]);

    // Escape closes and returns focus to More.
    await fireEvent.keyDown(items()[0], { key: 'Escape' });
    await tick();
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(moreBtn(container));

    // Enter opens it (the button's own click).
    await fireEvent.click(moreBtn(container));
    await tick();
    expect(container.querySelector('[role="menu"]')).toBeTruthy();
    // Choose the third item (Four).
    await fireEvent.click(items()[2]);
    await tick();
    expect(get(canvasState).context.folderId).toBe('f-3');
    expect(document.activeElement).toBe(tabByName(container, 'Delta'));
  });

  it('a click outside closes the More menu', async () => {
    const { container } = await mountSix();
    await fireEvent.click(moreBtn(container));
    expect(container.querySelector('[role="menu"]')).toBeTruthy();
    await fireEvent.pointerDown(document.body);
    await tick();
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('the same inputs give the same row: measuring again does not change what shows', async () => {
    const { container } = await mountSix();
    const before = tabs(container).map(tabName);
    expect(before).toEqual(['All cards', 'Alpha']);
    fireResize(); fireResize();
    await tick();
    expect(tabs(container).map(tabName)).toEqual(before);
  });
});

describe('#910 cabinet reorder on a tab', () => {
  it('cabinet reorder on a folder tab keeps the other folders\' cards in the same relative order in All cards, with no duplicate sort_order', async () => {
    mockData.tasks = [
      card('A1', 'A1', F.alpha, 'cabinet', 0),
      card('X1', 'X1', F.beta, 'cabinet', 1000),
      card('A2', 'A2', F.alpha, 'cabinet', 2000),
      card('X2', 'X2', F.beta, 'cabinet', 3000),
      card('A3', 'A3', F.alpha, 'cabinet', 4000),
    ];
    const reorderSpy = vi.spyOn(entityService, 'reorderNotes').mockResolvedValue(undefined as any);
    const { container } = await mountBoard({ folderId: F.alpha, folderName: 'Alpha' });
    const content = column(container, 'Cabinet').querySelector('.column-content') as HTMLElement;
    const wraps = () => Array.from(content.querySelectorAll<HTMLElement>('.cabinet-drag-wrap'));
    expect(wraps().map(w => w.dataset.cabinetId)).toEqual(['A1', 'A2', 'A3']);

    // Boxes: one 100px slot per shown card.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const idx = this.classList.contains('cabinet-drag-wrap') ? wraps().indexOf(this) : 0;
      const top = idx * 100;
      return { width: 0, height: 100, top, left: 0, right: 0, bottom: top + 100, x: 0, y: top, toJSON() {} } as DOMRect;
    });

    const dataTransfer = { dropEffect: '', effectAllowed: '', setData: vi.fn(), getData: vi.fn() };
    const dragged = wraps()[2].querySelector('[draggable="true"]') as HTMLElement;
    await fireEvent(dragged, Object.assign(new Event('dragstart', { bubbles: true, cancelable: true }), { dataTransfer }));
    await fireEvent(content, Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { clientY: 5, dataTransfer }));
    await fireEvent(content, Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientY: 5, dataTransfer }));

    await vi.waitFor(() => expect(reorderSpy).toHaveBeenCalled());
    const sent = reorderSpy.mock.calls[0][0] as [string, number][];
    // A3 took A1's slot; the Beta cards stayed in theirs; the whole cabinet is renumbered.
    expect(sent.map(([id]) => id)).toEqual(['A3', 'X1', 'A1', 'X2', 'A2']);
    expect(sent.map(([, n]) => n)).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(new Set(sent.map(([, n]) => n)).size).toBe(sent.length);

    // All cards shows the whole cabinet in that order.
    await fireEvent.click(tabByName(container, 'All cards'));
    expect(Array.from(content.querySelectorAll<HTMLElement>('.cabinet-drag-wrap')).map(w => w.dataset.cabinetId))
      .toEqual(['A3', 'X1', 'A1', 'X2', 'A2']);
  });
});

describe('#911 new cards go into the selected folder', () => {
  async function pressCmdN() {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));
  }
  function clickNewNote() { return fireEvent.click(screen.getByTitle('New Note')); }
  function clickNewSheet() { return fireEvent.click(screen.getByTitle('New Sheet')); }

  it('New Note on a folder tab passes that folder', async () => {
    const spy = vi.spyOn(api, 'createNoteInProject');
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'Beta'));
    await clickNewNote();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0][0]).toBe(PROJECT_ID);
    expect(spy.mock.calls[0][1]).toBe(F.beta);
  });

  it('New Sheet on a folder tab passes that folder as folder_id', async () => {
    const spy = vi.spyOn(api, 'createSheet');
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'Alpha'));
    await clickNewSheet();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const req = spy.mock.calls[0][0] as any;
    expect(req.project_id).toBe(PROJECT_ID);
    expect(req.folder_id).toBe(F.alpha);
  });

  it('Cmd+N on a folder tab passes that folder', async () => {
    const spy = vi.spyOn(api, 'createNoteInProject');
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'General'));
    await pressCmdN();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0][1]).toBe(F.general);
  });

  it('on All cards none of the three passes a folder', async () => {
    const noteSpy = vi.spyOn(api, 'createNoteInProject');
    const sheetSpy = vi.spyOn(api, 'createSheet');
    await mountBoard();
    await clickNewNote();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalledTimes(1));
    await pressCmdN();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalledTimes(2));
    await clickNewSheet();
    await vi.waitFor(() => expect(sheetSpy).toHaveBeenCalled());
    expect(noteSpy.mock.calls[0][1]).toBeUndefined();
    expect(noteSpy.mock.calls[1][1]).toBeUndefined();
    expect('folder_id' in (sheetSpy.mock.calls[0][0] as object)).toBe(false);
  });

  it('a stale selected folder at the moment of creating sends no folder', async () => {
    const noteSpy = vi.spyOn(api, 'createNoteInProject');
    const sheetSpy = vi.spyOn(api, 'createSheet');
    // Projects not loaded: the context holds an id the board cannot vouch for.
    await mountBoard({ folderId: F.beta, folderName: 'Beta' }, { loadProjects: false });
    await clickNewNote();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalled());
    await clickNewSheet();
    await vi.waitFor(() => expect(sheetSpy).toHaveBeenCalled());
    expect(noteSpy.mock.calls[0][1]).toBeUndefined();
    expect('folder_id' in (sheetSpy.mock.calls[0][0] as object)).toBe(false);
  });

  it('a system folder id in the context is never sent', async () => {
    const noteSpy = vi.spyOn(api, 'createNoteInProject');
    await mountBoard({ folderId: F.sys, folderName: 'Attachments' });
    await clickNewNote();
    await vi.waitFor(() => expect(noteSpy).toHaveBeenCalled());
    expect(noteSpy.mock.calls[0][1]).toBeUndefined();
  });

  it('creating on a tab records that tab, so Board returns where the card shows', async () => {
    const navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
    clearBoardReturn();
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'Beta'));
    expect(tabCount(tabByName(container, 'Beta'))).toBe('1');
    await clickNewNote();
    await vi.waitFor(() => expect(navSpy).toHaveBeenCalledTimes(1));
    // The new card is in Beta, and the record names Beta, so Board lands on it.
    expect(get(boardReturn)).toEqual({ projectId: PROJECT_ID, folderId: F.beta, scroll: BOARD_SCROLL });
    const made = mockData.tasks.find((t: any) => t.title === 'Untitled');
    expect(made?.folder_id).toBe(F.beta);
    expect((navSpy.mock.calls[0][0] as any).noteId).toBe(made?.id);
  });
});

describe('GUARD (passes before and after): other create paths do not read the board\'s folder tab', () => {
  it('noteService.createNewNote still files into project.default_folder_id and never reads context.folderId', async () => {
    const spy = vi.spyOn(api, 'createNoteInProject');
    activeProject.set(PROJECT_ROW as any);
    canvasState.set({
      view: 'kanban', data: {},
      context: { projectId: PROJECT_ID, projectName: 'Tabs Project', folderId: F.beta, folderName: 'Beta' },
    } as any);
    await noteService.createNewNote();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(PROJECT_ID);
    expect(spy.mock.calls[0][1]).toBe(F.general);
  });
});
