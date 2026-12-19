/**
 * CanvasRenderer.projectConfigSurvives.test.ts: #1123 amendment 1, item 6 (part
 * of #799), spec `docs/spec/home-views.md` §42.4, §42.5, and §42.7.
 *
 * The loader for `project_config` awaits `listProjects`, and the render gate
 * used to swap the whole view for "Loading..." while it ran, so the project
 * settings page was destroyed and mounted again. Its `onDestroy` clears the
 * board return record, so the gear's record died on the way in: the back link
 * read "All Projects" and the board lost its tab and scroll.
 *
 * These mount the real `CanvasRenderer` with the real `ProjectSettings`, and
 * hold `listProjects` open.
 *
 * PIN means the test passes on the old code too and holds an existing rule.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import CanvasRenderer from './CanvasRenderer.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeProject, projects } from '$lib/stores/app';
import { boardReturn, rememberBoardReturn, clearBoardReturn } from '$lib/stores/boardReturn';
import { mockData } from '../../../vitest-setup';
import type { Project } from '$lib/types';

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

// ProjectSettings reads its own commands (the same answers as
// ProjectSettings.backToBoard.test.ts); everything else goes to the shared mock backend.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any = {}) => {
    switch (cmd) {
      case 'list_categories': return [];
      case 'get_project_settings':
        return { id: 'p-settings', name: 'Settings Project', color: null, category: null, is_favorite: false, description: '' };
      case 'get_project_or_folder':
        return {
          id: 'p-settings', name: 'Settings Project', description: '', color: null, parent_id: null, sort_order: 0,
          created_at: '', updated_at: '', category: null, is_system: false, is_favorite: false, default_folder_id: null,
        };
      case 'get_folders': return [];
      case 'get_hidden_folder_ids': return [];
      case 'list_context_pins': return [];
      case 'get_project_memory': return { exists: false, content: '', word_count: 0, token_estimate: 0, id: '' };
      case 'get_agents': return [];
      case 'ai_list_runtime_connections': return [];
      default: return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
    }
  },
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

const stamp = '2026-12-18T00:00:00Z';
const PROJECT_ID = 'p-settings';
const PROJECT: Project = {
  id: PROJECT_ID, name: 'Settings Project', parent_id: null, sort_order: 0, created_at: stamp, updated_at: stamp,
  default_folder_id: null, category: null, is_system: false, is_favorite: false, description: '', color: null,
} as any;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await tick();
  }
}
// #1139 PR 3: the back link is the Desk band's Board button; the page itself is its `.config-flow`.
const backLink = () => document.querySelector<HTMLElement>('[data-testid="desk-band-board"]');
const settingsPage = () => document.querySelector<HTMLElement>('.config-flow');

beforeEach(() => {
  mockData.projects = [PROJECT] as any;
  projects.set([PROJECT]);
  activeProject.set(null);
  clearBoardReturn();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearBoardReturn();
  projects.set([]);
  activeProject.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

describe('#1123 the project settings page stays mounted while its project loads', () => {
  it('29: the same ProjectSettings node survives the held load, the record is kept, and the back link reads "Board"', async () => {
    const held = deferred<Project[]>();
    const listSpy = vi.spyOn(api, 'listProjects').mockReturnValue(held.promise as any);
    render(CanvasRenderer, { props: {} });
    await flush();

    // The gear's trip: the record, then the Desk moves to the project's settings.
    rememberBoardReturn(PROJECT_ID, 'folder-alpha', { left: 40, top: 7, columns: { cabinet: 90 } });
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID } } as any);
    await flush();
    expect(listSpy, 'the loader is running and held').toHaveBeenCalled();
    await vi.waitFor(() => expect(backLink(), 'the settings page is drawn').not.toBeNull());
    const before = backLink()!;
    const pageBefore = settingsPage()!;
    expect(pageBefore, 'the settings page is drawn').not.toBeNull();
    expect(before.textContent).toContain('Board');
    const record = get(boardReturn);
    expect(record, 'the record is live').toEqual({ projectId: PROJECT_ID, folderId: 'folder-alpha', scroll: { left: 40, top: 7, columns: { cabinet: 90 } } });

    held.resolve([PROJECT]);
    await flush();
    await vi.waitFor(() => expect(get(activeProject)?.id, 'the loader finished').toBe(PROJECT_ID));

    // (a) The same node: the page was never replaced by the loading placeholder.
    expect(backLink(), 'the same back link node').toBe(before);
    expect(settingsPage(), 'the same settings page node').toBe(pageBefore);
    expect(document.body.textContent).not.toContain('Loading...');
    // (b) The record is untouched.
    expect(get(boardReturn)).toEqual(record);
    // (c) The link still reads "Board".
    expect(backLink()!.textContent).toContain('Board');
    expect(backLink()!.textContent).not.toContain('All Projects');
  }, 15000);

  it('29b: PIN: with no record the back link reads "All Projects"', async () => {
    vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    expect(backLink()!.textContent).toContain('All Projects');
    expect(backLink()!.textContent).not.toContain('Board');
  }, 15000);
});

describe('#1123 the other views behind the gate stay as they are', () => {
  // #1139 PR 2 (scope section 6): the Desk spinner and its render gate are deleted, so no view is
  // swapped for "Loading..." any more, and the exclusion list this test pinned has nothing to list.
  // Its job (a loading page is never replaced) is now held by the frame: see 30b and the next test.
  it('30: the Desk spinner and its render gate are gone: no view is excluded from a gate, because there is none', () => {
    const src = readFileSync(resolve(__dirname, 'CanvasRenderer.svelte'), 'utf-8');
    expect(src.split('\n').find((l) => l.includes('{#if isLoading &&'))).toBeUndefined();
    expect(src).not.toContain('loading-state');
    expect(src).not.toContain('loading-spinner');
  });

  it('30b: project_list still shows a loading indication while its load is held, inside a frame that is there and not swapped, and not a blank page', async () => {
    const held = deferred<Project[]>();
    vi.spyOn(api, 'syncProjectsWithNotebooks').mockReturnValue(held.promise as any);
    render(CanvasRenderer, { props: {} });
    const frame = document.querySelector('[data-testid="desk-frame"]');
    expect(frame, 'the frame is mounted before any page').not.toBeNull();
    canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame"]'), 'the same frame, never swapped for a placeholder').toBe(frame);
    expect(frame!.querySelector('[data-testid="desk-frame-body"]'), 'the page is drawn inside the frame').not.toBeNull();
    // The page's own loading line (ProjectsView), not a centred Desk spinner.
    await vi.waitFor(() => expect(frame!.textContent ?? '').toContain('Loading projects...'));
    expect(document.querySelector('.loading-spinner')).toBeNull();
    held.resolve([PROJECT]);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame"]')).toBe(frame);
  }, 15000);
});

describe('#1123 a different project\'s settings page opens fresh, from the top (the Linux smoke, be1c672)', () => {
  const NEW_ID = 'p-created';
  const CREATED: Project = { ...PROJECT, id: NEW_ID, name: 'Marketing Launch' } as any;

  // jsdom has no layout, so the Desk body's scroll position is a plain recorded value on its element.
  function recordScroll(el: HTMLElement) {
    let top = 0;
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
  }

  it('31b: from the new-project form to another project\'s settings (the open menu\'s item): a new page, the Desk is back at the top, nothing from the form is kept', async () => {
    mockData.projects = [PROJECT, CREATED] as any;
    projects.set([PROJECT, CREATED]);
    vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT, CREATED]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_config', data: {}, context: {} } as any);
    await flush();
    const name = await vi.waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[placeholder="Enter project name..."]');
      expect(el, 'the new-project form is drawn').not.toBeNull();
      return el!;
    });
    const frame = document.querySelector<HTMLElement>('[data-testid="desk-frame"]')!;
    const desk = document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;
    recordScroll(desk);
    desk.scrollTop = 519; // "Create Project" sits near the bottom of the form
    const formHeader = document.querySelector<HTMLElement>('.config-flow')!;
    expect(document.body.textContent).toContain('Create a new project');

    // What the open menu's "Open project settings" item does from the form: it reaches another project's settings.
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: NEW_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Project configuration and AI context'));

    // #1130: a new page is a new body (a new scroll box), so it starts at the top by construction;
    // the frame is the same element, never remounted.
    const deskNow = document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;
    expect(deskNow, 'a different body element from the one the form was scrolled in').not.toBe(desk);
    expect(deskNow.scrollTop, 'the new page opens at the top of the Desk').toBe(0);
    expect(document.querySelector('[data-testid="desk-frame"]'), 'the frame is the same element').toBe(frame);
    expect(document.querySelector('.config-flow'), 'a new page, not the form page carried over').not.toBe(formHeader);
    expect(document.body.contains(name), 'the name field of the form is gone').toBe(false);
  }, 15000);

  it('31c: from one project\'s settings to another\'s: the Desk is back at the top', async () => {
    mockData.projects = [PROJECT, CREATED] as any;
    projects.set([PROJECT, CREATED]);
    vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT, CREATED]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    const frame = document.querySelector<HTMLElement>('[data-testid="desk-frame"]')!;
    const desk = document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;
    recordScroll(desk);
    desk.scrollTop = 300;
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: NEW_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    const deskNow = document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;
    expect(deskNow, 'a different body element').not.toBe(desk);
    expect(deskNow.scrollTop).toBe(0);
    expect(document.querySelector('[data-testid="desk-frame"]'), 'the frame is the same element').toBe(frame);
  }, 15000);

  it('31d: PIN: the same project (the gear trip) is not scrolled or replaced when its context is set again', async () => {
    vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    const before = backLink()!;
    const pageBefore = settingsPage()!;
    const frame = document.querySelector<HTMLElement>('[data-testid="desk-frame"]')!;
    const desk = document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;
    recordScroll(desk);
    desk.scrollTop = 120;
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID, projectName: 'Settings Project' } } as any);
    await flush();
    expect(backLink()).toBe(before);
    expect(settingsPage(), 'the same settings page node').toBe(pageBefore);
    // The same body element (same page key), with the place it had.
    expect(document.querySelector('[data-testid="desk-frame-body"]'), 'the same body element').toBe(desk);
    expect(document.querySelector('[data-testid="desk-frame"]'), 'the frame is the same element').toBe(frame);
    expect(desk.scrollTop).toBe(120);
  }, 15000);
});
