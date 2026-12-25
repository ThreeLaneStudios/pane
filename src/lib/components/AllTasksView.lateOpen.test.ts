/**
 * AllTasksView.lateOpen.test.ts: #1237 (part of #799). On All Tasks the newest click owns the side editor and
 * the Desk: a card or a wiki link that finishes loading late changes nothing. The view, `selectNote`, and the
 * link are real; the editor is a stand-in that hands the test its `onNavigate`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';

const h = vi.hoisted(() => ({ invoke: vi.fn(), editor: null as any }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock('./Editor.svelte', () => ({ default: (_anchor: unknown, props: any) => { h.editor = props; } }));
vi.mock('./StatusBar.svelte', () => ({ default: () => {} }));

import AllTasksView from './AllTasksView.svelte';
import * as noteService from '$lib/services/noteService';
import { navigateTo } from '$lib/services/navigation';
import { openedByAgent } from '$lib/services/openPlace';
import { canvasState } from '$lib/stores/canvas';
import { activeNote } from '$lib/stores/app';
import { forwardWindowEvents, makePlaceBackend, mkProject, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';
import type { NoteMeta } from '$lib/types';

const card = (id: string, title: string) =>
  ({ id, slug: id, title, notebook: '', preview: '', created_at: '', updated_at: '', task_status: 'todo' }) as unknown as NoteMeta;
let be: PlaceBackend;

const openNote = () => get(activeNote)?.meta.id ?? null;
const click = async (title: string) => { await fireEvent.click(screen.getByText(title)); await settle(); };
const hold = (noteId: string) => be.hold('get_note', (a) => a.noteId === noteId);

beforeAll(forwardWindowEvents);
beforeEach(async () => {
  be = makePlaceBackend();
  be.projects = [mkProject('proj-a', 'Alpha')];
  h.editor = null;
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    return cmd === 'search_notes' ? [{ note_id: 'note-linked', title: args.request.query, project_id: 'proj-a' }] : out;
  });
  vi.spyOn(noteService, 'listTasks').mockResolvedValue([card('card-one', 'First card'), card('card-two', 'Second card')]);
  canvasState.set({ view: 'all_tasks', data: {}, context: {} });
  activeNote.set(null);
  render(AllTasksView);
  await screen.findByText('First card');
});
afterEach(async () => {
  cleanup();
  await settle();
  vi.restoreAllMocks();
});

describe('All Tasks: the newest click wins', () => {
  it('#1237 a slow card load does not replace a newer card or a closed editor', async () => {
    let release = hold('card-one');
    await click('First card');
    await click('Second card');
    expect(openNote()).toBe('card-two');
    release();
    await settle();
    expect(openNote(), 'the newer card stays').toBe('card-two');

    release = hold('card-one');
    await click('First card');
    await fireEvent.click(document.querySelector('.kanban-container')!);
    expect(openNote()).toBeNull();
    release();
    await settle();
    expect(openNote(), 'the closed editor stays closed').toBeNull();
  });

  it('#1237 a late wiki link does not take over after a newer card click', async () => {
    await click('First card');
    const release = be.hold('search_notes');
    const late: Promise<void> = h.editor.onNavigate('Linked');
    await click('Second card');
    release();
    await late;
    await settle();
    expect(openNote()).toBe('card-two');
    expect(get(canvasState).view).toBe('all_tasks');
  });

  it('PIN: a reply opens a board while a card loads: no note is opened behind it', async () => {
    const release = hold('card-one');
    await click('First card');
    await openedByAgent(() => navigateTo({ view: 'kanban', projectId: 'proj-a' }));
    cleanup();
    release();
    await settle();
    expect(openNote()).toBeNull();
  });
});
