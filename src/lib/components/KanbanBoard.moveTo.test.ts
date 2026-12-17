/**
 * KanbanBoard.moveTo.test.ts: #914 (part of #799), spec
 * `docs/spec/home-views.md` §42.4. Right-click a card, choose "Move to...", and
 * pick a folder in this project or in another project from the same searchable
 * list the New session window uses. One `move_note` command, no reload.
 *
 * jsdom has no layout, so the menu clamp is proven in the c65 real-engine
 * tests and the real-Chrome check, not here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import KanbanBoard from './KanbanBoard.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { mockData, simulateTauriEvent } from '../../../vitest-setup';
import { EVENT_DATA_CHANGED, ENTITY_NOTE, REASON_MOVED } from '$lib/refreshEvent';

// Every invoke is recorded, then answered by the shared mock.
const { calls, control } = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: any }>,
  control: { failMove: false },
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any = {}) => {
    calls.push({ cmd, args });
    if (cmd === 'move_note' && control.failMove) throw new Error('move refused');
    return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
  },
  convertFileSrc: (p: string) => p,
}));

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const BOARD = 'project-move';
const OTHER = 'project-other';
const NOW = '2026-12-17T00:00:00Z';
const F = { general: 'f-general', alpha: 'f-alpha', beta: 'f-beta', otherOne: 'f-other-one', otherTwo: 'f-other-two' };
const P = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, sort_order: 0, created_at: NOW, updated_at: NOW, ...extra });
const FOLDER = (id: string, name: string, parent: string, extra: Record<string, unknown> = {}) =>
  ({ id, name, parent_id: parent, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false, ...extra });

const ROWS = [
  P(BOARD, 'Move Project', { default_folder_id: F.general }),
  FOLDER(F.general, 'General', BOARD),
  FOLDER(F.alpha, 'Alpha', BOARD),
  FOLDER(F.beta, 'Beta', BOARD),
  FOLDER('f-att', 'Attachments', BOARD, { is_system: true }),
  P(OTHER, 'Other Project'),
  FOLDER(F.otherOne, 'Other One', OTHER),
  FOLDER(F.otherTwo, 'Other Two', OTHER),
  P('p-sys', 'Hidden System', { is_system: true }),
  FOLDER('f-sys', 'Sys Folder', 'p-sys'),
];

function card(id: string, title: string, folder: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id, title, content_preview: '', status, priority: 'high', due_date: null,
    project_id: BOARD, folder_id: folder, parent_id: null, note_type: null, sort_order: 5,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW, ...extra,
  };
}
function seed() {
  mockData.tasks = [
    card('c-g', 'General card', F.general, 'todo'),
    card('c-a', 'Alpha card', F.alpha, 'review'),
    card('c-b', 'Beta card', F.beta, 'todo'),
    card('c-s', 'Sheet card', F.general, 'cabinet', { note_type: 'sheet' }),
  ];
}

async function mountBoard(context: Record<string, unknown> = {}) {
  mockData.projects = ROWS as any[];
  projects.set(ROWS as any);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: BOARD, projectName: 'Move Project', ...context } } as any);
  const result = render(KanbanBoard, { props: {} });
  await vi.waitFor(() => expect(result.container.querySelector('.kanban-columns')).toBeTruthy());
  return result;
}

const cardEl = (c: HTMLElement, title: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('.pane-card')).find((el) => (el.textContent ?? '').includes(title)) ?? null;
const column = (c: HTMLElement, title: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('.kanban-column')).find((x) => x.querySelector('.column-title')?.textContent === title)!;
const columnTitles = (c: HTMLElement, title: string) =>
  Array.from(column(c, title).querySelectorAll('.pane-card')).map((el) => (el.textContent ?? '').trim());
const menuOf = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-testid="card-menu"]');
const tabs = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'));
const tabByName = (c: HTMLElement, name: string) => tabs(c).find((t) => t.querySelector('.folder-tab-name')?.textContent === name)!;
const tabCount = (t: HTMLElement) => t.querySelector('.folder-tab-count')?.textContent;

async function openMenu(c: HTMLElement, title: string) {
  const el = cardEl(c, title);
  expect(el, `card ${title}`).toBeTruthy();
  await fireEvent.contextMenu(el!, { clientX: 120, clientY: 140 });
  await vi.waitFor(() => expect(menuOf(c)).toBeTruthy());
}
async function openMoveList(c: HTMLElement, title: string) {
  await openMenu(c, title);
  const item = Array.from(menuOf(c)!.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent?.trim() === 'Move to...');
  expect(item, 'a "Move to..." item').toBeTruthy();
  await fireEvent.click(item!);
  await vi.waitFor(() => expect(c.querySelector('[data-testid="card-menu"] [role="listbox"]')).toBeTruthy());
}
const options = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[data-testid="card-menu"] [role="option"]'));
const optionByLabel = (c: HTMLElement, label: string) => options(c).find((o) => o.textContent?.trim() === label);
const combo = (c: HTMLElement) => c.querySelector<HTMLInputElement>('[data-testid="card-menu"] input[role="combobox"]');
const writesAfter = (from: number) =>
  calls.slice(from).map((x) => x.cmd).filter((cmd) => !/^(get_|list_|read_|plugin:)/.test(cmd));

beforeEach(() => {
  calls.length = 0;
  control.failMove = false;
  seed();
  mockData.noteContents = {};
  activeNote.set(null);
  activeProject.set(ROWS[0] as any);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
});

describe('#914 Move to... in the card menu', () => {
  it('a card\'s right-click menu has "Move to..." above "Move to Trash"', async () => {
    const { container } = await mountBoard();
    await openMenu(container, 'Beta card');
    const items = Array.from(menuOf(container)!.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((b) => b.textContent?.trim());
    expect(items).toEqual(['Move to...', 'Move to Trash']);
  });

  it('choosing it shows the shared searchable dropdown: this project\'s folders first with the current one disabled, then other projects as headings with their folders', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'General card');
    expect(container.querySelectorAll('[data-testid="card-menu"] [role="combobox"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="card-menu"] [role="listbox"]')).toHaveLength(1);
    const groups = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="card-menu"] [role="group"]'));
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Move Project', 'Other Project']);
    expect(Array.from(groups[0].querySelectorAll('[role="option"]')).map((o) => o.textContent?.trim())).toEqual(['Alpha', 'Beta', 'General']);
    expect(Array.from(groups[1].querySelectorAll('[role="option"]')).map((o) => o.textContent?.trim())).toEqual(['Other One', 'Other Two']);
    // The card's own folder is shown and cannot be chosen; no other option is disabled.
    expect(options(container).filter((o) => o.getAttribute('aria-disabled') === 'true').map((o) => o.textContent?.trim())).toEqual(['General']);
    // System projects, system folders, and the project's own row are not offered.
    const all = options(container).map((o) => o.textContent?.trim());
    for (const bad of ['Attachments', 'Sys Folder', 'Hidden System', 'Move Project', 'Other Project']) expect(all).not.toContain(bad);
  });

  it('the move list is the shared GroupedSearchSelect, mounted always open', () => {
    const menu = readFileSync(resolve(__dirname, 'TaskContextMenu.svelte'), 'utf-8');
    expect(menu).toMatch(/import GroupedSearchSelect from '\.\/GroupedSearchSelect\.svelte'/);
    expect(menu).toMatch(/<GroupedSearchSelect[\s\S]*?alwaysOpen/);
  });

  it('choosing a folder in the same project calls move_note once with the card id, the project id, and the folder id, and sends no other write command', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'General card');
    const from = calls.length;
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(calls.slice(from).some((x) => x.cmd === 'move_note')).toBe(true));
    const moves = calls.filter((x) => x.cmd === 'move_note');
    expect(moves).toHaveLength(1);
    expect(moves[0].args).toEqual({ noteId: 'c-g', targetProjectId: BOARD, targetFolderId: F.alpha });
    expect(writesAfter(from)).toEqual(['move_note']);
  });

  it('the card is patched in place: listNotesForKanban is called zero more times, "Loading tasks..." never shows, the columns container is the same DOM node, and status, priority, and sort_order are unchanged', async () => {
    const listSpy = vi.spyOn(api, 'listNotesForKanban');
    const { container } = await mountBoard();
    const before = listSpy.mock.calls.length;
    const columnsBefore = container.querySelector('.kanban-columns');
    const nodeBefore = cardEl(container, 'General card');
    expect(nodeBefore!.textContent).toContain('HIGH');
    const seen: string[] = [];
    const mo = new MutationObserver((records) => {
      for (const r of records) r.addedNodes.forEach((n) => { if ((n.textContent ?? '').includes('Loading tasks...')) seen.push('loading'); });
    });
    mo.observe(document.body, { childList: true, subtree: true });

    await openMoveList(container, 'General card');
    await fireEvent.click(optionByLabel(container, 'Beta')!);
    await vi.waitFor(() => expect(menuOf(container)).toBeNull());
    await tick();
    mo.disconnect();

    expect(listSpy.mock.calls.length).toBe(before);
    expect(seen).toEqual([]);
    expect(container.textContent).not.toContain('Loading tasks...');
    expect(container.querySelector('.kanban-columns')).toBe(columnsBefore);
    // Same node, same column (status kept), same face (priority kept).
    expect(cardEl(container, 'General card')).toBe(nodeBefore);
    expect(columnTitles(container, 'To Do').some((t) => t.includes('General card'))).toBe(true);
    // The face keeps its priority and status and now names the new folder.
    const face = cardEl(container, 'General card')!.textContent ?? '';
    expect(face).toContain('HIGH');
    expect(face).toContain('To Do');
    expect(face).toContain('Beta');
  });

  it('on a folder tab the moved card leaves the tab and the tab\'s count falls; on All cards it stays', async () => {
    const { container } = await mountBoard();
    await fireEvent.click(tabByName(container, 'General'));
    expect(tabCount(tabByName(container, 'General'))).toBe('2');
    expect(cardEl(container, 'General card')).toBeTruthy();

    await openMoveList(container, 'General card');
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(cardEl(container, 'General card')).toBeNull());
    expect(tabCount(tabByName(container, 'General'))).toBe('1');
    expect(tabCount(tabByName(container, 'Alpha'))).toBe('2');
    expect(tabCount(tabByName(container, 'All cards'))).toBe('4');

    await fireEvent.click(tabByName(container, 'All cards'));
    expect(cardEl(container, 'General card')).toBeTruthy();
    await fireEvent.click(tabByName(container, 'Alpha'));
    expect(cardEl(container, 'General card')).toBeTruthy();
  });

  it('a folder in another project removes the card from this board, and the echo event neither brings it back nor duplicates it', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'Beta card');
    await fireEvent.click(optionByLabel(container, 'Other Two')!);
    await vi.waitFor(() => expect(cardEl(container, 'Beta card')).toBeNull());
    expect(tabCount(tabByName(container, 'All cards'))).toBe('3');

    // The backend's echo: the note now lives in the other project.
    const moved = mockData.tasks.find((t: any) => t.id === 'c-b') as any;
    moved.project_id = OTHER;
    moved.folder_id = F.otherTwo;
    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: 'c-b', entity_type: ENTITY_NOTE, reason: REASON_MOVED, origin_tag: 't' });
    await tick();
    await tick();
    expect(cardEl(container, 'Beta card')).toBeNull();
    expect(tabCount(tabByName(container, 'All cards'))).toBe('3');
  });

  it('the echo of a same-project move leaves exactly one card', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'Alpha card');
    await fireEvent.click(optionByLabel(container, 'Beta')!);
    await vi.waitFor(() => expect(menuOf(container)).toBeNull());
    (mockData.tasks.find((t: any) => t.id === 'c-a') as any).folder_id = F.beta;
    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: 'c-a', entity_type: ENTITY_NOTE, reason: REASON_MOVED, origin_tag: 't' });
    await tick();
    await tick();
    expect(Array.from(container.querySelectorAll('.pane-card')).filter((el) => (el.textContent ?? '').includes('Alpha card'))).toHaveLength(1);
    expect(tabCount(tabByName(container, 'Beta'))).toBe('2');
  });

  it('a sheet moves the same way, through move_note', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'Sheet card');
    await fireEvent.click(optionByLabel(container, 'Other One')!);
    await vi.waitFor(() => expect(calls.some((x) => x.cmd === 'move_note')).toBe(true));
    expect(calls.filter((x) => x.cmd === 'move_note')[0].args).toEqual({ noteId: 'c-s', targetProjectId: OTHER, targetFolderId: F.otherOne });
    await vi.waitFor(() => expect(cardEl(container, 'Sheet card')).toBeNull());
  });

  it('a failed move keeps the list open with an alert and moves nothing', async () => {
    control.failMove = true;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = await mountBoard();
    const nodeBefore = cardEl(container, 'General card');
    await openMoveList(container, 'General card');
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="card-menu"] [role="alert"]')).toBeTruthy());
    expect(container.querySelector('[data-testid="card-menu"] [role="alert"]')!.textContent).toContain('Could not move this card.');
    expect(container.querySelector('[data-testid="card-menu"] [role="listbox"]')).toBeTruthy();
    expect(cardEl(container, 'General card')).toBe(nodeBefore);
    expect(tabCount(tabByName(container, 'Alpha'))).toBe('1');
    expect(tabCount(tabByName(container, 'General'))).toBe('2');
    expect(errSpy).toHaveBeenCalled();
    // The user can try again once the failure clears.
    control.failMove = false;
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(menuOf(container)).toBeNull());
    expect(tabCount(tabByName(container, 'Alpha'))).toBe('2');
  });

  it('typing filters across folder and project names; no match shows the empty line', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'General card');
    const input = combo(container)!;
    await fireEvent.input(input, { target: { value: 'other' } });
    expect(options(container).map((o) => o.textContent?.trim())).toEqual(['Other One', 'Other Two']);
    await fireEvent.input(input, { target: { value: 'ALP' } });
    expect(options(container).map((o) => o.textContent?.trim())).toEqual(['Alpha']);
    await fireEvent.input(input, { target: { value: 'zzz' } });
    expect(options(container)).toHaveLength(0);
    expect(container.querySelector('[data-testid="card-menu"] [role="listbox"]')!.textContent).toContain('No folder matches "zzz"');
  });

  it('keyboard: the field has focus on open; Down, Up, and Enter choose; Escape closes the menu and puts focus back on the card; after a move that removes the card, focus is on the selected tab or the board, never on body', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'General card');
    const input = combo(container)!;
    expect(document.activeElement).toBe(input);

    // Escape closes the menu and returns focus to the card that opened it.
    await fireEvent.keyDown(input, { key: 'Escape' });
    await vi.waitFor(() => expect(menuOf(container)).toBeNull());
    expect(document.activeElement).toBe(cardEl(container, 'General card'));

    // Down, Down, Up, Enter picks the second enabled row (Beta; General is skipped at the end).
    await openMoveList(container, 'General card');
    const field = combo(container)!;
    await fireEvent.keyDown(field, { key: 'ArrowDown' });
    await fireEvent.keyDown(field, { key: 'ArrowDown' });
    await fireEvent.keyDown(field, { key: 'ArrowUp' });
    await fireEvent.keyDown(field, { key: 'Enter' });
    await vi.waitFor(() => expect(calls.some((x) => x.cmd === 'move_note')).toBe(true));
    expect(calls.filter((x) => x.cmd === 'move_note')[0].args.targetFolderId).toBe(F.beta);

    // A move that removes the card from the tab it was on: focus goes to the selected tab.
    await fireEvent.click(tabByName(container, 'Beta'));
    await openMoveList(container, 'Beta card');
    await fireEvent.keyDown(combo(container)!, { key: 'ArrowDown' });
    await fireEvent.keyDown(combo(container)!, { key: 'Enter' });
    await vi.waitFor(() => expect(cardEl(container, 'Beta card')).toBeNull());
    await tick();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(tabByName(container, 'Beta'));
  });

  it('moving the card that is open in the side panel clears the panel', async () => {
    const { container } = await mountBoard();
    await fireEvent.click(cardEl(container, 'General card')!);
    await vi.waitFor(() => expect(get(activeNote)?.meta.id).toBe('c-g'));
    await openMoveList(container, 'General card');
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(get(activeNote)).toBeNull());
  });

  it('a card open in the panel stays open when a different card moves', async () => {
    const { container } = await mountBoard();
    await fireEvent.click(cardEl(container, 'General card')!);
    await vi.waitFor(() => expect(get(activeNote)?.meta.id).toBe('c-g'));
    await openMoveList(container, 'Beta card');
    await fireEvent.click(optionByLabel(container, 'Alpha')!);
    await vi.waitFor(() => expect(menuOf(container)).toBeNull());
    expect(get(activeNote)?.meta.id).toBe('c-g');
  });

  it('the success message is announced in a polite live region', async () => {
    const { container } = await mountBoard();
    await openMoveList(container, 'General card');
    await fireEvent.click(optionByLabel(container, 'Other Two')!);
    await vi.waitFor(() => {
      const live = container.querySelector('[aria-live="polite"]');
      expect(live?.textContent).toContain('Moved "General card" to Other Project › Other Two');
    });
  });

  it('GUARD (passes before and after): no file in the board\'s move path calls update_note to move a card, the move list has no second combobox markup in KanbanBoard or TaskContextMenu, and the menu copy names no agent', () => {
    const board = readFileSync(resolve(__dirname, 'KanbanBoard.svelte'), 'utf-8');
    const menu = readFileSync(resolve(__dirname, 'TaskContextMenu.svelte'), 'utf-8');
    for (const [name, src] of [['KanbanBoard.svelte', board], ['TaskContextMenu.svelte', menu]] as const) {
      expect(src, `${name} does not move through update_note`).not.toMatch(/update_note\b/);
      expect(src, `${name} has no combobox markup of its own`).not.toMatch(/role=["']combobox["']/);
      expect(src, `${name} has no listbox markup of its own`).not.toMatch(/role=["']listbox["']/);
    }
    const copy = menu.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(copy).not.toMatch(/\b(Claude|GPT|OpenAI|Anthropic|Gemini|Kitteh|Len|Captain|Crew|OpenClaw)\b/);
  });
});
