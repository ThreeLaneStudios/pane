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
const backLink = () => document.querySelector<HTMLElement>('.back-link');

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
    expect(before.textContent).toContain('Board');
    const record = get(boardReturn);
    expect(record, 'the record is live').toEqual({ projectId: PROJECT_ID, folderId: 'folder-alpha', scroll: { left: 40, top: 7, columns: { cabinet: 90 } } });

    held.resolve([PROJECT]);
    await flush();
    await vi.waitFor(() => expect(get(activeProject)?.id, 'the loader finished').toBe(PROJECT_ID));

    // (a) The same node: the page was never replaced by the loading placeholder.
    expect(backLink(), 'the same back link node').toBe(before);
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
  it('30: only project_config was added to the exclusion list: all_tasks, trash, notes_browser, note_editor, project_config, and not project_list', () => {
    const src = readFileSync(resolve(__dirname, 'CanvasRenderer.svelte'), 'utf-8');
    const line = src.split('\n').find((l) => l.includes('{#if isLoading &&'));
    expect(line, 'the render gate').toBeTruthy();
    const excluded = Array.from(line!.matchAll(/currentCanvasState\.view !== '([a-z_]+)'/g)).map((m) => m[1]).sort();
    expect(excluded).toEqual(['all_tasks', 'note_editor', 'notes_browser', 'project_config', 'trash']);
  });

  it('30b: PIN: project_list still shows its placeholder while its load is held', async () => {
    const held = deferred<Project[]>();
    vi.spyOn(api, 'syncProjectsWithNotebooks').mockReturnValue(held.promise as any);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
    await flush();
    await vi.waitFor(() => expect(document.querySelector('.loading-state')?.textContent ?? '').toContain('Loading...'));
    held.resolve([PROJECT]);
    await flush();
  }, 15000);
});

describe('#1123 a different project\'s settings page opens fresh, from the top (the Linux smoke, be1c672)', () => {
  const NEW_ID = 'p-created';
  const CREATED: Project = { ...PROJECT, id: NEW_ID, name: 'Marketing Launch' } as any;

  // jsdom has no layout, so the Desk's scroll position is a plain recorded value on its element.
  function recordScroll(el: HTMLElement) {
    let top = 0;
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
  }

  it('31b: from the new-project form to a created project\'s settings: a new page, the Desk is back at the top, nothing from the form is kept', async () => {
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
    const desk = document.querySelector<HTMLElement>('.canvas-content')!;
    recordScroll(desk);
    desk.scrollTop = 519; // "Create Project" sits near the bottom of the form
    const formHeader = document.querySelector<HTMLElement>('.page-header')!;
    (formHeader as any).__formPage = true;
    expect(document.body.textContent).toContain('Create a new project');

    // What ProjectSettings does after create_project resolves.
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: NEW_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Project configuration and AI context'));

    expect(desk.scrollTop, 'the new page opens at the top of the Desk').toBe(0);
    expect(document.querySelector('.page-header'), 'a new page, not the form page carried over').not.toBe(formHeader);
    expect((document.querySelector('.page-header') as any).__formPage, 'nothing of the form page is kept').toBeUndefined();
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
    const desk = document.querySelector<HTMLElement>('.canvas-content')!;
    recordScroll(desk);
    desk.scrollTop = 300;
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: NEW_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    expect(desk.scrollTop).toBe(0);
  }, 15000);

  it('31d: PIN: the same project (the gear trip) is not scrolled or replaced when its context is set again', async () => {
    vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID } } as any);
    await flush();
    await vi.waitFor(() => expect(backLink()).not.toBeNull());
    const before = backLink()!;
    const desk = document.querySelector<HTMLElement>('.canvas-content')!;
    recordScroll(desk);
    desk.scrollTop = 120;
    canvasState.set({ view: 'project_config', data: {}, context: { projectId: PROJECT_ID, projectName: 'Settings Project' } } as any);
    await flush();
    expect(backLink()).toBe(before);
    expect(desk.scrollTop).toBe(120);
  }, 15000);
});
