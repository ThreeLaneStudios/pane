/**
 * deskHistory.test.ts: #1222 (part of #799), spec `docs/spec/home-views.md` §42.4. What the Desk showed
 * before, and Back. The real `navigateTo`, stores, and open path run over one small backend.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import * as navigation from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, activeSessionOrigin, activeSessionProjectId, jobSessionBackTarget, projects } from '$lib/stores/app';
import { deskNotice } from '$lib/stores/deskNotice';
import { trackEditorSave } from '$lib/stores/editorSave';
import { openSessionInChat } from '$lib/services/openInChat';
import { goToJobSessionBackTarget } from '$lib/services/jobSessionBack';
import { startPlaceRule } from '$lib/services/openPlace';
import { boardReturn, rememberBoardReturn } from '$lib/stores/boardReturn';
import { NOTE_NOT_FOUND, _resetHistoryChipCachesForTest } from '$lib/utils/historyChip';
import { ENTITY_NOTE, REASON_DELETED, REASON_EDITED, dispatchDataChanged } from '$lib/refreshEvent';
import { DESK_HISTORY_MAX, deskBack, deskSteps, goBackOnDesk, startDeskHistory } from './deskHistory';

const { navigateTo } = navigation;
const A = 'proj-a';
const B = 'proj-b';
const FOLDER = { ...mkProject('fold-a', 'Ads'), parent_id: A } as any;
let be: PlaceBackend;
let refs: Record<string, { title: string; project_id: string | null; folder_id: string | null; deleted_at: string | null }>;
let stop: () => void;

const board = (projectId: string, folderId?: string) => navigateTo({ view: 'kanban', projectId, folderId });
const note = (noteId: string, projectId = A) => navigateTo({ view: 'note_editor', noteId, projectId });
const desk = () => { const { view, context: c } = get(canvasState); return [view, c.projectId, c.noteId, c.folderId].filter(Boolean); };
const steps = () => get(deskSteps).map((s) => s.noteId ?? s.projectId ?? s.view);

beforeAll(forwardWindowEvents);
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta'), FOLDER];
  be.sessions = [mkSession('home-1', HOME), mkSession('a-1', A), mkSession('job-home', HOME, { origin: 'schedule' })];
  be.active = { [HOME]: 'home-1', [A]: 'a-1' };
  refs = Object.fromEntries(['n1', 'n2', 'n3'].map((id) => [id, { title: `Note ${id}`, project_id: A, folder_id: null, deleted_at: null }]));
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    if (cmd !== 'get_note_ref') return out;
    if (!refs[args.noteId]) throw NOTE_NOT_FOUND;
    return { ...refs[args.noteId] };
  });
  _resetHistoryChipCachesForTest();
  projects.set(be.projects);
  activeNote.set(null);
  boardReturn.set(null);
  deskNotice.set(null);
  jobSessionBackTarget.set(null);
  activeChatThreadId.set('home-1');
  activeSessionOrigin.set('user');
  activeSessionProjectId.set(HOME);
  canvasState.set({ view: 'home', data: {}, context: {} });
  stop = startDeskHistory();
});
afterEach(async () => {
  stop();
  await settle();
  vi.restoreAllMocks();
});

describe('what is a step', () => {
  it('#1222 a new place adds a step; a folder tab, a title change, and either Back do not', async () => {
    await board(A);
    expect(steps(), 'nothing is before the first place').toEqual([]);
    canvasState.update((s) => ({ ...s, context: { ...s.context, folderId: FOLDER.id } }));
    expect(steps(), 'a folder tab').toEqual([]);
    await note('n1');
    expect(steps()).toEqual([A]);
    expect(get(deskBack), 'the tab it was left on').toMatchObject({ view: 'kanban', folderId: FOLDER.id });
    canvasState.update((s) => ({ ...s, context: { ...s.context, noteTitle: 'New title', projectId: B } }));
    expect(steps(), 'a title, or the note moving, is the same note').toEqual([A]);
    // Another day is another place.
    await navigateTo({ view: 'due_today', date: '2026-12-12' });
    await navigateTo({ view: 'due_today', date: '2026-12-13' });
    expect(steps()).toEqual([A, 'n1', 'due_today']);
    await goBackOnDesk();
    expect(get(canvasState).context.date).toBe('2026-12-12');
    expect(steps(), 'the Desk\'s Back').toEqual([A, 'n1']);
  });

  it('#1222 the job visit\'s Back records nothing, though it takes the Desk to the session\'s own board', async () => {
    const stopRule = startPlaceRule();
    await openSessionInChat(be.sessions[1]);
    await navigateTo({ view: 'jobs' });
    jobSessionBackTarget.set('a-1');
    await openSessionInChat(be.sessions[2]);
    await board(B);
    expect(steps()).toEqual(['jobs']);
    await goToJobSessionBackTarget();
    await settle();
    expect(desk()).toEqual(['kanban', A]);
    expect(steps(), 'Beta is not a step').toEqual(['jobs']);
    // The next move by hand is recorded again.
    await note('n1');
    expect(steps()).toEqual(['jobs', A]);
    stopRule();
  });

  it('#1222 20 steps at most; Home empties it; the new-project form is not a step; nothing is written to storage', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    for (let i = 0; i < DESK_HISTORY_MAX + 5; i++) await navigateTo({ view: i % 2 ? 'jobs' : 'trash' });
    expect(DESK_HISTORY_MAX).toBe(20);
    expect(steps()).toHaveLength(20);
    await navigateTo({ view: 'home' });
    expect(steps()).toEqual([]);
    expect(get(deskBack)).toBeNull();
    await board(A);
    expect(steps(), 'Home is not a step').toEqual([]);
    await navigateTo({ view: 'project_config' });
    expect(steps()).toEqual([A]);
    await navigateTo({ view: 'jobs' });
    expect(steps(), 'the form is not a step').toEqual([A]);
    await navigateTo({ view: 'project_config' });
    await navigateTo({ view: 'jobs' });
    expect(steps(), 'what is showing is never the next step').toEqual([A]);
    canvasState.set({ view: 'kanban', data: {}, context: {} });
    await navigateTo({ view: 'trash' });
    expect(steps(), 'a board with no project is not a step').toEqual([A, 'jobs']);
    expect(write.mock.calls.filter(([key]) => key !== 'pane-open-session')).toEqual([]);
  });

  it('starting again starts empty', async () => {
    await board(A);
    await note('n1');
    stop();
    stop = startDeskHistory();
    expect(steps()).toEqual([]);
  });
});

describe('the press', () => {
  it('#1222 a trashed note and a deleted project are skipped, a failed check is not; a moved note opens where it is now', async () => {
    await board(A);
    await note('n1');
    await board(B);
    await note('n2');
    await note('n3');
    await settle();
    // No event says so: the press finds out.
    refs.n2.deleted_at = '2026-12-20';
    be.projects = be.projects.filter((p) => p.id !== B);
    refs.n1 = { ...refs.n1, project_id: 'proj-c', folder_id: 'fold-c' };
    be.projects.push(mkProject('proj-c', 'Gamma'));
    await goBackOnDesk();
    expect(desk(), 'past the trashed note and the deleted project').toEqual(['note_editor', 'proj-c', 'n1', 'fold-c']);
    expect(steps()).toEqual([A]);
    // A failed read is no proof.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    be.failing.add('get_projects');
    await goBackOnDesk();
    expect(desk()).toEqual(['kanban', A]);
    expect(steps()).toEqual([]);
    await goBackOnDesk();
    expect(desk(), 'nowhere to go').toEqual(['kanban', A]);
  });

  it('a note whose check fails is still opened in the project it was in', async () => {
    await note('n1');
    await board(B);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    be.failing.add('get_note_ref');
    await goBackOnDesk();
    expect(desk()).toEqual(['note_editor', A, 'n1']);
  });

  it('Back never offers a note trashed since, and names a renamed one by its new title', async () => {
    await board(B);
    await note('n1');
    await note('n2');
    await settle();
    expect(get(deskBack)).toMatchObject({ noteId: 'n1', noteTitle: 'Note n1' });
    refs.n1.title = 'Renamed';
    dispatchDataChanged('n1', ENTITY_NOTE, REASON_EDITED);
    await settle();
    expect(get(deskBack)).toMatchObject({ noteId: 'n1', noteTitle: 'Renamed' });
    refs.n1.deleted_at = '2026-12-20';
    dispatchDataChanged('n1', ENTITY_NOTE, REASON_DELETED);
    await settle();
    expect(steps()).toEqual([B]);
    // The open note is trashed: the Desk leaves it, and it is not offered for a moment either.
    refs.n2.deleted_at = '2026-12-20';
    dispatchDataChanged('n2', ENTITY_NOTE, REASON_DELETED);
    void board(A);
    expect(steps()).toEqual([B]);
  });

  it('#1222 a second press or a click during the check wins; a failed move keeps the step and says so', async () => {
    await board(A);
    await note('n1');
    await note('n2');
    await note('n3');
    await settle();
    let release = be.hold('get_note_ref');
    const [first, second] = [goBackOnDesk(), goBackOnDesk()];
    release();
    await Promise.all([first, second]);
    expect([desk(), steps()], 'two presses, one move').toEqual([['note_editor', A, 'n2'], [A, 'n1']]);
    await settle();
    release = be.hold('get_note_ref');
    const slow = goBackOnDesk();
    await navigateTo({ view: 'jobs' });
    release();
    await slow;
    await settle();
    expect([desk(), steps()], 'the click stays').toEqual([['jobs'], [A, 'n1', 'n2']]);
    // The move itself fails.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(navigation, 'navigateTo').mockRejectedValueOnce(new Error('boom'));
    await goBackOnDesk();
    expect([desk(), steps()]).toEqual([['jobs'], [A, 'n1', 'n2']]);
    expect(get(deskNotice)).toMatchObject({ view: 'jobs', message: expect.stringContaining('Note n2') });
    await goBackOnDesk();
    expect(desk(), 'and it can be pressed again').toEqual(['note_editor', A, 'n2']);
  });

  it('a chat that will not load from Settings says so, and the Desk still went back', async () => {
    await board(A);
    await navigateTo({ view: 'settings' });
    be.failing.add('load_chat_messages');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await goBackOnDesk();
    expect([desk(), steps()]).toEqual([['kanban', A], []]);
    expect(get(deskNotice)).toMatchObject({ view: 'kanban', message: expect.stringContaining('chat') });
  });

  it('a board comes back on its tab: through the board record when it matches, on All cards when the folder is gone', async () => {
    const go = vi.spyOn(navigation, 'navigateTo');
    await board(A, FOLDER.id);
    rememberBoardReturn(A, FOLDER.id, { left: 1, top: 2, columns: {} });
    await note('n1');
    await goBackOnDesk();
    expect(desk()).toEqual(['kanban', A, FOLDER.id]);
    expect(get(boardReturn), 'the record was used').toBeNull();
    expect(go.mock.calls.at(-1)![1], 'the chat is left as it is').toEqual({ skipMessageLoad: true, clearMessages: false });
    await note('n1');
    rememberBoardReturn(A, null);
    await goBackOnDesk();
    expect(desk(), 'a record for another tab is not used').toEqual(['kanban', A, FOLDER.id]);
    await note('n1');
    be.projects = be.projects.filter((p) => p.id !== FOLDER.id);
    projects.set([...be.projects]);
    await goBackOnDesk();
    expect(desk()).toEqual(['kanban', A]);
  });

  it('leaving a note closes it, and going back into one waits for its save', async () => {
    await note('n1');
    await note('n2');
    activeNote.set({ meta: { id: 'n2' }, content: '' } as any);
    let saved!: () => void;
    void trackEditorSave(new Promise<void>((r) => { saved = r; }));
    const back = goBackOnDesk();
    await settle();
    expect(desk(), 'not before the save').toEqual(['note_editor', A, 'n2']);
    saved();
    await back;
    expect([desk(), get(activeNote)]).toEqual([['note_editor', A, 'n1'], null]);
  });
});
