/**
 * KanbanBoard.saveWait.test.ts: #1123 (part of #799), spec `docs/spec/home-views.md` §42.5.
 *
 * A board does not read its cards while a save is in flight, so a card never
 * shows a stale title, status, or folder. The rule is in the board's first
 * load, the one place every exit to a board shares. The save is held open
 * through the real `trackEditorSave`; nothing here waits on a timer.
 *
 * PIN means the test passes on the old code too and holds an existing rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import KanbanBoard from './KanbanBoard.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { clearBoardReturn } from '$lib/stores/boardReturn';
import { setEditorSavePromise, trackEditorSave } from '$lib/stores/editorSave';
import { mockData } from '../../../vitest-setup';

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
(globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const PROJECT_ID = 'project-wait';
const NOW = '2026-12-18T00:00:00Z';
const PROJECT_ROW = { id: PROJECT_ID, name: 'Wait Project', sort_order: 0, created_at: NOW, updated_at: NOW, default_folder_id: null };
function card(id: string, title: string) {
  return {
    id, title, content_preview: '', status: 'cabinet', priority: 'medium', due_date: null,
    project_id: PROJECT_ID, folder_id: null, parent_id: null, note_type: null, sort_order: 0,
    tags: [], pinned: false, word_count: 0, created_at: NOW, updated_at: NOW,
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await tick();
}
function mountBoard() {
  mockData.projects = [PROJECT_ROW] as any[];
  projects.set([PROJECT_ROW] as any);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: PROJECT_ID, projectName: 'Wait Project' } } as any);
  return render(KanbanBoard, { props: {} });
}

let listSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearBoardReturn();
  activeNote.set(null);
  activeProject.set(PROJECT_ROW as any);
  setEditorSavePromise(Promise.resolve());
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  listSpy = vi.spyOn(api, 'listNotesForKanban').mockResolvedValue([card('n1', 'Saved title')] as any);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
  clearBoardReturn();
  setEditorSavePromise(Promise.resolve());
});

describe('#1123 the board waits for a save in flight', () => {
  it('9: the first load does not call listNotesForKanban while a save is held, and calls it once the save resolves', async () => {
    const save = deferred();
    trackEditorSave(save.promise);
    mountBoard();
    await flush();
    expect(listSpy, 'no read while the save is open').not.toHaveBeenCalled();

    save.resolve();
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    expect(listSpy).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('10: the board shows its loading state while it waits, then the cards', async () => {
    const save = deferred();
    trackEditorSave(save.promise);
    const { container } = mountBoard();
    await flush();
    const loadingEl = container.querySelector('.loading');
    expect(loadingEl, 'the loading state is shown while it waits').not.toBeNull();
    expect(loadingEl!.textContent).toContain('Loading tasks...');
    expect(container.querySelector('.kanban-columns'), 'no columns yet').toBeNull();

    save.resolve();
    await vi.waitFor(() => expect(container.querySelector('.kanban-columns')).toBeTruthy());
    expect(container.textContent).toContain('Saved title');
  });

  it('11: PIN: with no save in flight the board loads as before', async () => {
    const { container } = mountBoard();
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(container.querySelector('.kanban-columns')).toBeTruthy());
  });

  it('12: a save that fails ends the wait: the board reads once it has failed, and does not stay on Loading', async () => {
    const save = deferred();
    trackEditorSave(save.promise).catch(() => {});
    const { container } = mountBoard();
    await flush();
    expect(listSpy, 'held while the save is open').not.toHaveBeenCalled();

    save.reject(new Error('disk full'));
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(container.querySelector('.kanban-columns')).toBeTruthy());
  });

  it('13: no setTimeout, setInterval, requestAnimationFrame, or retry in the wait (source scan, with a paired positive)', () => {
    const src = readFileSync(resolve(__dirname, 'KanbanBoard.svelte'), 'utf-8');
    const start = src.indexOf('const projectId = boardProjectId;\n    if (projectId) {');
    const end = src.indexOf('// #915 restore: begin');
    expect(start, 'the first-load effect').toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const effect = src.slice(start, end);
    // Positive: the wait exists, and it comes before the read.
    expect(effect).toContain('whenEditorSaved()');
    expect(effect.indexOf('whenEditorSaved()')).toBeLessThan(effect.indexOf('loadTasks()'));
    // Negative: nothing in it is a timer, a frame wait, or a retry.
    expect(effect).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|retry|retries/i);
  });
});
