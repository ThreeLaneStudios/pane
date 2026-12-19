/**
 * CanvasRenderer.deskFrame.test.ts: #1139 PR 2 (part of #799, #1130), spec
 * `docs/spec/home-views.md` §42.3 and §42.4.
 *
 * - One rule, not a list: no per-view scroll reset in CanvasRenderer or
 *   DeskFrame, and every view the switch draws is inside DeskFrame (counted from
 *   the source, so a new view cannot skip the frame).
 * - No page sets its own header height, padding, or border: the pages that
 *   adopted the band (the board and the note view) hold none of the old header.
 * - Rendered: the frame is one element across board, note, and project settings;
 *   the Desk spinner is gone; the band is drawn for the board and a note and not
 *   for a page with no project.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import CanvasRenderer from './CanvasRenderer.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, projects } from '$lib/stores/app';
import { mockData } from '../../../vitest-setup';

// The project settings page reads its own commands; everything else goes to the shared mock backend.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any = {}) => {
    switch (cmd) {
      case 'list_categories': return [];
      case 'get_project_settings':
        return { id: 'p-frame', name: 'Frame Project', color: null, category: null, is_favorite: false, description: '' };
      case 'get_project_or_folder':
        return {
          id: 'p-frame', name: 'Frame Project', description: '', color: null, parent_id: null, sort_order: 0,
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

const read = (name: string) => readFileSync(resolve(__dirname, name), 'utf-8');
const strip = (src: string) => src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

describe('one scroll rule, not a list of pages', () => {
  const renderer = strip(read('CanvasRenderer.svelte'));
  const frame = strip(read('DeskFrame.svelte').slice(0, read('DeskFrame.svelte').indexOf('<style')));

  it('neither CanvasRenderer nor DeskFrame resets a scroll position', () => {
    for (const [name, src] of [['CanvasRenderer', renderer], ['DeskFrame', frame]] as const) {
      expect(src, name).not.toMatch(/scrollTop|scrollTo\(|scrollIntoView|settingsPageKey|deskEl/);
    }
  });

  it('the scan can fail: a per-view reset in a sample is caught', () => {
    expect('if (view === "project_config") deskEl.scrollTop = 0;').toMatch(/scrollTop|deskEl/);
  });

  it('every view the switch draws is inside DeskFrame', () => {
    const open = renderer.indexOf('<DeskFrame');
    const close = renderer.indexOf('</DeskFrame>');
    expect(open, 'DeskFrame is used').toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(open);
    const outside = renderer.slice(0, open) + renderer.slice(close);
    const markup = outside.slice(outside.indexOf('<div class="canvas-container">'), outside.indexOf('<style>'));
    // Nothing that draws a page is outside the frame; only the Desk's notice is.
    for (const page of ['ProjectsView', 'DeskNote', 'AllTasksView', 'Trash', 'KanbanBoard', 'Settings', 'ProjectSettings', 'HomeDashboard', 'search-results-view']) {
      expect(markup, `${page} is drawn inside DeskFrame`).not.toContain(page === 'search-results-view' ? page : `<${page}`);
    }
    // Counted from the source: every view branch of the switch is between the tags.
    const inside = renderer.slice(open, close);
    const views = Array.from(renderer.matchAll(/currentCanvasState\.view === '([a-z_]+)'/g)).map((m) => m[1]);
    const drawn = new Set(views.filter((v) => inside.includes(`currentCanvasState.view === '${v}'`)));
    expect(drawn.size).toBe(new Set(views).size);
    expect([...drawn].sort()).toEqual(
      ['all_tasks', 'home', 'kanban', 'note_editor', 'project_config', 'project_list', 'search_results', 'settings', 'trash'].sort(),
    );
  });

  it('the page key is the page\'s identity: view and project, and the query for a search; not the note, not the folder tab', () => {
    const line = renderer.slice(renderer.indexOf('let pageKey'), renderer.indexOf('const SELF_SCROLLING_VIEWS'));
    expect(line).toContain('currentCanvasState.view');
    expect(line).toContain('context.projectId');
    expect(line).toContain('searchQuery');
    expect(line).not.toMatch(/noteId|folderId|noteTitle/);
  });
});

describe('no page sets its own header height, padding, or border (the band is the frame\'s)', () => {
  it('the board and the note view hold none of the old header', () => {
    for (const name of ['KanbanBoard.svelte', 'DeskNote.svelte']) {
      const src = strip(read(name));
      expect(src, name).not.toMatch(/kanban-header|desk-note__header|desk-note__board|project-settings-btn|add-task-btn|add-sheet-btn|sheet-caret|<header/);
      expect(src, name).not.toMatch(/resolveHeaderButtonMode|HEADER_WIDE_THRESHOLD|HEADER_NARROW_THRESHOLD/);
      expect(src, name).not.toMatch(/board-category-dot|loadCategories/);
    }
  });

  it('DeskHeader\'s one band takes its height, padding, and border from the tokens', () => {
    const css = read('DeskHeader.svelte').slice(read('DeskHeader.svelte').indexOf('<style'));
    const rule = /\.desk-band \{[^}]*\}/.exec(css)![0];
    expect(rule).toContain('var(--desk-band-h)');
    expect(rule).toContain('var(--desk-band-pad-x)');
    expect(rule).toContain('var(--desk-band-border)');
    expect(rule.replace(/1px solid/g, '')).not.toMatch(/\d+px/);
  });
});

const stamp = '2026-12-18T00:00:00Z';
const P = { id: 'p-frame', name: 'Frame Project', parent_id: null, sort_order: 0, created_at: stamp, updated_at: stamp, default_folder_id: null, category: null } as any;

async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
    await tick();
  }
}

describe('rendered: the frame outlives the page in it', () => {
  beforeEach(() => {
    mockData.projects = [P] as any;
    mockData.tasks = [];
    projects.set([P]);
    activeNote.set(null);
    vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
    vi.spyOn(api, 'listProjects').mockResolvedValue([P]);
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    projects.set([]);
    activeNote.set(null);
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
  });

  it('is one element across the board, the project settings, and a page with no project; the band is drawn for the board only', async () => {
    render(CanvasRenderer, { props: {} });
    const frame = document.querySelector('[data-testid="desk-frame"]');
    expect(frame, 'mounted before any page').not.toBeNull();
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-frame', projectName: 'Frame Project' } } as any);
    await flush();
    expect(document.querySelector('[data-testid="kanban-board"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="desk-frame"]')).toBe(frame);
    expect(document.querySelectorAll('[data-testid="desk-band"]')).toHaveLength(1);
    expect(document.querySelector('[data-testid="desk-band-new-note"]')).not.toBeNull();
    // The board has no header of its own any more.
    expect(document.querySelector('.kanban-header')).toBeNull();

    canvasState.set({ view: 'all_tasks', data: {}, context: {} } as any);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame"]')).toBe(frame);
    expect(document.querySelector('[data-testid="desk-band-new-note"]'), 'no project, no project buttons').toBeNull();
    expect(document.querySelector('[data-testid="desk-band-settings"]')).toBeNull();

    canvasState.set({ view: 'project_config', data: {}, context: { projectId: 'p-frame' } } as any);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame"]')).toBe(frame);
  });

  it('no centred Desk spinner is drawn while a page loads', async () => {
    let release!: (v: any) => void;
    vi.spyOn(api, 'syncProjectsWithNotebooks').mockReturnValue(new Promise((r) => { release = r; }) as any);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
    await flush();
    expect(document.querySelector('.loading-state')).toBeNull();
    expect(document.querySelector('.loading-spinner')).toBeNull();
    release([P]);
    await flush();
  });

  it('search results shows no "No results" while the search runs', async () => {
    let release!: (v: any) => void;
    vi.spyOn(api, 'searchNotes').mockReturnValue(new Promise((r) => { release = r; }) as any);
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'zebra' } } as any);
    await flush();
    expect(document.body.textContent).not.toContain('No results found');
    expect(document.body.textContent).toContain('Searching...');
    release([]);
    await flush();
    expect(document.body.textContent).toContain('No results found for "zebra"');
  });

  it('a new search is a new page (a new body that starts at the top); the same search keeps its body', async () => {
    vi.spyOn(api, 'searchNotes').mockResolvedValue([]);
    vi.spyOn(api, 'listTasks').mockResolvedValue([]);
    render(CanvasRenderer, { props: {} });
    canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'one' } } as any);
    await flush();
    const first = document.querySelector('[data-testid="desk-frame-body"]');
    canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'one', projectName: 'echo' } } as any);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame-body"]')).toBe(first);
    canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'two' } } as any);
    await flush();
    expect(document.querySelector('[data-testid="desk-frame-body"]')).not.toBe(first);
  });
});
