/**
 * KanbanBoard.projectSettingsGear.test.ts: #913 (part of #799), spec
 * `docs/spec/home-views.md` §42.4. The gear at the right end of the board's
 * header opens the project's settings and records where the user came from.
 *
 * jsdom has no layout, so the header widths are driven by firing the header's
 * ResizeObserver with a width. Real fit is proven in the c65 real-engine tests
 * and the real-Chrome check.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import KanbanBoard from './KanbanBoard.svelte';
import * as api from '$lib/api';
import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { boardReturn, rememberBoardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { mockData } from '../../../vitest-setup';
import { HEADER_WIDE_THRESHOLD, HEADER_NARROW_THRESHOLD } from '$lib/utils/newSheetButtonLayout';

/** #915: the record now also carries where the board was scrolled (jsdom has no layout, so all zero). */
const BOARD_SCROLL = { left: 0, top: 0, columns: expect.any(Object) };

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

// A ResizeObserver the test can fire with a width.
const resizeCallbacks: Array<(width: number) => void> = [];
(globalThis as any).ResizeObserver = class {
  constructor(cb: (entries: unknown[]) => void) {
    resizeCallbacks.push((width) => cb([{ contentRect: { width } }]));
  }
  observe() {}
  unobserve() {}
  disconnect() {}
};
async function setHeaderWidth(width: number) {
  resizeCallbacks.forEach((cb) => cb(width));
  await tick();
}

const PROJECT_ID = 'project-gear';
const NOW = '2026-12-17T00:00:00Z';
const F = { alpha: 'folder-alpha', beta: 'folder-beta' };
const row = (id: string, name: string) => ({ id, name, parent_id: PROJECT_ID, sort_order: 0, created_at: NOW, updated_at: NOW, is_system: false });
const PROJECT_ROW = { id: PROJECT_ID, name: 'Gear Project', sort_order: 0, created_at: NOW, updated_at: NOW, default_folder_id: F.alpha };

async function mountBoard(context: Record<string, unknown> = {}, rows: any[] = [PROJECT_ROW, row(F.alpha, 'Alpha'), row(F.beta, 'Beta')]) {
  mockData.projects = rows;
  projects.set(rows as any);
  mockData.tasks = [];
  canvasState.set({
    view: 'kanban', data: {},
    context: { projectId: PROJECT_ID, projectName: 'Gear Project', ...context },
  } as any);
  const result = render(KanbanBoard, { props: {} });
  await vi.waitFor(() => expect(result.container.querySelector('.kanban-columns')).toBeTruthy());
  return result;
}
const gearOf = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLButtonElement>('.kanban-header button[title="Project settings"]'));

let navSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resizeCallbacks.length = 0;
  clearBoardReturn();
  activeNote.set(null);
  activeProject.set(PROJECT_ROW as any);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearBoardReturn();
  activeNote.set(null);
  projects.set([]);
});

