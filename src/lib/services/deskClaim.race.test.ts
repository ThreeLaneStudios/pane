/**
 * deskClaim.race.test.ts: #1237 (part of #799), spec `docs/spec/home-views.md` §42.2. The newest click owns
 * the Desk: an older lookup that finishes late changes nothing. The link, `selectNote`, `navigateTo`, Back,
 * and the place rule are real. `placeBackend.hold` keeps a slow answer back.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, jobSessionBackTarget, projects } from '$lib/stores/app';
import { deskSteps, goBackOnDesk, startDeskHistory } from '$lib/stores/deskHistory';
import { navigateWikiLink } from '$lib/utils/wikiLinkNavigation';
import { claimDesk } from './deskClaim';
import { navigateTo } from './navigation';
import { selectNote } from './noteService';
import { openSessionInChat } from './openInChat';
import { startPlaceRule } from './openPlace';
import type { NoteMeta } from '$lib/types';

const [A, B] = ['proj-a', 'proj-b'];
const S = { home: mkSession('home-1', HOME), a: mkSession('a-1', A), b: mkSession('b-1', B) };
const NOTES: Record<string, string> = { 'note-a': A, 'note-b': B };
let be: PlaceBackend;
let stops: Array<() => void>;

const thread = () => get(activeChatThreadId);
const desk = () => { const { view, context } = get(canvasState); return `${view}|${context.noteId ?? context.projectId ?? ''}`; };
const steps = () => get(deskSteps).map((s) => s.key);
const board = (projectId: string) => navigateTo({ view: 'kanban', projectId });
const meta = (id: string) => ({ id, slug: id, title: id, notebook: '', project_id: NOTES[id] }) as unknown as NoteMeta;
/** A link's lookup, as `selectNote` starts it. */
const open = (id: string) => selectNote(meta(id), { projectId: NOTES[id] });
/** A wiki link, wired as `DeskNote.svelte` and `AllTasksView.svelte` wire it. */
const link = (title: string) => navigateWikiLink(title, {
  searchFn: (q) => api.searchNotes(q),
  selectNoteFn: (note, contextOverride) => selectNote(note, contextOverride),
  getNoteRawFn: async (id) => ((await api.getNoteRaw(id))?.meta ?? null) as unknown as NoteMeta | null,
});
/** The chat is in `session`, and the Desk shows `board`'s board. */
async function startOn(session: typeof S.a, projectId: string) {
  canvasState.set({ view: 'home', data: {}, context: {} });
  await openSessionInChat(session);
  await board(projectId);
  await settle();
}

beforeAll(forwardWindowEvents);
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id, [A]: S.a.id, [B]: S.b.id };
  be.notes = NOTES;
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    if (cmd === 'get_note_ref') return { title: args.noteId, project_id: NOTES[args.noteId], folder_id: null, deleted_at: null };
    if (cmd === 'search_notes') {
      const id = args.request.query;
      return NOTES[id] ? [{ note_id: id, title: id, project_id: NOTES[id] }] : [];
    }
    return out;
  });
  projects.set(be.projects);
  activeNote.set(null);
  jobSessionBackTarget.set(null);
  stops = [startPlaceRule(), startDeskHistory()];
});
afterEach(async () => {
  stops.forEach((s) => s());
  await settle();
  activeChatThreadId.set(null);
});

describe('the newest click owns the Desk', () => {
  it('#1237 a lookup that lands after a newer place changes nothing', async () => {
    await startOn(S.b, B);
    await navigateTo({ view: 'jobs' });
    const release = be.hold('get_note', (a) => a.noteId === 'note-a');
    const late = open('note-a');
    await board(B);
    await settle();
    const before = steps();
    be.calls.length = 0;
    release();
    await late;
    await settle();
    expect(desk()).toBe(`kanban|${B}`);
    expect(steps(), 'no new Back step').toEqual(before);
    expect(thread()).toBe(S.b.id);
    expect(be.count('get_active_session', (a) => a.projectId === A)).toBe(0);
    expect(get(activeNote)).toBeNull();
  });

  it('#1237 a click made during the title search wins', async () => {
    await startOn(S.b, B);
    const release = be.hold('search_notes');
    const late = link('note-a');
    await navigateTo({ view: 'jobs' });
    release();
    await late;
    await settle();
    expect(desk()).toBe('jobs|');
    expect(thread()).toBe(S.b.id);
  });

  it('#1237 a link to a missing title cancels an older link still searching', async () => {
    await startOn(S.b, B);
    const release = be.hold('search_notes', (a) => a.request.query === 'note-a');
    const late = link('note-a');
    await link('no such note');
    release();
    await late;
    await settle();
    expect(desk()).toBe(`kanban|${B}`);
  });

  it.each([
    ['through navigateTo', async () => { await navigateTo({ view: 'jobs' }); await board(B); }],
    ['by direct writes', async () => {
      const was = get(canvasState);
      canvasState.set({ view: 'jobs', data: {}, context: {} });
      canvasState.set(was);
    }],
  ])('#1237 leaving and returning still cancels the old lookup, %s', async (_name, leaveAndReturn) => {
    await startOn(S.b, B);
    const release = be.hold('get_note', (a) => a.noteId === 'note-a');
    const late = open('note-a');
    await leaveAndReturn();
    release();
    await late;
    await settle();
    expect(desk()).toBe(`kanban|${B}`);
    expect(get(activeNote)).toBeNull();
  });

  it('#1237 a lookup that fails late leaves no placeholder behind', async () => {
    await startOn(S.b, B);
    const release = be.hold('get_note', (a) => a.noteId === 'note-a');
    const late = open('note-a');
    await navigateTo({ view: 'jobs' });
    be.failing.add('get_note');
    release();
    await late;
    expect(get(activeNote)).toBeNull();
    expect(desk()).toBe('jobs|');
  });

  it('#1237 Back pressed while a link is loading goes back', async () => {
    await startOn(S.b, B);
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    await board(B);
    await settle();
    const releaseLink = be.hold('get_note', (a) => a.noteId === 'note-a');
    const late = open('note-a');
    const releaseCheck = be.hold('get_note_ref');
    const back = goBackOnDesk();
    releaseLink();
    await late;
    releaseCheck();
    await back;
    await settle();
    expect(desk()).toBe('note_editor|note-b');
    expect(thread()).toBe(S.b.id);
  });

  it('#1237 control: with no newer click, the link still opens the note', async () => {
    await startOn(S.b, B);
    const release = be.hold('get_note', (a) => a.noteId === 'note-a');
    const going = link('note-a');
    release();
    await going;
    await settle();
    expect(desk()).toBe('note_editor|note-a');
    expect(get(activeNote)?.meta.id).toBe('note-a');
    expect(thread(), 'and the chat follows it').toBe(S.a.id);
  });
});

describe('claimDesk', () => {
  const show = (view: 'jobs' | 'kanban', projectId?: string, folderId?: string) =>
    canvasState.set({ view, data: {}, context: { projectId, folderId } });

  it('#1237 holds until a newer claim', () => {
    const first = claimDesk();
    expect(first()).toBe(true);
    const second = claimDesk();
    expect([first(), second()]).toEqual([false, true]);
  });

  it('#1237 ends when the Desk\'s item changes, and not for a folder tab', () => {
    show('kanban', B);
    const mine = claimDesk();
    show('kanban', B, 'folder-1');
    expect(mine(), 'a folder tab is the same item').toBe(true);
    show('jobs');
    expect(mine()).toBe(false);
  });
});
