/**
 * AllTasksView.openOnDesk.test.ts: #1282 (part of #799), spec `docs/spec/home-views.md` §42.3. A card on All
 * Tasks opens the note or sheet on the whole Desk, and Back returns to All Tasks where it was left. The view,
 * `navigateTo`, the place rule, and the Desk's history are real.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import AllTasksView from './AllTasksView.svelte';
import * as noteService from '$lib/services/noteService';
import * as navigation from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { startPlaceRule } from '$lib/services/openPlace';
import { goBackOnDesk, startDeskHistory } from '$lib/stores/deskHistory';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, projects } from '$lib/stores/app';
import { deskNotice } from '$lib/stores/deskNotice';
import type { NoteMeta } from '$lib/types';

const [A, B] = ['proj-a', 'proj-b'];
const S = { home: mkSession('home-1', HOME), a: mkSession('a-1', A), b: mkSession('b-1', B) };
const card = (id: string, title: string, project_id: string, over: Partial<NoteMeta> = {}) =>
  ({ id, slug: id, title, project_id, notebook: '', preview: '', created_at: '', updated_at: '', task_status: 'todo', task_priority: 'high', ...over }) as NoteMeta;
const CARDS = [
  card('note-b', 'Beta note', B),
  card('sheet-a', 'Alpha sheet', A, { note_type: 'sheet' }),
  card('low-a', 'Low one', A, { task_priority: 'low' }),
  card('rev-a', 'Review one', A, { task_status: 'review' }),
];
let be: PlaceBackend;
let stops: Array<() => void>;

const desk = () => { const { view, context: c } = get(canvasState); return { view, projectId: c.projectId, noteId: c.noteId }; };
const onNote = (noteId: string, projectId: string) => ({ view: 'note_editor', projectId, noteId });
const click = async (title: string) => { await fireEvent.click(screen.getByText(title)); await settle(); };
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T & HTMLElement>(sel)!;
const column = (status: string) => q(`.kanban-column[data-status="${status}"]`);
const filter = () => q<HTMLSelectElement>('.filter-select').value;

async function mount() {
  render(AllTasksView);
  await screen.findByText('Beta note');
  await settle();
  await tick();
}
/** The chat is in `session`, and the Desk shows All Tasks. */
async function startIn(session: typeof S.a) {
  await openSessionInChat(session);
  await navigation.navigateTo({ view: 'all_tasks' });
  await mount();
}
/** What the renderer does when the Desk leaves the page: the view unmounts. */
async function open(title: string) {
  await click(title);
  cleanup();
}
async function back() {
  await goBackOnDesk();
  await settle();
}
/** Picks High, folds Review, and scrolls the row and the To Do column. */
async function leaveMarks() {
  await fireEvent.change(q('.filter-select'), { target: { value: 'high' } });
  await fireEvent.click(column('review').querySelector('.column-header')!);
  q('.kanban-container').scrollLeft = 40;
  column('todo').querySelector<HTMLElement>('.column-content')!.scrollTop = 90;
}
const marks = () => ({
  filter: filter(),
  review: column('review').classList.contains('collapsed'),
  done: column('done').classList.contains('collapsed'),
  left: q('.kanban-container').scrollLeft,
  top: column('todo').querySelector<HTMLElement>('.column-content')!.scrollTop,
});
const FRESH = { filter: 'all', review: false, done: true, left: 0, top: 0 };

// jsdom has no layout: the two scroll positions are kept per element here.
const scrolls = new WeakMap<Element, Record<string, number>>();
beforeAll(() => {
  forwardWindowEvents();
  (globalThis.window as any).DOMParser ??= DOMParser;
  (globalThis.window as any).setTimeout ??= globalThis.setTimeout.bind(globalThis);
  for (const name of ['scrollLeft', 'scrollTop']) {
    Object.defineProperty(Element.prototype, name, {
      configurable: true,
      get(this: Element) { return scrolls.get(this)?.[name] ?? 0; },
      set(this: Element, v: number) { scrolls.set(this, { ...scrolls.get(this), [name]: v }); },
    });
  }
});
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id, [A]: S.a.id, [B]: S.b.id };
  be.notes = Object.fromEntries(CARDS.map((c) => [c.id, c.project_id!]));
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    if (cmd === 'get_subtask_counts') return {};
    if (cmd === 'get_sheet_card_summaries') return [];
    return cmd === 'get_note_ref' ? { title: args.noteId, project_id: be.notes[args.noteId], folder_id: null, deleted_at: null } : out;
  });
  vi.spyOn(noteService, 'listTasks').mockImplementation(async () => CARDS.map((c) => ({ ...c })));
  projects.set(be.projects);
  activeNote.set(null);
  deskNotice.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} });
  stops = [startPlaceRule(), startDeskHistory()];
});
afterEach(async () => {
  stops.forEach((s) => s());
  cleanup();
  await settle();
  vi.restoreAllMocks();
  activeChatThreadId.set(null);
});

