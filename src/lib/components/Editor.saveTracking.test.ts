/**
 * Editor.saveTracking.test.ts: #1123 (part of #799), spec `docs/spec/home-views.md` §42.5.
 *
 * Every save the real Editor starts is registered with the shared save promise
 * (`trackEditorSave`), so `whenEditorSaved()` stays pending until it has
 * resolved: the title blur (note and sheet), the debounced body save, the
 * status, priority, due date and folder changes, and the save on destroy. The
 * saves are held open here, so a green test means the wait was real, not that
 * the save was fast.
 *
 * Mounts the REAL Editor. `$lib/api` is mocked (saves held open by the test);
 * `invoke` is wrapped so `update_note` can be held and then answered by
 * vitest-setup's mock-data backend.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import Editor from './Editor.svelte';
import { activeNote } from '$lib/stores/app';
import { setEditorSavePromise, whenEditorSaved } from '$lib/stores/editorSave';
import type { NoteMeta } from '$lib/types';
import { mockData } from '../../../vitest-setup';

const win = globalThis.window as any;
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
if (typeof win.addEventListener !== 'function') win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
if (typeof win.removeEventListener !== 'function') win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (!win.setTimeout && typeof setTimeout !== 'undefined') win.setTimeout = setTimeout;
if (!win.clearTimeout && typeof clearTimeout !== 'undefined') win.clearTimeout = clearTimeout;
if (typeof (globalThis as any).ResizeObserver === 'undefined') {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (typeof win.ResizeObserver === 'undefined') win.ResizeObserver = (globalThis as any).ResizeObserver;
if (typeof win.document === 'undefined' && typeof document !== 'undefined') win.document = document;

const NOTE_ID = 'track-note-1';
const PROJECT_ID = 'track-project';

const h = vi.hoisted(() => ({
  saveNote: vi.fn(),
  saveSheetTitle: vi.fn(),
  getSheetData: vi.fn(),
  listFolders: vi.fn(),
  /** When set, `update_note` through invoke waits for it. */
  invokeGates: [] as Array<{ promise: Promise<void> }>,
  holdInvoke: false,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any = {}) => {
    if (cmd === 'update_note' && h.holdInvoke) {
      let release!: () => void;
      const promise = new Promise<void>((r) => { release = r; });
      (promise as any).release = release;
      h.invokeGates.push({ promise });
      await promise;
    }
    return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
  },
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

vi.mock('$lib/api', () => ({
  saveNote: h.saveNote,
  saveSheetTitle: h.saveSheetTitle,
  getSheetData: h.getSheetData,
  listFolders: h.listFolders,
  readNote: vi.fn().mockResolvedValue(null),
  resolveAttachmentSrc: vi.fn().mockResolvedValue('asset://x'),
  listTasksByNote: vi.fn().mockResolvedValue([]),
  getBacklinks: vi.fn().mockResolvedValue([]),
  fetchLinkPreview: vi.fn().mockResolvedValue(null),
  getCachedLinkPreview: vi.fn().mockResolvedValue(null),
  rebuildNoteLinks: vi.fn().mockResolvedValue(undefined),
}));

interface Gate { promise: Promise<void>; release: () => void }
function gate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((r) => { release = r; });
  return { promise, release };
}
/** Every save the Editor starts through the api waits for its own gate. */
const saveGates: Gate[] = [];
function holdApiSaves() {
  const impl = () => {
    const g = gate();
    saveGates.push(g);
    return g.promise.then(() => ({}));
  };
  h.saveNote.mockImplementation(impl);
  h.saveSheetTitle.mockImplementation(impl);
}

function meta(overrides: Partial<NoteMeta> = {}): NoteMeta {
  return {
    id: NOTE_ID, title: 'Track note', notebook: 'Notes', slug: NOTE_ID,
    project_id: PROJECT_ID, folder_id: 'folder-a',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    preview: '', task_status: 'cabinet', task_priority: 'medium',
    ...overrides,
  } as NoteMeta;
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await tick();
  await tick();
}

/** True while the shared wait has not resolved, judged after the microtask queue drains. */
async function waitIsPending(): Promise<boolean> {
  let done = false;
  whenEditorSaved().then(() => { done = true; });
  await flush();
  return !done;
}

function mountEditor(noteMeta: NoteMeta = meta()) {
  activeNote.set({ meta: noteMeta, content: '' } as any);
  return render(Editor, {
    props: { content: 'Some body text.', title: noteMeta.title, slug: NOTE_ID, noteId: NOTE_ID, noteMeta, currentProject: 'Notes' },
  });
}
const titleInput = () => screen.getByTestId('note-title-input') as HTMLInputElement;
async function editTitleAndBlur(value: string) {
  await fireEvent.focus(titleInput());
  await fireEvent.input(titleInput(), { target: { value } });
  await fireEvent.blur(titleInput());
  await flush();
}

beforeEach(() => {
  saveGates.length = 0;
  h.invokeGates.length = 0;
  h.holdInvoke = false;
  h.saveNote.mockReset();
  h.saveSheetTitle.mockReset();
  h.getSheetData.mockReset();
  h.listFolders.mockReset();
  h.listFolders.mockResolvedValue([
    { id: 'folder-a', name: 'Alpha', parent_id: PROJECT_ID, is_system: false },
    { id: 'folder-b', name: 'Beta', parent_id: PROJECT_ID, is_system: false },
  ]);
  mockData.tasks = [{ id: NOTE_ID, title: 'Track note', status: 'cabinet', priority: 'medium', project_id: PROJECT_ID, folder_id: 'folder-a' }];
  setEditorSavePromise(Promise.resolve());
  holdApiSaves();
});

