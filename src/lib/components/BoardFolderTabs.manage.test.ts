/**
 * BoardFolderTabs.manage.test.ts: #912 Part 1 (part of #799), spec
 * home-views.md §42.4. The board's tab row now manages folders: a "+" that
 * creates one, and a menu on each folder tab (right-click, Menu key, or
 * Shift+F10) with Edit Name and Delete Folder.
 *
 * Mounted through KanbanBoard so the selection, `context.folderName`, the card
 * labels, and `$projects` are the real ones. jsdom has no layout, so sizes are
 * stubbed only where a test is about wiring; real placement is proven in the
 * c65 real-engine tests and the real-Chrome check.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import KanbanBoard from './KanbanBoard.svelte';
import BoardFolderTabs from './BoardFolderTabs.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { mockData } from '../../../vitest-setup';

// Shims the mocked window lacks (see KanbanBoard.folderTabs.test.ts).
const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

(globalThis as any).ResizeObserver = class {
  constructor(_cb: (entries: unknown[]) => void) {}
  observe() {}
  unobserve() {}
  disconnect() {}
};

const PROJECT_ID = 'project-tabs';
const NOW = '2026-12-17T00:00:00Z';
const F = { alpha: 'folder-alpha', beta: 'folder-beta', general: 'folder-general', sys: 'folder-attachments' };

function row(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, name, parent_id: PROJECT_ID, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false, ...extra };
}
const PROJECT_ROW = {
  id: PROJECT_ID, name: 'Tabs Project', sort_order: 0, created_at: NOW, updated_at: NOW,
  default_folder_id: F.general,
};
function folderRows() {
  return [row(F.general, 'General'), row(F.beta, 'Beta'), row(F.sys, 'Attachments', { is_system: true }), row(F.alpha, 'Alpha')];
}
function card(id: string, title: string, folder: string | null, status: string) {
  return {
    id, title, content_preview: '', status, priority: 'medium', due_date: null,
    project_id: PROJECT_ID, folder_id: folder, parent_id: null, note_type: null, sort_order: 0,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW,
  };
}

let rowsOverride: any[] | null = null;
function setProjects(rows: any[]) {
  rowsOverride = rows;
  mockData.projects = rows;
  projects.set(rows as any);
}

async function mountBoard(context: Record<string, unknown> = {}) {
  const rows = rowsOverride ?? [PROJECT_ROW, ...folderRows()];
  mockData.projects = rows as any[];
  projects.set(rows as any);
  canvasState.set({
    view: 'kanban', data: {},
    context: { projectId: PROJECT_ID, projectName: 'Tabs Project', ...context },
  } as any);
  const result = render(KanbanBoard, { props: {} });
  await vi.waitFor(() => {
    expect(result.container.querySelector('.kanban-columns')).toBeTruthy();
  });
  return result;
}

const tabs = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'));
const tabName = (t: HTMLElement) => t.querySelector('.folder-tab-name')?.textContent ?? '';
function tabByName(c: HTMLElement, name: string): HTMLElement {
  const t = tabs(c).find(x => tabName(x) === name);
  expect(t, `a tab named ${name}`).toBeTruthy();
  return t as HTMLElement;
}
function plusButton(c: HTMLElement): HTMLButtonElement {
  const real = c.querySelector<HTMLButtonElement>('[data-fit-row] [data-fit-trailing] button[aria-label="New folder"]');
  expect(real, 'the "+" button in the row').not.toBeNull();
  return real as HTMLButtonElement;
}
const menuEl = () => screen.queryByRole('menu', { name: 'Folder actions' });
function menuItem(name: string): HTMLButtonElement {
  const el = screen.queryByRole('menuitem', { name });
  expect(el, `menu item ${name}`).not.toBeNull();
  return el as HTMLButtonElement;
}
const dialog = (name: string) => screen.queryByRole('dialog', { name });
const promptInput = () => screen.getByRole('textbox') as HTMLInputElement;
function alertText(): string | null {
  return screen.queryByRole('alert')?.textContent ?? null;
}
function cardText(c: HTMLElement, title: string): string {
  const el = Array.from(c.querySelectorAll('.pane-card')).find(e => (e.textContent ?? '').includes(title));
  expect(el, `a card titled ${title}`).toBeTruthy();
  return el?.textContent ?? '';
}
const folderIds = () => get(projects).filter(p => p.parent_id === PROJECT_ID).map(p => p.id);

beforeEach(() => {
  rowsOverride = null;
  mockData.tasks = [
    card('c-a1', 'First card', F.alpha, 'cabinet'),
    card('c-b1', 'Beta one', F.beta, 'cabinet'),
    card('c-g1', 'General one', F.general, 'review'),
  ];
  mockData.noteContents = {};
  activeNote.set(null);
  activeProject.set(PROJECT_ROW as any);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  (globalThis as any).innerWidth = 1000;
  (globalThis as any).innerHeight = 800;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
});

describe('#912 the "+" in the row', () => {
  it('the row has a "New folder" button after the last tab, outside the tablist, and one tab stop after the selected tab', async () => {
    const { container } = await mountBoard();
    const plus = plusButton(container);
    const list = container.querySelector('[role="tablist"]') as HTMLElement;
    expect(plus.tagName).toBe('BUTTON');
    expect(plus.getAttribute('type')).toBe('button');
    expect(plus.getAttribute('title')).toBe('New folder');
    expect(plus.closest('[role="tablist"]')).toBeNull();
    expect(list.compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The tablist and the "+" are both inside the one measured row.
    expect(list.parentElement).toBe(plus.closest('[data-fit-row]'));
    // One tab stop in the tablist (the selected tab), then the "+" as a normal stop.
    const stops = tabs(container).filter(t => t.tabIndex === 0);
    expect(stops).toEqual([tabByName(container, 'All cards')]);
    expect(plus.tabIndex).toBe(0);
  });

  it('ArrowRight on the last tab goes to the first tab, never onto the "+"', async () => {
    const { container } = await mountBoard();
    const last = tabByName(container, 'General');
    last.focus();
    await fireEvent.keyDown(last, { key: 'ArrowRight' });
    await tick();
    expect(document.activeElement).toBe(tabByName(container, 'All cards'));
    expect(document.activeElement).not.toBe(plusButton(container));
  });

  it('a project with one folder shows All cards, the folder, and the "+"', async () => {
    setProjects([PROJECT_ROW, row(F.general, 'General')]);
    const { container } = await mountBoard();
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'General']);
    expect(plusButton(container)).toBeTruthy();
  });

  it('is disabled until the project is in $projects', async () => {
    projects.set([]);
    const { container } = render(BoardFolderTabs, {
      props: { folders: [], allCount: 0, counts: new Map(), selectedId: null, onselect: vi.fn(), projectId: PROJECT_ID },
    });
    const plus = container.querySelector('[data-fit-trailing] button') as HTMLButtonElement;
    expect(plus, 'the "+"').not.toBeNull();
    expect(plus.disabled).toBe(true);
    projects.set([PROJECT_ROW, ...folderRows()] as any);
    await tick();
    expect(plus.disabled).toBe(false);
  });

  it('click opens the "New folder" dialog with the field focused; an empty or duplicate name keeps Create off with the reason', async () => {
    const create = vi.spyOn(api, 'createFolder');
    const { container } = await mountBoard();
    await fireEvent.click(plusButton(container));
    expect(dialog('New folder')).not.toBeNull();
    expect(document.activeElement).toBe(promptInput());
    const createBtn = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(createBtn().disabled).toBe(true);

    await fireEvent.input(promptInput(), { target: { value: 'alpha' } });
    expect(alertText()).toBe("A folder named 'alpha' already exists in this project.");
    expect(createBtn().disabled).toBe(true);
    await fireEvent.input(promptInput(), { target: { value: 'attachments' } });
    expect(alertText()).toBe("A folder named 'attachments' already exists in this project.");
    expect(createBtn().disabled).toBe(true);
    await fireEvent.input(promptInput(), { target: { value: 'a/b' } });
    expect(alertText()).toBe('A folder name cannot contain / or \\.');
    expect(createBtn().disabled).toBe(true);
    await fireEvent.input(promptInput(), { target: { value: '   ' } });
    expect(alertText()).toBe('Name cannot be empty.');
    expect(createBtn().disabled).toBe(true);
    await fireEvent.keyDown(promptInput(), { key: 'Enter' });
    expect(create).not.toHaveBeenCalled();
  });

  it('create calls createFolder once, merges the folder into $projects, selects its tab, and does not bounce back to All cards', async () => {
    const delta = row('folder-delta', 'Delta');
    const create = vi.spyOn(api, 'createFolder').mockResolvedValue(delta as any);
    const { container } = await mountBoard();
    // Record, at the moment the selection is written, whether the folder is already known.
    const knownWhenSelected: boolean[] = [];
    const unsub = canvasState.subscribe(s => {
      if (s.context.folderId === 'folder-delta') knownWhenSelected.push(get(projects).some(p => p.id === 'folder-delta'));
    });
    await fireEvent.click(plusButton(container));
    await fireEvent.input(promptInput(), { target: { value: '  Delta ' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await vi.waitFor(() => expect(tabs(container).map(tabName)).toContain('Delta'));
    await tick();
    unsub();

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(PROJECT_ID, 'Delta');
    expect(folderIds()).toContain('folder-delta');
    expect(knownWhenSelected.length).toBeGreaterThan(0);
    expect(knownWhenSelected.every(Boolean)).toBe(true);
    expect(get(canvasState).context.folderId).toBe('folder-delta');
    expect(get(canvasState).context.folderName).toBe('Delta');
    expect(tabByName(container, 'Delta').getAttribute('aria-selected')).toBe('true');
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Alpha', 'Beta', 'Delta', 'General']);
    expect(document.activeElement).toBe(tabByName(container, 'Delta'));
    expect(dialog('New folder')).toBeNull();
  });

  it('a failed create keeps the dialog open with the reason, logs it, and adds nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const create = vi.spyOn(api, 'createFolder')
      .mockRejectedValueOnce("DUPLICATE_FOLDER:folder-x:A folder named 'Delta' already exists in this project.")
      .mockRejectedValueOnce('database is locked');
    const { container } = await mountBoard();
    const before = folderIds();
    await fireEvent.click(plusButton(container));
    await fireEvent.input(promptInput(), { target: { value: 'Delta' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await vi.waitFor(() => expect(alertText()).toBe("A folder named 'Delta' already exists in this project."));
    expect(dialog('New folder')).not.toBeNull();
    expect(folderIds()).toEqual(before);
    expect(get(canvasState).context.folderId).toBeUndefined();

    // Editing the name clears it; a different failure gets the generic line.
    await fireEvent.input(promptInput(), { target: { value: 'Delta 2' } });
    expect(alertText()).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await vi.waitFor(() => expect(alertText()).toBe('Could not save the folder.'));
    expect(create).toHaveBeenCalledTimes(2);
    expect(err).toHaveBeenCalled();
    expect(folderIds()).toEqual(before);
    expect(tabs(container).map(tabName)).not.toContain('Delta 2');
  });

  it('Cancel and Escape close the dialog and return focus to the "+"', async () => {
    const create = vi.spyOn(api, 'createFolder');
    const { container } = await mountBoard();
    const plus = plusButton(container);
    plus.focus();
    await fireEvent.click(plus);
    expect(dialog('New folder')).not.toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await tick();
    expect(dialog('New folder')).toBeNull();
    expect(document.activeElement).toBe(plus);

    await fireEvent.click(plus);
    expect(dialog('New folder')).not.toBeNull();
    await fireEvent.keyDown(promptInput(), { key: 'Escape' });
    await tick();
    expect(dialog('New folder')).toBeNull();
    expect(document.activeElement).toBe(plus);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('#912 the tab menu opens', () => {
  it('right-click on a folder tab opens the menu; nothing opens on All cards', async () => {
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'All cards'));
    expect(menuEl()).toBeNull();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'), { clientX: 120, clientY: 60 });
    expect(menuEl()).not.toBeNull();
    expect(menuItem('Edit Name')).toBeTruthy();
    expect(menuItem('Delete Folder')).toBeTruthy();
  });

  it('the Menu key and Shift+F10 open it from the keyboard alone, and a following contextmenu event does not open a second', async () => {
    const { container } = await mountBoard();
    const alpha = tabByName(container, 'Alpha');
    alpha.focus();
    const prevented = await fireEvent.keyDown(alpha, { key: 'ContextMenu' });
    expect(prevented).toBe(false); // preventDefault was called
    expect(screen.queryAllByRole('menu', { name: 'Folder actions' })).toHaveLength(1);
    await fireEvent.contextMenu(alpha);
    expect(screen.queryAllByRole('menu', { name: 'Folder actions' })).toHaveLength(1);
    await fireEvent.keyDown(menuEl() as HTMLElement, { key: 'Escape' });
    expect(menuEl()).toBeNull();

    alpha.focus();
    await fireEvent.keyDown(alpha, { key: 'F10', shiftKey: true });
    expect(screen.queryAllByRole('menu', { name: 'Folder actions' })).toHaveLength(1);
    await fireEvent.keyDown(menuEl() as HTMLElement, { key: 'Escape' });

    // A bare F10 and the Menu key on All cards open nothing.
    alpha.focus();
    await fireEvent.keyDown(alpha, { key: 'F10' });
    expect(menuEl()).toBeNull();
    const all = tabByName(container, 'All cards');
    await fireEvent.keyDown(all, { key: 'ContextMenu' });
    expect(menuEl()).toBeNull();
  });

  it('the first item has focus; Up, Down, Home, and End move; Escape closes and returns focus to the tab', async () => {
    const { container } = await mountBoard();
    const alpha = tabByName(container, 'Alpha');
    alpha.focus();
    await fireEvent.contextMenu(alpha);
    await tick();
    const edit = menuItem('Edit Name');
    const del = menuItem('Delete Folder');
    expect(document.activeElement).toBe(edit);
    await fireEvent.keyDown(edit, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(del);
    await fireEvent.keyDown(del, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(edit);
    await fireEvent.keyDown(edit, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(del);
    await fireEvent.keyDown(del, { key: 'Home' });
    expect(document.activeElement).toBe(edit);
    await fireEvent.keyDown(edit, { key: 'End' });
    expect(document.activeElement).toBe(del);
    await fireEvent.keyDown(del, { key: 'Escape' });
    await tick();
    expect(menuEl()).toBeNull();
    expect(document.activeElement).toBe(alpha);
  });

  it('a click outside the menu closes it', async () => {
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    expect(menuEl()).not.toBeNull();
    await fireEvent.mouseDown(container.querySelector('.kanban-columns') as HTMLElement);
    expect(menuEl()).toBeNull();
  });

  it('the menu is kept inside the window by measuring its box, not by a guessed size', async () => {
    const { container } = await mountBoard();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isMenu = this.getAttribute('role') === 'menu';
      const w = isMenu ? 200 : 0;
      const h = isMenu ? 90 : 0;
      return { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
    await fireEvent.contextMenu(tabByName(container, 'Alpha'), { clientX: 990, clientY: 790 });
    await tick();
    expect(menuEl(), 'the menu').not.toBeNull();
    const menu = menuEl() as HTMLElement;
    // 1000 wide, 800 high, 200 by 90 box, 8px margin.
    expect(menu.style.left).toBe('792px');
    expect(menu.style.top).toBe('702px');
  });

  it('a folder under More opens the same menu, and the More list closes', async () => {
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
    setProjects([PROJECT_ROW, ...names.map((n, i) => row(`f-${i}`, n)), row(F.general, 'Zulu')]);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      let width = 0;
      if (this.hasAttribute('data-fit-row')) width = 350;
      else if (this.dataset.measure === 'tab') width = 100;
      else if (this.dataset.measure === 'more') width = 60;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
    const { container } = await mountBoard();
    const more = container.querySelector('[aria-label="More folders"]') as HTMLButtonElement;
    expect(more).toBeTruthy();
    await fireEvent.click(more);
    const item = container.querySelector('[role="menuitem"][data-folder-id="f-3"]') as HTMLElement;
    expect(item).toBeTruthy();
    await fireEvent.contextMenu(item);
    await tick();
    expect(menuEl()).not.toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.folder-more-menu')).toBeNull();
    expect(menuItem('Edit Name')).toBeTruthy();
    // Escape returns focus to the More button, since the item is gone.
    await fireEvent.keyDown(menuItem('Edit Name'), { key: 'Escape' });
    await tick();
    expect(document.activeElement).toBe(more);
  });
});

describe('#912 Edit Name', () => {
  it('renames through updateFolder, patches $projects, reorders by name, keeps the selection, and refreshes context.folderName and the card labels', async () => {
    const renamed = row(F.alpha, 'Zeta');
    const update = vi.spyOn(api, 'updateFolder').mockResolvedValue(renamed as any);
    const read = vi.spyOn(api, 'getProjectOrFolder').mockResolvedValue(renamed as any);
    const { container } = await mountBoard({ folderId: F.alpha, folderName: 'Alpha' });
    expect(cardText(container, 'First card')).toContain('Alpha');
    const events: unknown[] = [];
    const onEvent = (e: Event) => events.push(e);
    window.addEventListener('pane-data-changed', onEvent);

    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Edit Name'));
    expect(dialog('Rename folder')).not.toBeNull();
    expect(promptInput().value).toBe('Alpha');
    await fireEvent.input(promptInput(), { target: { value: 'Zeta' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await vi.waitFor(() => expect(tabs(container).map(tabName)).toContain('Zeta'));
    await tick();
    window.removeEventListener('pane-data-changed', onEvent);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(F.alpha, 'Zeta');
    expect(read).toHaveBeenCalledWith(F.alpha);
    expect(events).toHaveLength(0); // update_folder emits nothing: the patch is the frontend's
    expect(get(projects).find(p => p.id === F.alpha)?.name).toBe('Zeta');
    expect(tabs(container).map(tabName)).toEqual(['All cards', 'Beta', 'General', 'Zeta']);
    expect(tabByName(container, 'Zeta').getAttribute('aria-selected')).toBe('true');
    expect(get(canvasState).context.folderId).toBe(F.alpha);
    expect(get(canvasState).context.folderName).toBe('Zeta');
    expect(cardText(container, 'First card')).toContain('Zeta');
    expect(cardText(container, 'First card')).not.toContain('Alpha');
    expect(dialog('Rename folder')).toBeNull();
    expect(document.activeElement).toBe(tabByName(container, 'Zeta'));
  });

  it('renaming a tab that is not selected leaves the selection and context.folderName alone', async () => {
    const renamed = row(F.beta, 'Bravo');
    vi.spyOn(api, 'updateFolder').mockResolvedValue(renamed as any);
    vi.spyOn(api, 'getProjectOrFolder').mockResolvedValue(renamed as any);
    const { container } = await mountBoard({ folderId: F.alpha, folderName: 'Alpha' });
    await fireEvent.contextMenu(tabByName(container, 'Beta'));
    await fireEvent.click(menuItem('Edit Name'));
    await fireEvent.input(promptInput(), { target: { value: 'Bravo' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await vi.waitFor(() => expect(tabs(container).map(tabName)).toContain('Bravo'));
    expect(get(canvasState).context.folderId).toBe(F.alpha);
    expect(get(canvasState).context.folderName).toBe('Alpha');
    expect(tabByName(container, 'Alpha').getAttribute('aria-selected')).toBe('true');
  });

  it('a case-only change is allowed, a sibling name is not, and the folder\'s own id is excluded', async () => {
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Edit Name'));
    const rename = () => screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement;
    await fireEvent.input(promptInput(), { target: { value: 'ALPHA' } });
    expect(alertText()).toBeNull();
    expect(rename().disabled).toBe(false);
    await fireEvent.input(promptInput(), { target: { value: 'beta' } });
    expect(alertText()).toBe("A folder named 'beta' already exists in this project.");
    expect(rename().disabled).toBe(true);
  });

  it('a failed rename keeps the dialog open with the reason and changes nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api, 'updateFolder').mockRejectedValue('Invalid folder name: filesystem name must not be empty');
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Edit Name'));
    await fireEvent.input(promptInput(), { target: { value: 'Gamma' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await vi.waitFor(() => expect(alertText()).toBe('That name cannot be used.'));
    expect(dialog('Rename folder')).not.toBeNull();
    expect(get(projects).find(p => p.id === F.alpha)?.name).toBe('Alpha');
    expect(err).toHaveBeenCalled();
  });
});

describe('#912 Delete Folder', () => {
  const preview = { note_count: 2, sheet_count: 1, default_folder_name: 'Home base' };

  it('asks with the move-to-default message naming the default folder\'s real name, then deletes', async () => {
    const prev = vi.spyOn(api, 'getFolderDeletePreview').mockResolvedValue(preview);
    const del = vi.spyOn(api, 'deleteFolder').mockResolvedValue(undefined as any);
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' });
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Delete Folder'));
    await vi.waitFor(() => expect(screen.queryByText(/will move to Home base/)).not.toBeNull());
    expect(prev).toHaveBeenCalledWith(F.alpha);
    expect(screen.getByText('Delete "Alpha"?')).toBeTruthy();
    expect(screen.getByText('2 notes and 1 sheet will move to Home base. This cannot be undone.')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(tabs(container).map(tabName)).not.toContain('Alpha'));
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith(F.alpha);
    expect(folderIds()).not.toContain(F.alpha);
    // Deleting another folder keeps the selection.
    expect(get(canvasState).context.folderId).toBe(F.beta);
    expect(tabByName(container, 'Beta').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('Delete "Alpha"?')).toBeNull();
  });

  it('if the preview cannot be read the existing fallback sentence is shown and the delete still asks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api, 'getFolderDeletePreview').mockRejectedValue('nope');
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Delete Folder'));
    await vi.waitFor(() =>
      expect(screen.queryByText('This will delete the folder. Its contents will move to the default folder. This cannot be undone.')).not.toBeNull());
  });

  it('a failed delete keeps the dialog open with the error and leaves the tab', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api, 'getFolderDeletePreview').mockResolvedValue(preview);
    vi.spyOn(api, 'deleteFolder').mockRejectedValue('Cannot delete the default folder');
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Delete Folder'));
    await vi.waitFor(() => expect(screen.queryByText(/will move to Home base/)).not.toBeNull());
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.queryByText('Cannot delete the default folder')).not.toBeNull());
    expect(screen.queryByText('Delete "Alpha"?')).not.toBeNull();
    expect(tabs(container).map(tabName)).toContain('Alpha');
    expect(folderIds()).toContain(F.alpha);
  });

  it('deleting the selected folder selects All cards and focuses it', async () => {
    vi.spyOn(api, 'getFolderDeletePreview').mockResolvedValue(preview);
    vi.spyOn(api, 'deleteFolder').mockResolvedValue(undefined as any);
    const { container } = await mountBoard({ folderId: F.alpha, folderName: 'Alpha' });
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Delete Folder'));
    await vi.waitFor(() => expect(screen.queryByText(/will move to Home base/)).not.toBeNull());
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(tabs(container).map(tabName)).not.toContain('Alpha'));
    await tick();
    expect(get(canvasState).context.folderId).toBeUndefined();
    expect(tabByName(container, 'All cards').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabByName(container, 'All cards'));
  });

  it('Cancel on the confirm closes it and deletes nothing', async () => {
    vi.spyOn(api, 'getFolderDeletePreview').mockResolvedValue(preview);
    const del = vi.spyOn(api, 'deleteFolder');
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    await fireEvent.click(menuItem('Delete Folder'));
    await vi.waitFor(() => expect(screen.queryByText(/will move to Home base/)).not.toBeNull());
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Delete "Alpha"?')).toBeNull();
    expect(del).not.toHaveBeenCalled();
  });

  it('the default folder\'s Delete is disabled, shows its reason as text, and does nothing', async () => {
    const del = vi.spyOn(api, 'deleteFolder');
    const prev = vi.spyOn(api, 'getFolderDeletePreview');
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'General'));
    const item = menuItem('Delete Folder');
    expect(item.disabled).toBe(true);
    const reason = 'This is the default folder. Choose a different default in project settings to delete it.';
    expect(item.getAttribute('title')).toBe(reason);
    // The reason is also a visible line, not only a tooltip.
    const line = screen.queryByText(reason, { selector: '[data-testid="folder-menu-delete-reason"]' });
    expect(line, 'the visible reason line').not.toBeNull();
    await fireEvent.click(item);
    expect(del).not.toHaveBeenCalled();
    expect(prev).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete "General"?')).toBeNull();
    // Another folder shows no reason line.
    await fireEvent.keyDown(menuEl() as HTMLElement, { key: 'Escape' });
    await fireEvent.contextMenu(tabByName(container, 'Alpha'));
    expect(screen.queryByTestId('folder-menu-delete-reason')).toBeNull();
  });

  it('with the menu open no title in the row says "Settings" with a capital S (the driver matches that text once, elsewhere)', async () => {
    const { container } = await mountBoard();
    await fireEvent.contextMenu(tabByName(container, 'General'));
    const titled = Array.from(document.querySelectorAll('[title]'))
      .filter(el => (el.getAttribute('title') ?? '').includes('Settings'));
    expect(titled).toHaveLength(0);
    const lower = Array.from(document.querySelectorAll('[title]'))
      .filter(el => (el.getAttribute('title') ?? '').includes('project settings'));
    // The gear says "Project settings" (capital P, small s); the menu's reason says "project settings".
    expect(lower.some(el => el.getAttribute('role') === 'menuitem' || el.closest('[role="menu"]'))).toBe(true);
  });
});

describe('#912 the folder mutations have one home', () => {
  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) sourceFiles(p, out);
      else if (/\.(svelte|ts)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
    }
    return out;
  }

  it('only BoardFolderTabs and Sidebar call createFolder, updateFolder, and deleteFolder', () => {
    const root = join(process.cwd(), 'src');
    const callers: Record<string, string[]> = { createFolder: [], updateFolder: [], deleteFolder: [] };
    for (const file of sourceFiles(root)) {
      if (file.endsWith(join('lib', 'api.ts'))) continue;
      const text = readFileSync(file, 'utf8');
      for (const fn of Object.keys(callers)) {
        if (new RegExp(`(?<!function\\s)\\b${fn}\\s*\\(`).test(text)) callers[fn].push(file.split('/').pop() as string);
      }
    }
    for (const fn of Object.keys(callers)) {
      expect(callers[fn].sort(), fn).toEqual(['BoardFolderTabs.svelte', 'Sidebar.svelte']);
    }
  });
});