describe('#913 the gear in the board header', () => {
  it('the header has one "Project settings" button, last in the actions and after New Note, at the full, icon, and menu widths', async () => {
    const { container } = await mountBoard();
    const widths: Array<[string, number]> = [
      ['full', HEADER_WIDE_THRESHOLD + 100],
      ['icon', HEADER_NARROW_THRESHOLD + 20],
      ['menu', HEADER_NARROW_THRESHOLD - 100],
    ];
    for (const [mode, width] of widths) {
      await setHeaderWidth(width);
      const gears = gearOf(container);
      expect(gears, `one gear in ${mode} mode`).toHaveLength(1);
      const gear = gears[0];
      expect(gear.tagName).toBe('BUTTON');
      expect(gear.getAttribute('aria-label')).toBe('Project settings');
      const actions = container.querySelector('.kanban-actions')!;
      expect(actions.lastElementChild, `last child in ${mode} mode`).toBe(gear);
      const newNote = container.querySelector('.add-task-btn')!;
      expect(newNote.compareDocumentPosition(gear) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(gear.closest('.sheet-caret-menu')).toBeNull();
    }
    // In menu mode the caret is present and opening it does not move the gear into it.
    const caret = container.querySelector<HTMLElement>('.sheet-caret-btn')!;
    expect(caret).toBeTruthy();
    await fireEvent.click(caret);
    expect(container.querySelector('.sheet-caret-menu')).toBeTruthy();
    expect(container.querySelector('.sheet-caret-menu button[title="Project settings"]')).toBeNull();
    expect(gearOf(container)).toHaveLength(1);
  });

  it('the gear\'s label and title do not contain the capital-S word "Settings", so getByTitle(\'Settings\') stays unique', async () => {
    const { container } = await mountBoard();
    const gear = gearOf(container)[0];
    expect(gear).toBeTruthy();
    expect(gear.title).toBe('Project settings');
    expect(gear.title.includes('Settings')).toBe(false);
    expect((gear.getAttribute('aria-label') ?? '').includes('Settings')).toBe(false);
    // The pane-driver's rule: any element whose title includes "Settings".
    const matching = Array.from(container.querySelectorAll('[title]')).filter((el) => (el.getAttribute('title') ?? '').includes('Settings'));
    expect(matching).toHaveLength(0);
  });

  it('clicking the gear opens project_config for the board\'s project, keeps the open session (no sessionId, no switch_session), and records the project and the effective folder', async () => {
    const switchSpy = vi.spyOn(api, 'switchSession');
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' });
    const gear = gearOf(container)[0];
    expect(gear).toBeTruthy();
    await fireEvent.click(gear);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy.mock.calls[0]).toHaveLength(1);
    expect(navSpy.mock.calls[0][0]).toEqual({ view: 'project_config', projectId: PROJECT_ID });
    expect(Object.keys(navSpy.mock.calls[0][0] as object).sort()).toEqual(['projectId', 'view']);
    expect(switchSpy).not.toHaveBeenCalled();
    expect(get(boardReturn)).toEqual({ projectId: PROJECT_ID, folderId: F.beta, scroll: BOARD_SCROLL });
  });

  it('a folder id that is not a tab is not recorded', async () => {
    const { container } = await mountBoard({ folderId: 'not-a-tab-anywhere' });
    const gear = gearOf(container)[0];
    expect(gear).toBeTruthy();
    await fireEvent.click(gear);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(get(boardReturn)).toEqual({ projectId: PROJECT_ID, folderId: null, scroll: BOARD_SCROLL });
  });

  it('with a one-folder project the row is shown, so the gear records that folder', async () => {
    const { container } = await mountBoard({ folderId: F.alpha }, [PROJECT_ROW, row(F.alpha, 'Alpha')]);
    const gear = gearOf(container)[0];
    expect(gear).toBeTruthy();
    await fireEvent.click(gear);
    expect(get(boardReturn)).toEqual({ projectId: PROJECT_ID, folderId: F.alpha, scroll: BOARD_SCROLL });
  });

  it('the gear is disabled when the board has no project', async () => {
    const { container } = await mountBoard({ projectId: undefined, projectName: undefined });
    const gear = gearOf(container)[0];
    expect(gear).toBeTruthy();
    expect(gear.disabled).toBe(true);
    await fireEvent.click(gear);
    expect(navSpy).not.toHaveBeenCalled();
    expect(get(boardReturn)).toBeNull();
  });

  it('a board mounting clears the return record', async () => {
    boardReturn.set({ projectId: 'some-project', folderId: 'some-folder' });
    rememberBoardReturn('some-project', 'some-folder');
    expect(get(boardReturn)).not.toBeNull();
    await mountBoard();
    expect(get(boardReturn)).toBeNull();
  });
});

describe('#1123 the gear record does not outlive a trip that was overtaken', () => {
  it('21: the gear overtaken by Home leaves no record', async () => {
    navSpy.mockImplementation((async () => {
      canvasState.set({ view: 'home', data: {}, context: {} } as any);
      return {};
    }) as any);
    const { container } = await mountBoard({ folderId: F.beta, folderName: 'Beta' });
    await fireEvent.click(gearOf(container)[0]);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(get(boardReturn)).toBeNull();
  });
});
