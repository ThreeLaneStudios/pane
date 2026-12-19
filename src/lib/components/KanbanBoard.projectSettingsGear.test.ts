/**
 * KanbanBoard.projectSettingsGear.test.ts: #913 (part of #799), spec
 * `docs/spec/home-views.md` §42.4. Project settings, the last button of the
 * Desk's header band, opens the project's settings (the board's own handler,
 * registered with the band) and records where the user came from.
 *
 * #1139 PR 2: the 32 by 32 gear icon is now a labelled "Project settings"
 * button in the band, so the pinned size and icon are replaced. Kept: the
 * lower-case title, last position at every step, never in the caret menu, the
 * recorded folder, the disabled/absent case, and the overtaken-trip case.
 *
 * jsdom has no layout, so the band's measured widths are stubbed. Real fit is
 * proven in the c65 real-engine tests and the real-Chrome check.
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
import { mountBand } from './_mountBand';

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

// The band measures its own room and its buttons' boxes. jsdom has no layout, so
// the room is a number the test sets and every button measures a fixed width.
let bandRoom = 5000;
(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
function stubMeasures() {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function () { return bandRoom; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const key = this.getAttribute?.('data-measure') ?? '';
    const width = !key ? 0 : key === 'left' ? 100 : key === 'settings-short' ? 50 : key.endsWith('-icon') || key === 'caret' ? 30 : 100;
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() { return this; } } as DOMRect;
  });
}
/** Three rooms: every label fits; New Sheet as its icon; nothing fits (New Sheet is folded into the caret). */
const ROOM = { full: 5000, icon: 330, menu: 0 } as const;
async function setBandRoom(room: number) {
  bandRoom = room;
  // Any change of what the band names measures again.
  canvasState.update((s) => ({ ...s, context: { ...s.context, projectName: `Gear Project ${room}` } }));
  projects.update((rows) => rows.map((r) => (r.id === PROJECT_ID ? { ...r, name: `Gear Project ${room}` } : r)));
  await tick();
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
  // The band is the Desk frame's, not the board's: mounted beside it.
  mountBand();
  await vi.waitFor(() => expect(result.container.querySelector('.kanban-columns')).toBeTruthy());
  return result;
}
// Project settings is a band button now; the container argument is kept so every call reads as before.
const gearOf = (_c: HTMLElement) => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="desk-band"] button[title="Project settings"]'));

let navSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  bandRoom = ROOM.full;
  stubMeasures();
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

describe('#913 Project settings in the Desk band', () => {
  it('the band has one "Project settings" button, last in the actions and after New Note, at every step the narrow rule takes', async () => {
    const { container } = await mountBoard();
    for (const [step, room] of Object.entries(ROOM)) {
      await setBandRoom(room);
      const gears = gearOf(container);
      expect(gears, `one Project settings in ${step}`).toHaveLength(1);
      const gear = gears[0];
      expect(gear.tagName).toBe('BUTTON');
      expect(gear.getAttribute('aria-label')).toBe('Project settings');
      // The words, never an icon: "Project settings", or "Settings" once the band is narrow (Matt, Dec 19).
      expect(gear.textContent?.trim()).toBe(step === 'full' ? 'Project settings' : 'Settings');
      expect(gear.querySelector('svg')).toBeNull();
      const actions = document.querySelector('.desk-band__actions')!;
      expect(actions.lastElementChild, `last child in ${step}`).toBe(gear);
      const newNote = document.querySelector('[data-testid="desk-band-new-note"]')!;
      expect(newNote.compareDocumentPosition(gear) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(gear.closest('.sheet-caret-menu')).toBeNull();
    }
    // In the fold step the caret is present and opening it does not move Project settings into it.
    const caret = document.querySelector<HTMLElement>('[data-testid="desk-band-caret"]')!;
    expect(caret).toBeTruthy();
    await fireEvent.click(caret);
    expect(document.querySelector('.sheet-caret-menu')).toBeTruthy();
    expect(document.querySelector('.sheet-caret-menu button[title="Project settings"]')).toBeNull();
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

  it('a board with no project has no Project settings (the band shows no project buttons) and nothing navigates', async () => {
    const { container } = await mountBoard({ projectId: undefined, projectName: undefined });
    expect(gearOf(container)).toHaveLength(0);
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
