/**
 * Editor.statusLabel.test.ts: #1306. The note's status pill and its menu use
 * the same words as the board's columns ("To Do", not "Todo"). The words are
 * display only: the value saved stays `todo`.
 *
 * Mounts the REAL Editor. `$lib/api` is mocked; `invoke` is recorded and then
 * answered by vitest-setup's mock-data backend.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import Editor from './Editor.svelte';
import { activeNote } from '$lib/stores/app';
import type { NoteMeta, TaskStatus } from '$lib/types';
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

const h = vi.hoisted(() => ({ calls: [] as Array<{ cmd: string; args: any }> }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any = {}) => {
    h.calls.push({ cmd, args });
    return (globalThis.window as any).__TAURI_INTERNALS__.invoke(cmd, args);
  },
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

vi.mock('$lib/api', () => ({
  saveNote: vi.fn().mockResolvedValue({}),
  saveSheetTitle: vi.fn().mockResolvedValue({}),
  getSheetData: vi.fn(),
  listFolders: vi.fn().mockResolvedValue([]),
  readNote: vi.fn().mockResolvedValue(null),
  resolveAttachmentSrc: vi.fn().mockResolvedValue('asset://x'),
  listTasksByNote: vi.fn().mockResolvedValue([]),
  getBacklinks: vi.fn().mockResolvedValue([]),
  fetchLinkPreview: vi.fn().mockResolvedValue(null),
  getCachedLinkPreview: vi.fn().mockResolvedValue(null),
  rebuildNoteLinks: vi.fn().mockResolvedValue(undefined),
}));

const NOTE_ID = 'status-label-note';
const PROJECT_ID = 'status-label-project';

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await tick();
  await tick();
}

function mountEditor(status: TaskStatus) {
  const noteMeta = {
    id: NOTE_ID, title: 'First note', notebook: 'Notes', slug: NOTE_ID,
    project_id: PROJECT_ID, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    preview: '', task_status: status, task_priority: 'medium',
  } as NoteMeta;
  mockData.tasks = [{ id: NOTE_ID, title: 'First note', status, priority: 'medium', project_id: PROJECT_ID }];
  activeNote.set({ meta: noteMeta, content: '' } as any);
  return render(Editor, {
    props: { content: 'Body.', title: noteMeta.title, slug: NOTE_ID, noteId: NOTE_ID, noteMeta, currentProject: 'Notes' },
  });
}

/** The status pill is the pill whose text is a status word. */
function statusPill(container: HTMLElement): HTMLButtonElement {
  const pill = [...container.querySelectorAll<HTMLButtonElement>('button.pill')]
    .find((b) => /^(Cabinet|To ?[Dd]o|In Progress|Review|Done)$/.test(b.textContent!.trim()));
  expect(pill, 'the status pill').toBeTruthy();
  return pill!;
}

const menuOptions = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>('.pill-dropdown-option')];

beforeEach(() => {
  h.calls.length = 0;
});

afterEach(() => {
  cleanup();
  activeNote.set(null);
});

describe('#1306 the note status uses the board column words', () => {
  it('shows "To Do" on the pill of a todo note', async () => {
    const { container } = mountEditor('todo');
    await flush();
    expect(statusPill(container).textContent!.trim()).toBe('To Do');
  });

  it('lists the five column words in the status menu', async () => {
    const { container } = mountEditor('cabinet');
    await flush();
    await fireEvent.click(statusPill(container));
    await flush();
    expect(menuOptions(container).map((o) => o.textContent!.trim()))
      .toEqual(['Cabinet', 'To Do', 'In Progress', 'Review', 'Done']);
  });

  it('still saves the stored value "todo" when "To Do" is chosen', async () => {
    const { container } = mountEditor('cabinet');
    await flush();
    await fireEvent.click(statusPill(container));
    await flush();
    const toDo = menuOptions(container).find((o) => o.textContent!.trim() === 'To Do');
    expect(toDo, 'the "To Do" menu option').toBeTruthy();
    await fireEvent.click(toDo!);
    await flush();
    const saves = h.calls.filter((c) => c.cmd === 'update_note');
    expect(saves.map((c) => c.args.request)).toEqual([{ note_id: NOTE_ID, status: 'todo' }]);
  });
});