afterEach(() => {
  saveGates.forEach((g) => g.release());
  h.invokeGates.forEach((g) => (g.promise as any).release());
  cleanup();
  activeNote.set(null);
  vi.useRealTimers();
  setEditorSavePromise(Promise.resolve());
});

describe('#1123 every Editor save is tracked', () => {
  it('4: a title blur save is tracked until the save resolves', async () => {
    mountEditor();
    await flush();
    expect(await waitIsPending(), 'nothing saved yet, nothing to wait for').toBe(false);

    await editTitleAndBlur('Renamed by blur');
    expect(h.saveNote, 'the blur started a save').toHaveBeenCalledTimes(1);
    expect(await waitIsPending(), 'the wait holds while the save is open').toBe(true);

    saveGates[0].release();
    await flush();
    expect(await waitIsPending(), 'and ends when it resolves').toBe(false);
  });

  it('5: a sheet title blur save is tracked until the save resolves', async () => {
    h.getSheetData.mockResolvedValue({ note_meta: meta({ note_type: 'sheet' }), columns: [], rows: [], cells: [], formula_count: 0, formulas_paused: false });
    mountEditor(meta({ note_type: 'sheet' }));
    await vi.waitFor(() => expect(screen.getByTestId('sheet-grid')).toBeTruthy());
    expect(await waitIsPending()).toBe(false);

    await editTitleAndBlur('Renamed sheet');
    expect(h.saveSheetTitle, 'the blur started a sheet title save').toHaveBeenCalledTimes(1);
    expect(await waitIsPending()).toBe(true);

    saveGates[0].release();
    await flush();
    expect(await waitIsPending()).toBe(false);
  });

  it('6: a debounced body save is tracked until the save resolves', async () => {
    const { container } = mountEditor();
    await flush();
    const pm = container.querySelector('.ProseMirror') as HTMLElement;
    expect(pm, 'the TipTap surface').toBeTruthy();
    // TipTap keeps its instance on the surface element; a real transaction
    // reaches the Editor's onUpdate and its 500 ms debounce.
    (pm as any).editor.commands.insertContent(' edited');
    await vi.waitFor(() => expect(h.saveNote, 'the debounce fired a save').toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(await waitIsPending(), 'the wait holds while the save is open').toBe(true);

    saveGates[0].release();
    await flush();
    expect(await waitIsPending()).toBe(false);
  });

  it('7: a status, a priority, a due date, and a folder change are each tracked until update_note resolves', async () => {
    mountEditor(meta({ task_due_date: '2026-12-01' }));
    await flush();
    h.holdInvoke = true;

    // Status.
    screen.getByText('Cabinet').click();
    await flush();
    screen.getByText('To Do').click();
    await flush();
    expect(h.invokeGates.length, 'the status change started update_note').toBe(1);
    expect(await waitIsPending(), 'status').toBe(true);
    (h.invokeGates[0].promise as any).release();
    await flush();
    expect(await waitIsPending(), 'status ends').toBe(false);

    // Priority.
    screen.getByText(/^medium$/i).click();
    await flush();
    screen.getByText(/^high$/i).click();
    await flush();
    expect(h.invokeGates.length).toBe(2);
    expect(await waitIsPending(), 'priority').toBe(true);
    (h.invokeGates[1].promise as any).release();
    await flush();
    expect(await waitIsPending(), 'priority ends').toBe(false);

    // Due date.
    const due = document.querySelector('.pill.due') as HTMLElement;
    expect(due, 'the due date pill').toBeTruthy();
    due.click();
    await flush();
    const picker = document.querySelector('.pill-date-picker') as HTMLInputElement;
    expect(picker, 'the date picker').toBeTruthy();
    await fireEvent.change(picker, { target: { value: '2026-12-25' } });
    await flush();
    expect(h.invokeGates.length).toBe(3);
    expect(await waitIsPending(), 'due date').toBe(true);
    (h.invokeGates[2].promise as any).release();
    await flush();
    expect(await waitIsPending(), 'due date ends').toBe(false);

    // Folder.
    (document.querySelector('.folder-pill') as HTMLElement).click();
    await vi.waitFor(() => expect(document.querySelector('.folder-picker-item')).toBeTruthy());
    const beta = Array.from(document.querySelectorAll<HTMLElement>('.folder-picker-item')).find((b) => b.textContent?.includes('Beta'))!;
    beta.click();
    await flush();
    expect(h.invokeGates.length).toBe(4);
    expect(await waitIsPending(), 'folder').toBe(true);
    (h.invokeGates[3].promise as any).release();
    await flush();
    expect(await waitIsPending(), 'folder ends').toBe(false);
  });

  it('8: a destroy save does not drop an earlier unfinished blur save', async () => {
    const { unmount } = mountEditor();
    await flush();
    await editTitleAndBlur('First edit');
    expect(saveGates.length, 'the blur save is open').toBe(1);

    // A second edit, then the note closes: the destroy save starts a second save.
    await fireEvent.input(titleInput(), { target: { value: 'Second edit' } });
    unmount();
    await flush();
    expect(saveGates.length, 'the destroy save is open too').toBe(2);

    saveGates[1].release();
    await flush();
    expect(await waitIsPending(), 'the destroy save is done but the blur save is not').toBe(true);

    saveGates[0].release();
    await flush();
    expect(await waitIsPending()).toBe(false);
  });
});
