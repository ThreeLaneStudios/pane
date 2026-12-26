/**
 * AllTasksView.lateOpen.test.ts: #1237 (part of #799), rewritten for #1282. On All Tasks the newest click owns
 * the Desk: a card opens its note only after the last editor's save, and only if nothing newer happened.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import AllTasksView from './AllTasksView.svelte';
import * as noteService from '$lib/services/noteService';
import { navigateTo } from '$lib/services/navigation';
import { openedByAgent } from '$lib/services/openPlace';
import { canvasState } from '$lib/stores/canvas';
import { trackEditorSave } from '$lib/stores/editorSave';
import { forwardWindowEvents, makePlaceBackend, mkProject, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';
import type { NoteMeta } from '$lib/types';

const card = (id: string, title: string) =>
  ({ id, slug: id, title, project_id: 'proj-a', notebook: '', preview: '', created_at: '', updated_at: '', task_status: 'todo' }) as unknown as NoteMeta;
let be: PlaceBackend;

const desk = () => { const { view, context } = get(canvasState); return [view, context.noteId ?? null]; };
const click = async (title: string) => { await fireEvent.click(screen.getByText(title)); await settle(); };
/** A save still going on, until the returned function is called. */
function holdSave(): () => Promise<void> {
  let done!: () => void;
  void trackEditorSave(new Promise<void>((r) => { done = r; }));
  return async () => { done(); await settle(); };
}

beforeAll(() => {
  forwardWindowEvents();
  (globalThis.window as any).DOMParser ??= DOMParser;
});
beforeEach(async () => {
  be = makePlaceBackend();
  be.projects = [mkProject('proj-a', 'Alpha')];
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    return cmd === 'get_subtask_counts' ? {} : out;
  });
  vi.spyOn(noteService, 'listTasks').mockResolvedValue([card('card-one', 'First card'), card('card-two', 'Second card')]);
  canvasState.set({ view: 'all_tasks', data: {}, context: {} });
  render(AllTasksView);
  await screen.findByText('First card');
});
afterEach(async () => {
  cleanup();
  await settle();
  vi.restoreAllMocks();
});

describe('All Tasks: the newest click wins', () => {
  it('#1282 waits for a save still going on, then opens only the newest card', async () => {
    const release = holdSave();
    await click('First card');
    await click('Second card');
    expect(desk(), 'nothing opens before the save ends').toEqual(['all_tasks', null]);
    await release();
    expect(desk()).toEqual(['note_editor', 'card-two']);
    expect(be.count('set_viewing_session'), 'one open, not two').toBe(1);
  });

  it('PIN: a move in the menu during the save opens nothing', async () => {
    const release = holdSave();
    await click('First card');
    await navigateTo({ view: 'jobs' });
    await release();
    expect(desk()).toEqual(['jobs', null]);
  });

  it('PIN: a reply opens a board during the save: no note is opened over it', async () => {
    const release = holdSave();
    await click('First card');
    await openedByAgent(() => navigateTo({ view: 'kanban', projectId: 'proj-a' }));
    cleanup();
    await release();
    expect(desk()).toEqual(['kanban', null]);
  });
});