describe('#1282 a card on All Tasks opens on the Desk', () => {
  it('a note card and a sheet card put that item on the Desk, and no side editor is drawn', async () => {
    await startIn(S.home);
    await click('Beta note');
    expect(desk()).toEqual(onNote('note-b', B));
    expect(document.querySelector('.editor-panel')).toBeNull();
    cleanup();
    await back();
    await mount();
    await click('Alpha sheet');
    expect(desk()).toEqual(onNote('sheet-a', A));
    expect(document.querySelector('.editor-panel')).toBeNull();
  });

  it('from another project\'s session the chat moves to the note\'s project', async () => {
    await startIn(S.a);
    await click('Beta note');
    expect(get(activeChatThreadId)).toBe(S.b.id);
  });

  it('a Home session stays', async () => {
    await startIn(S.home);
    await click('Beta note');
    expect(desk()).toEqual(onNote('note-b', B));
    expect(get(activeChatThreadId)).toBe(S.home.id);
  });

  it('Back returns to All Tasks with its filter, folded columns, and scroll', async () => {
    await startIn(S.a);
    await leaveMarks();
    const left = marks();
    await open('Beta note');
    await back();
    expect(desk().view).toBe('all_tasks');
    expect(get(activeChatThreadId), 'Back does not move the chat back').toBe(S.b.id);
    await mount();
    expect(marks()).toEqual(left);
    expect(screen.queryByText('Low one'), 'the filter is applied to the cards').toBeNull();
  });

  it('All Tasks reached another way starts fresh', async () => {
    await startIn(S.home);
    await leaveMarks();
    await open('Beta note');
    await navigation.navigateTo({ view: 'all_tasks' });
    await mount();
    expect(marks()).toEqual(FRESH);
  });

  it('a trip that shows another page is over: the later Back to All Tasks starts fresh', async () => {
    await startIn(S.home);
    await leaveMarks();
    await open('Beta note');
    await navigation.navigateTo({ view: 'jobs' });
    await back();
    expect(desk()).toEqual(onNote('note-b', B));
    await back();
    expect(desk().view).toBe('all_tasks');
    await mount();
    expect(marks()).toEqual(FRESH);
  });

  it('a trip through the project\'s settings keeps what was left', async () => {
    await startIn(S.home);
    await leaveMarks();
    const left = marks();
    await open('Beta note');
    await navigation.navigateTo({ view: 'project_config', projectId: B });
    await back();
    await back();
    await mount();
    expect(marks()).toEqual(left);
  });

  it('a note left open is no longer the open note once All Tasks is up', async () => {
    activeNote.set({ meta: card('old', 'Old', A), content: '' } as any);
    canvasState.set({ view: 'all_tasks', data: {}, context: {} });
    await mount();
    expect(get(activeNote)).toBeNull();
  });

  it('an open that fails says so on the Desk, and keeps nothing for a later Back', async () => {
    await startIn(S.home);
    await leaveMarks();
    const failed = vi.spyOn(navigation, 'navigateTo').mockRejectedValueOnce(new Error('boom'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await click('Beta note');
    expect(get(deskNotice)).toEqual({ message: 'This task could not be opened.', view: 'all_tasks' });
    expect(logged).toHaveBeenCalled();
    failed.mockRestore();
    cleanup();
    await navigation.navigateTo({ view: 'note_editor', projectId: B, noteId: 'note-b' });
    await back();
    await mount();
    expect(marks()).toEqual(FRESH);
  });
});
