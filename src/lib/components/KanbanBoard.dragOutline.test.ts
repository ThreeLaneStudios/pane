/**
 * #1256: a board column is outlined only while a card is being dragged over it.
 * The outline is `.drag-target`. jsdom has no DragEvent, so the events are built
 * from MouseEvent (for `relatedTarget`) with a `dataTransfer` stub.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import KanbanBoard from './KanbanBoard.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { mockData } from '../../../vitest-setup';

const win = globalThis.window as any;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

if (typeof (globalThis as any).ResizeObserver !== 'function') {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const PROJECT_ID = 'project-1256-drag';

function card(id: string, status: string) {
  const stamp = new Date().toISOString();
  return {
    id, title: id, content_preview: '', status, priority: 'medium', due_date: null,
    project_id: PROJECT_ID, folder_id: null, note_type: null, sort_order: 0, tags: [],
    created_at: stamp, updated_at: stamp,
  };
}

beforeEach(() => {
  mockData.tasks = [card('todo-card', 'todo'), card('cabinet-card', 'cabinet')] as any;
  mockData.noteContents = {};
  mockData.nextId = 1;
  mockData.projects = [
    { id: PROJECT_ID, name: 'Drag Project', parent_id: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
  ] as any;
  vi.spyOn(api, 'listFolders').mockResolvedValue([]);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mountBoard() {
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: PROJECT_ID, projectName: 'Drag Project' } } as any);
  const { container } = render(KanbanBoard, { props: {} });
  await vi.waitFor(() => expect(container.querySelectorAll('[draggable="true"]')).toHaveLength(2));
  const column = (status: string) => container.querySelector(`.kanban-column[data-status="${status}"]`) as HTMLElement;
  const source = (status: string) => column(status).querySelector('[draggable="true"]') as HTMLElement;
  const outlined = () => Array.from(container.querySelectorAll('.kanban-column.drag-target')).map((c) => c.getAttribute('data-status'));
  return { column, source, outlined };
}

function drag(el: Element, type: string, relatedTarget: EventTarget | null = null) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget });
  Object.defineProperty(event, 'dataTransfer', {
    value: { dropEffect: '', effectAllowed: '', setData: vi.fn(), getData: vi.fn() },
  });
  return fireEvent(el, event);
}

/** A card from `from` is picked up and held over the `over` column. */
async function dragCardOver(board: Awaited<ReturnType<typeof mountBoard>>, from: string, over: string) {
  const el = board.source(from);
  await drag(el, 'dragstart');
  await drag(board.column(over), 'dragenter');
  await drag(board.column(over), 'dragover');
  expect(board.outlined()).toEqual([over]);
  return el;
}

describe('#1256 the board column outline', () => {
  it('#1256 leaving a column clears its outline', async () => {
    const board = await mountBoard();
    await dragCardOver(board, 'todo', 'in_progress');
    await drag(board.column('in_progress'), 'dragleave', document.body);
    expect(board.outlined()).toEqual([]);
  });

  it('#1256 leaving the window clears its outline', async () => {
    const board = await mountBoard();
    await dragCardOver(board, 'todo', 'in_progress');
    await drag(board.column('in_progress'), 'dragleave', null);
    expect(board.outlined()).toEqual([]);
  });

  it('#1256 moving between a column\'s own children keeps the outline', async () => {
    const board = await mountBoard();
    await dragCardOver(board, 'todo', 'in_progress');
    const child = board.column('in_progress').querySelector('.column-content')!;
    await drag(board.column('in_progress'), 'dragleave', child);
    expect(board.outlined()).toEqual(['in_progress']);
  });

  it.each(['todo', 'cabinet'])('#1256 ending a drag anywhere clears the outline (a %s card)', async (from) => {
    const board = await mountBoard();
    const el = await dragCardOver(board, from, 'in_progress');
    await drag(el, 'dragend');
    expect(board.outlined()).toEqual([]);
  });

  it('#1256 a drag whose source card was removed still clears the outline when it ends', async () => {
    const board = await mountBoard();
    const el = await dragCardOver(board, 'todo', 'in_progress');
    el.remove();
    await drag(el, 'dragend');
    expect(board.outlined()).toEqual([]);
  });

  it('#1256 a drag that is not a card outlines nothing', async () => {
    const board = await mountBoard();
    for (const status of ['in_progress', 'cabinet']) {
      await drag(board.column(status), 'dragenter');
      await drag(board.column(status), 'dragover');
      expect(board.outlined()).toEqual([]);
    }
  });

  it('#1256 after a card drag ends, a later file drag outlines nothing', async () => {
    const board = await mountBoard();
    const el = await dragCardOver(board, 'todo', 'in_progress');
    await drag(el, 'dragend');
    await drag(board.column('review'), 'dragover');
    expect(board.outlined()).toEqual([]);
  });
});
