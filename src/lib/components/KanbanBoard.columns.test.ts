/**
 * KanbanBoard.columns.test.ts (#1262): a project's board shows only the chosen
 * columns. The choice is `kanban:{projectId}:shown` in `ai_settings`, the
 * shown statuses in board order. Fit and layout are proven in c65.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import KanbanBoard from './KanbanBoard.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, projects } from '$lib/stores/app';
import { mockData, simulateTauriEvent } from '../../../vitest-setup';
import { EVENT_DATA_CHANGED, ENTITY_PROJECT, REASON_EDITED } from '$lib/refreshEvent';

/** Set by a test to make the read of the shown columns fail. */
const fail = vi.hoisted(() => ({ shownRead: false }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: { key?: string }) => {
    if (cmd === 'get_ai_setting' && fail.shownRead && args?.key?.endsWith(':shown')) throw new Error('locked');
    return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
  },
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

const win = globalThis.window as any;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
(globalThis as any).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const A = 'project-cols-a';
const B = 'project-cols-b';
const NOW = '2026-12-25T00:00:00Z';
const ALL = ['Cabinet', 'To Do', 'In Progress', 'Review', 'Done'];

function card(id: string, project: string, status: string, folder: string | null = null) {
  return {
    id, title: `${id} title`, content_preview: '', status, priority: 'medium', due_date: null,
    project_id: project, folder_id: folder, parent_id: null, note_type: null, sort_order: 0,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW,
  };
}

function open(projectId: string) {
  canvasState.set({ view: 'kanban', data: {}, context: { projectId, projectName: projectId } });
}

beforeEach(() => {
  fail.shownRead = false;
  mockData.nextId = 1;
  mockData.noteContents = {};
  mockData.aiSettings = {};
  mockData.projects = [
    { id: A, name: 'Alpha', parent_id: null, created_at: NOW, updated_at: NOW },
    { id: B, name: 'Beta', parent_id: null, created_at: NOW, updated_at: NOW },
    { id: 'folder-x', name: 'Extra', parent_id: A, created_at: NOW, updated_at: NOW },
  ];
  mockData.tasks = [
    card('a-todo', A, 'todo'),
    card('a-done', A, 'done'),
    card('a-cab', A, 'cabinet', 'folder-x'),
    card('b-todo', B, 'todo'),
  ];
  projects.set(mockData.projects as any);
  open(A);
  activeNote.set(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The column regions on screen, by name, in board order. */
const regions = () => screen.queryAllByRole('region').map(r => r.getAttribute('aria-label'));
const control = () => screen.getByTitle('Columns shown');
const item = (name: string) => screen.getByRole('menuitemcheckbox', { name: new RegExp(`^${name}`) });
const shownKey = (p: string) => mockData.aiSettings[`kanban:${p}:shown`];

async function ready() {
  await vi.waitFor(() => expect(screen.queryByTitle('Columns shown')).toBeTruthy());
  await vi.waitFor(() => expect(regions().length).toBeGreaterThan(0));
}

describe('KanbanBoard chosen columns (#1262)', () => {
  it('renders only the stored columns, in board order, with the hidden count and Show all', async () => {
    mockData.aiSettings[`kanban:${A}:shown`] = 'todo,cabinet,junk';
    render(KanbanBoard, { props: {} });
    await ready();
    expect(regions()).toEqual(['Cabinet', 'To Do']);
    expect(control().textContent).toContain('Columns: 3 hidden');
    expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy();
  });

  it.each(['', 'junk,nonsense', ',,'])('a bad or empty value (%j) renders all five', async (value) => {
    mockData.aiSettings[`kanban:${A}:shown`] = value;
    render(KanbanBoard, { props: {} });
    await ready();
    expect(regions()).toEqual(ALL);
    expect(control().textContent?.trim()).toBe('Columns');
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
  });

  it('a failed read renders all five and says why', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    fail.shownRead = true;
    render(KanbanBoard, { props: {} });
    await ready();
    expect(regions()).toEqual(ALL);
    expect(err.mock.calls.some(c => String(c[0]).includes('[BOARD-COLUMNS]'))).toBe(true);
  });

  it('unchecking saves the key and hides, writing no card; Show all restores in one click', async () => {
    const status = vi.spyOn(api, 'updateTaskStatus');
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(control());
    // Counts are each column's card count.
    expect(item('To Do').textContent).toContain('1');
    expect(item('Review').textContent).toContain('0');
    await fireEvent.click(item('Review'));
    await fireEvent.click(item('Done'));
    expect(regions()).toEqual(['Cabinet', 'To Do', 'In Progress']);
    expect(item('Done').getAttribute('aria-checked')).toBe('false');
    await vi.waitFor(() => expect(shownKey(A)).toBe('cabinet,todo,in_progress'));
    await fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(regions()).toEqual(ALL);
    await vi.waitFor(() => expect(shownKey(A)).toBe('cabinet,todo,in_progress,review,done'));
    expect(status).not.toHaveBeenCalled();
    expect(mockData.tasks.find(t => t.id === 'a-done')!.status).toBe('done');
  });

  it('the last shown column cannot be unchecked', async () => {
    mockData.aiSettings[`kanban:${A}:shown`] = 'todo';
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(control());
    expect(item('To Do').getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(item('To Do'));
    expect(regions()).toEqual(['To Do']);
    expect(shownKey(A)).toBe('todo');
  });

  it('a newly checked column is expanded, even one that was collapsed', async () => {
    mockData.aiSettings[`kanban:${A}:shown`] = 'todo';
    mockData.aiSettings[`kanban:${A}:done:collapsed`] = 'true';
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(control());
    await fireEvent.click(item('Done'));
    expect(screen.getByRole('region', { name: 'Done' }).className).not.toMatch(/collapsed/);
    expect(screen.getByText('a-done title')).toBeTruthy();
    await vi.waitFor(() => expect(mockData.aiSettings[`kanban:${A}:done:collapsed`]).toBe('false'));
  });

  it('Show all expands the columns that were hidden and leaves a shown collapsed one alone', async () => {
    mockData.aiSettings[`kanban:${A}:shown`] = 'cabinet,todo';
    mockData.aiSettings[`kanban:${A}:todo:collapsed`] = 'true';
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByRole('region', { name: 'Done' }).className).not.toMatch(/collapsed/);
    expect(screen.getByRole('region', { name: 'To Do' }).className).toMatch(/collapsed/);
  });

  it('the menu closes on Escape and gives focus back to its button', async () => {
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(control());
    await fireEvent.keyDown(screen.getByRole('menu', { name: 'Columns' }), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(control());
  });

  it('New folder still gets focus back after Cancel, not the Columns button', async () => {
    render(KanbanBoard, { props: {} });
    await ready();
    const plus = screen.getByRole('button', { name: 'New folder' });
    await fireEvent.click(plus);
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(plus));
  });

  it('a project/edited event rereads the choice and collapse without loading cards again', async () => {
    const load = vi.spyOn(api, 'listNotesForKanban');
    render(KanbanBoard, { props: {} });
    await ready();
    await screen.findByText('a-todo title');
    const loads = load.mock.calls.length;
    const columnsEl = document.querySelector('.kanban-columns');

    // Another project's event: nothing.
    mockData.aiSettings[`kanban:${A}:shown`] = 'done';
    mockData.aiSettings[`kanban:${A}:done:collapsed`] = 'false';
    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: B, entity_type: ENTITY_PROJECT, reason: REASON_EDITED, origin_tag: 't1' });
    await new Promise(r => queueMicrotask(() => r(null)));
    expect(regions()).toEqual(ALL);

    simulateTauriEvent(EVENT_DATA_CHANGED, { entity_id: A, entity_type: ENTITY_PROJECT, reason: REASON_EDITED, origin_tag: 't2' });
    await vi.waitFor(() => expect(regions()).toEqual(['Done']));
    await vi.waitFor(() => expect(screen.getByRole('region', { name: 'Done' }).className).not.toMatch(/collapsed/));
    expect(load.mock.calls.length).toBe(loads);
    expect(screen.queryByText('Loading tasks...')).toBeNull();
    expect(document.querySelector('.kanban-columns')).toBe(columnsEl);
  });

  it('switching folder tab keeps the set; switching project loads that project\'s set', async () => {
    mockData.aiSettings[`kanban:${A}:shown`] = 'cabinet,todo';
    mockData.aiSettings[`kanban:${B}:shown`] = 'review';
    render(KanbanBoard, { props: {} });
    await ready();
    await fireEvent.click(screen.getByRole('tab', { name: /Extra/ }));
    expect(regions()).toEqual(['Cabinet', 'To Do']);
    open(B);
    await vi.waitFor(() => expect(regions()).toEqual(['Review']));
  });
});
