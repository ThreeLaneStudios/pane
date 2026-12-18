/**
 * #912 Part 2 - folders leave the left menu.
 *
 * The left menu lists categories and projects only. A project row has no
 * folder rows under it and no arrow, and stays highlighted while its board is
 * open on any tab (a folder tab writes context.folderId). Folders are added,
 * renamed, and deleted from the board's tab row (BoardFolderTabs), so the
 * Sidebar calls none of the three folder mutations and its project menu has no
 * "New Folder".
 *
 * The handler that patches $projects on folder events stays here (the tab row
 * builds its list from $projects, and the Sidebar is always mounted), so one
 * test below keeps it pinned.
 *
 * jsdom has no layout and #3190 bans width and position assertions, so the
 * name-column check is a CSS-text pin; the real-engine measurement is in the PR.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import Sidebar from './Sidebar.svelte';
import * as api from '$lib/api';
import { projects, activeNote } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { simulateTauriEvent } from '../../../vitest-setup';
import { EVENT_DATA_CHANGED, ENTITY_FOLDER, REASON_CREATED, REASON_DELETED } from '$lib/refreshEvent';
import type { Project } from '$lib/types';

const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') {
  win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
}
if (typeof win.removeEventListener !== 'function') {
  win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
}
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const row = (over: Record<string, unknown>): Project => ({
  category: null,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  is_system: false,
  is_favorite: false,
  ...over,
}) as any;

const FLAT = row({ id: 'p-flat', name: 'Flat Project', is_favorite: true, default_folder_id: 'f-general' });
const GROUPED = row({ id: 'p-grouped', name: 'Grouped Project', is_favorite: true, category: 'Work' });
const FOLDERS = [
  row({ id: 'f-general', name: 'General', parent_id: FLAT.id }),
  row({ id: 'f-notes', name: 'Meeting Notes', parent_id: FLAT.id }),
  row({ id: 'g-notes', name: 'Quarterly Plans', parent_id: GROUPED.id }),
];

function mount(rows: Project[]) {
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([{ category: 'Work', color: '#336699' }] as any);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue(rows);
  return render(Sidebar, { props: {} });
}

/** Resolves once the canvas leaves home, whatever view it lands on. No timer: the subscription is the wait. */
function waitForLeaveHome(): Promise<void> {
  return new Promise(resolveWhen => {
    const off = canvasState.subscribe(s => {
      if (s.view !== 'home') { queueMicrotask(() => off()); resolveWhen(); }
    });
  });
}

/** Resolves when the store satisfies the predicate. No timer: the subscription is the wait. */
function storeSatisfies(pred: (rows: Project[]) => boolean): Promise<void> {
  return new Promise(resolveWhen => {
    const off = projects.subscribe(rows => {
      if (pred(rows)) { queueMicrotask(() => off()); resolveWhen(); }
    });
  });
}

beforeEach(() => {
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('#912 the left menu lists categories and projects only', () => {
  it('a project that has folders shows no folder row, in the flat list', async () => {
    const { container } = mount([FLAT, ...FOLDERS]);
    await screen.findByText('Flat Project');
    expect(container.querySelectorAll('.folder-item').length).toBe(0);
    expect(container.querySelectorAll('.folders-container').length).toBe(0);
    expect(screen.queryByText('Meeting Notes')).toBeNull();
    expect(screen.queryByText('General')).toBeNull();
  });

  it('a project that has folders shows no folder row, in a category group', async () => {
    const { container } = mount([GROUPED, ...FOLDERS]);
    await screen.findByText('Grouped Project');
    expect(container.querySelector('.ps-cat__projects')).not.toBeNull();
    expect(container.querySelectorAll('.folder-item').length).toBe(0);
    expect(screen.queryByText('Quarterly Plans')).toBeNull();
  });

  it('no "Toggle folders" arrow and no spacer element is rendered, in either list', async () => {
    const flat = mount([FLAT, ...FOLDERS]);
    await screen.findByText('Flat Project');
    expect(screen.queryByLabelText('Toggle folders')).toBeNull();
    expect(flat.container.querySelectorAll('.project-chevron-button').length).toBe(0);
    expect(flat.container.querySelectorAll('.project-chevron-spacer').length).toBe(0);
    cleanup();

    const grouped = mount([GROUPED, ...FOLDERS]);
    await screen.findByText('Grouped Project');
    expect(screen.queryByLabelText('Toggle folders')).toBeNull();
    expect(grouped.container.querySelectorAll('.project-chevron-button').length).toBe(0);
    expect(grouped.container.querySelectorAll('.project-chevron-spacer').length).toBe(0);
  });

  it('project names keep their column: the removed spacer\'s inset is now padding with the same values', () => {
    const css = readFileSync(resolve(__dirname, 'Sidebar.svelte'), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    const body = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    };
    // 20px spacer + 8px margin; 11px margin in grouped lists.
    expect(body('.project-item')).toMatch(/padding-left:\s*28px/);
    expect(body('.ps-cat__projects .project-item')).toMatch(/padding-left:\s*31px/);
  });
});

describe('#912 the project row stays highlighted on any tab', () => {
  it.each([
    ['flat list', FLAT, 'Flat Project'],
    ['category group', GROUPED, 'Grouped Project'],
  ])('%s: the row is active when context.folderId is set', async (_label, project, name) => {
    canvasState.set({
      view: 'kanban',
      data: {},
      context: { projectId: project.id, projectName: name, folderId: 'any-folder-tab', folderName: 'Any' },
    } as any);
    const { container } = mount([FLAT, GROUPED, ...FOLDERS]);
    await screen.findByText(name);
    const active = container.querySelectorAll('.project-item.active');
    expect(active.length).toBe(1);
    expect(active[0].textContent).toContain(name);
  });

  it('a different project is not highlighted', async () => {
    canvasState.set({
      view: 'kanban', data: {},
      context: { projectId: FLAT.id, projectName: 'Flat Project', folderId: 'f-notes' },
    } as any);
    const { container } = mount([FLAT, GROUPED, ...FOLDERS]);
    await screen.findByText('Grouped Project');
    const active = [...container.querySelectorAll('.project-item.active')];
    expect(active.some(el => el.textContent?.includes('Grouped Project'))).toBe(false);
  });
});

describe('#912 the project right-click menu has no New Folder', () => {
  it('lists Open, Set Category, Favorite or Unfavorite, Project Settings, and Delete, and no "New Folder"', async () => {
    const { container } = mount([FLAT, ...FOLDERS]);
    const projectRow = (await screen.findByText('Flat Project')).closest('.project-item') as HTMLElement;
    await fireEvent.contextMenu(projectRow);
    await screen.findByText('Project Settings');
    expect(screen.queryByText('New Folder')).toBeNull();
    for (const label of ['Open', 'Set Category', 'Unfavorite', 'Project Settings', 'Delete']) {
      expect(screen.queryByText(label), label).not.toBeNull();
    }
    expect(container.querySelector('.context-menu')).not.toBeNull();
  });

  it('11: Open lands on the project\'s board with no note open, and no notes_browser state is ever set (#918)', async () => {
    const seen: string[] = [];
    const off = canvasState.subscribe((s) => seen.push(s.view));
    activeNote.set({ meta: { id: 'stale', title: 'Stale' } } as any);
    mount([FLAT, ...FOLDERS]);
    const projectRow = (await screen.findByText('Flat Project')).closest('.project-item') as HTMLElement;
    await fireEvent.contextMenu(projectRow);
    const open = await screen.findByText('Open');
    await fireEvent.click(open);
    await waitForLeaveHome();
    off();
    const state = get(canvasState);
    expect(state.view).toBe('kanban');
    expect(state.context.projectId).toBe('p-flat');
    expect(get(activeNote)).toBeNull();
    expect(seen).not.toContain('notes_browser');
    expect(screen.queryByText('Open'), 'the menu closes').toBeNull();
  });

  it('12: ProjectContextMenu takes onOpen and its Open item has no navigateTo of its own (#918)', () => {
    const menu = readFileSync(resolve(__dirname, 'ProjectContextMenu.svelte'), 'utf-8');
    expect(menu).toMatch(/onOpen\??:\s*\(project: Project\) => void/);
    const open = menu.slice(menu.indexOf('function openProject'), menu.indexOf('async function toggleFavorite'));
    expect(open).toContain('onOpen');
    expect(open).not.toContain('navigateTo');
    expect(open).not.toContain('notes_browser');
    const sidebar = readFileSync(resolve(__dirname, 'Sidebar.svelte'), 'utf-8');
    expect(sidebar).toMatch(/onOpen=\{selectProject\}/);
  });
});

describe('#912 what stays', () => {
  it('a folder created or deleted by an event still reaches $projects (the data-changed handler is kept)', async () => {
    mount([FLAT, FOLDERS[0]]);
    await screen.findByText('Flat Project');
    vi.spyOn(api, 'getProjectOrFolder').mockResolvedValue(FOLDERS[1] as any);

    simulateTauriEvent(EVENT_DATA_CHANGED, {
      entity_id: 'f-notes', entity_type: ENTITY_FOLDER, reason: REASON_CREATED, origin_tag: 'nf-created',
    });
    await storeSatisfies(rows => rows.some(p => p.id === 'f-notes'));
    expect(get(projects).some(p => p.id === 'f-notes')).toBe(true);

    simulateTauriEvent(EVENT_DATA_CHANGED, {
      entity_id: 'f-notes', entity_type: ENTITY_FOLDER, reason: REASON_DELETED, origin_tag: 'nf-deleted',
    });
    await storeSatisfies(rows => !rows.some(p => p.id === 'f-notes'));
    expect(get(projects).some(p => p.id === 'f-notes')).toBe(false);
  });

  it('clicking a root project opens its board (selectProject keeps the root case)', async () => {
    mount([FLAT, ...FOLDERS]);
    const link = (await screen.findByText('Flat Project')).closest('button.project-name-link') as HTMLElement;
    await fireEvent.click(link);
    const state = get(canvasState);
    expect(state.view).toBe('kanban');
    expect(state.context.projectId).toBe(FLAT.id);
  });

  it('the Sidebar source calls none of the three folder mutations', () => {
    const source = readFileSync(resolve(__dirname, 'Sidebar.svelte'), 'utf-8');
    for (const fn of ['createFolder', 'updateFolder', 'deleteFolder']) {
      expect(new RegExp(`\\b${fn}\\s*\\(`).test(source), fn).toBe(false);
    }
  });

  it('ProjectContextMenu has no New Folder item and no onNewFolder prop', () => {
    const source = readFileSync(resolve(__dirname, 'ProjectContextMenu.svelte'), 'utf-8');
    expect(source).not.toMatch(/New Folder/);
    expect(source).not.toMatch(/onNewFolder/);
  });
});
