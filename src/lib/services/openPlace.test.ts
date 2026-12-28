/**
 * openPlace.test.ts: #1215 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.2 and ADR-0072.
 *
 * A project's session only ever sits beside its own project's things, and Home can sit beside
 * anything. A place's name moves the chat there; so does another project's item, opened by hand from a
 * project's session. The real `navigateTo`, open path, stores, and note service run over one small backend.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { canvasState, type CanvasViewType } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, activeProject, activeSessionOrigin, activeSessionProjectId, chatSidebarOpen, jobSessionBackTarget, projects } from '$lib/stores/app';
import { navigateTo } from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { helpTour } from '$lib/stores/helpTour';
import { createNewNote, selectNote } from '$lib/services/noteService';
import { goToJobSessionBackTarget } from '$lib/services/jobSessionBack';
import { createSessionInGroup } from '$lib/services/createSessionInGroup';
import { currentPlace, moveUnderWay, openLaunchPlace, openPlace, openedByAgent, placeError, startPlaceRule } from './openPlace';

const A = 'proj-a';
const B = 'proj-b';
const S = {
  home: mkSession('home-1', HOME), a: mkSession('a-1', A), b: mkSession('b-1', B),
  jobA: mkSession('job-a', A, { origin: 'schedule' }), jobB: mkSession('job-b', B, { origin: 'schedule' }), jobHome: mkSession('job-home', HOME, { origin: 'schedule' }),
};
let be: PlaceBackend;
let stopRule: () => void;
let shown: string[];
const onShown = (e: Event) => {
  const { threadId, shouldLoadMessages } = (e as CustomEvent).detail;
  if (shouldLoadMessages) shown.push(threadId);
};

const thread = () => get(activeChatThreadId);
const desk = () => { const { view, context } = get(canvasState); return { view, project: context.projectId, note: context.noteId }; };
const asked = (place: string) => be.count('get_active_session', (a) => a.projectId === place);

/** The chat is in `session`, and the Desk is empty. */
async function startIn(session: typeof S.a) {
  canvasState.set({ view: 'home', data: {}, context: {} });
  await openSessionInChat(session);
  be.calls.length = 0;
  shown.length = 0;
}

beforeAll(forwardWindowEvents);
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id, [A]: S.a.id, [B]: S.b.id };
  be.notes = { 'note-a': A, 'note-b': B, 'note-gone': 'proj-gone' };
  h.invoke.mockImplementation(be.invoke);
  projects.set(be.projects);
  activeProject.set(null);
  activeNote.set(null);
  jobSessionBackTarget.set(null);
  activeChatThreadId.set(null);
  activeSessionOrigin.set(null);
  activeSessionProjectId.set(null);
  placeError.set(null);
  helpTour.set({ tour: null, loaded: false, error: null });
  chatSidebarOpen.set(true);
  shown = [];
  globalThis.addEventListener('pane-navigation-complete', onShown);
  stopRule = startPlaceRule();
});
afterEach(async () => {
  stopRule();
  await settle();
  globalThis.removeEventListener('pane-navigation-complete', onShown);
});

describe('a place\'s name moves you there', () => {
  it('#1215 Home to a project, project to project, and back to Home each open that place\'s last session', async () => {
    await startIn(S.home);
    await openPlace(A);
    expect([thread(), desk().view, desk().project]).toEqual([S.a.id, 'kanban', A]);
    await openPlace(B);
    expect([thread(), desk().view, desk().project]).toEqual([S.b.id, 'kanban', B]);
    await openPlace(HOME);
    expect([thread(), desk().view, desk().project]).toEqual([S.home.id, 'home', undefined]);
    expect(shown.at(-1)).toBe(S.home.id);
    expect(get(placeError)).toBeNull();
  });

  it('the Desk moves at once, before the session has answered', async () => {
    await startIn(S.home);
    const release = be.hold('get_active_session');
    const move = openPlace(A);
    expect(desk()).toMatchObject({ view: 'kanban', project: A });
    expect(moveUnderWay()).toBe(true);
    release();
    await move;
    expect(moveUnderWay()).toBe(false);
    expect(thread()).toBe(S.a.id);
  });

  it('#1215 two quick clicks: the second wins though the first answers last', async () => {
    await startIn(S.home);
    const release = be.hold('get_active_session', (a) => a.projectId === A);
    const first = openPlace(A);
    await openPlace(B);
    release();
    await first;
    await settle();
    expect([thread(), desk().project]).toEqual([S.b.id, B]);
    expect(shown).not.toContain(S.a.id);
  });

  it('#1215 the same place again loads no messages', async () => {
    await startIn(S.a);
    await openPlace(A);
    expect(desk()).toMatchObject({ view: 'kanban', project: A });
    expect([asked(A), be.count('load_chat_messages'), thread()]).toEqual([0, 0, S.a.id]);
  });

  it('two clicks on one place while it is still loading end with its messages on screen', async () => {
    await startIn(S.home);
    const release = be.hold('load_chat_messages', (a) => a.sessionId === S.a.id);
    const first = openPlace(A);
    await settle();
    const second = openPlace(A);
    release();
    await Promise.all([first, second]);
    expect(shown.at(-1)).toBe(S.a.id);
    expect(asked(A)).toBe(1);
  });

  it('leaving Settings for the same place loads the messages: the chat was taken away there', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'settings' });
    be.calls.length = 0;
    await openPlace(A);
    expect(be.count('load_chat_messages', (a) => a.sessionId === S.a.id)).toBe(1);
  });

  it('#1215 a failed session keeps the chat, moves the Desk, and says so', async () => {
    await startIn(S.home);
    be.failing.add('get_active_session');
    await openPlace(A);
    expect([thread(), desk().project]).toEqual([S.home.id, A]);
    expect(get(placeError)).toMatch(/could not be opened/);
    be.failing.clear();
    await openPlace(B);
    expect(get(placeError)).toBeNull();
  });

  it('#1215 a folded chat stays folded', async () => {
    await startIn(S.home);
    chatSidebarOpen.set(false);
    await openPlace(A);
    expect([thread(), get(chatSidebarOpen)]).toEqual([S.a.id, false]);
  });

  it('#1215 leaving a job visit by a place clears Back', async () => {
    await startIn(S.jobA);
    jobSessionBackTarget.set(S.home.id);
    await openPlace(A);
    expect([thread(), get(jobSessionBackTarget)]).toEqual([S.a.id, null]);
  });

  it('a session opened by hand while a place is loading stays open', async () => {
    await startIn(S.home);
    const release = be.hold('get_active_session');
    const move = openPlace(A);
    await openSessionInChat(S.b);
    release();
    await move;
    expect(thread()).toBe(S.b.id);
  });
});

describe('#1215 the rule\'s table: Home and Project A, against each item and each page', () => {
  const items = (p: string, note: string) => [
    ['its board', { view: 'kanban', projectId: p }], ['a note or sheet', { view: 'note_editor', noteId: note, projectId: p }],
    ['a note whose project is looked up', { view: 'note_editor', noteId: note }], ['its settings', { view: 'project_config', projectId: p }],
  ] as Array<[string, any]>;
  const pages = ['due_today', 'jobs', 'all_tasks', 'trash', 'project_list', 'settings', 'project_config', 'home'] as CanvasViewType[];

  it.each(items(A, 'note-a'))('Home, any project\'s item: %s. The chat stays', async (_name, to) => {
    await startIn(S.home);
    await navigateTo(to);
    await settle();
    expect([thread(), asked(A), desk().view]).toEqual([S.home.id, 0, to.view]);
  });

  it.each(items(A, 'note-a'))('Project A, its own item: %s. The chat stays, and no session is asked for', async (_name, to) => {
    await startIn(S.a);
    await navigateTo(to);
    await settle();
    expect([thread(), asked(A), desk().view]).toEqual([S.a.id, 0, to.view]);
  });

  it.each(items(B, 'note-b'))('Project A, a Project B item: %s. The chat moves, and the Desk keeps the item', async (_name, to) => {
    await startIn(S.a);
    await navigateTo(to);
    await settle();
    expect([thread(), desk().view, desk().project, desk().note]).toEqual([S.b.id, to.view, B, to.noteId]);
    expect(shown.at(-1)).toBe(S.b.id);
  });

  it.each(pages)('a page with no project (%s) moves neither', async (view) => {
    for (const s of [S.home, S.a]) {
      await startIn(s);
      await navigateTo({ view });
      await settle();
      expect([thread(), be.count('get_active_session')]).toEqual([s.id, 0]);
    }
  });

  it('#1215 from a project\'s session, another project\'s item opened by hand moves the chat to that project and keeps the item on the Desk', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'kanban', projectId: A });
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    await settle();
    expect(currentPlace()).toBe(B);
    expect([thread(), desk()]).toEqual([S.b.id, { view: 'note_editor', project: B, note: 'note-b' }]);
  });
});

describe('the rule follows any write to the Desk', () => {
  it('#1215 the direct writers move the chat too: a link in a note, and Cmd+N', async () => {
    await startIn(S.a);
    await selectNote({ id: 'note-b', slug: 'note-b', title: 'B', notebook: '' } as any, { projectId: B });
    await settle();
    expect([thread(), desk().note]).toEqual([S.b.id, 'note-b']);

    await startIn(S.a);
    h.invoke.mockImplementation(async (cmd: string, args: any) =>
      cmd === 'create_note' ? { id: 'made', title: 'Untitled', slug: 'made', project_id: B } : be.invoke(cmd, args));
    await createNewNote(B);
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual([S.b.id, 'note_editor', B]);
  });

  it('what an agent opens does not move the chat, and the next thing opened by hand does', async () => {
    await startIn(S.a);
    await openedByAgent(() => navigateTo({ view: 'kanban', projectId: B }));
    await settle();
    expect([thread(), desk().project]).toEqual([S.a.id, B]);
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    await settle();
    expect(thread()).toBe(S.b.id);
  });

  it('#1215 a folder tab moves nothing', async () => {
    await startIn(S.a);
    await openedByAgent(() => navigateTo({ view: 'kanban', projectId: B }));
    canvasState.update((s) => ({ ...s, context: { ...s.context, folderId: 'folder-1' } }));
    canvasState.update((s) => ({ ...s }));
    await settle();
    expect([thread(), asked(B)]).toEqual([S.a.id, 0]);
  });

  it('#1215 an item opened while a move is loading: the last place wins, for Home and for a project', async () => {
    await startIn(S.a);
    let release = be.hold('get_active_session', (a) => a.projectId === HOME);
    let move = openPlace(HOME);
    await navigateTo({ view: 'kanban', projectId: B });
    release();
    await move;
    await settle();
    expect([thread(), desk().project], 'Home sits beside anything').toEqual([S.home.id, B]);

    release = be.hold('get_active_session', (a) => a.projectId === A);
    move = openPlace(A);
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    release();
    await move;
    await settle();
    expect([thread(), desk().note]).toEqual([S.b.id, 'note-b']);
  });

  it('an item of the place being moved to keeps the move, and one of the place being left drops it', async () => {
    await startIn(S.a);
    let release = be.hold('get_active_session', (a) => a.projectId === B);
    let move = openPlace(B);
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    release();
    await move;
    expect([thread(), desk().note]).toEqual([S.b.id, 'note-b']);

    release = be.hold('get_active_session', (a) => a.projectId === A);
    move = openPlace(A);
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    release();
    await move;
    await settle();
    expect([thread(), desk().note, moveUnderWay()]).toEqual([S.b.id, 'note-b', false]);
  });

  it('#1215 an item of a deleted project moves nothing and creates no session', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'note_editor', noteId: 'note-gone' });
    await settle();
    expect([thread(), desk().note, asked('proj-gone')]).toEqual([S.a.id, 'note-gone', 0]);
    expect(get(placeError), 'the Desk says it').toBeNull();
    await openPlace('proj-gone');
    expect([thread(), asked('proj-gone')]).toEqual([S.a.id, 0]);
    expect(get(placeError)).not.toBeNull();
  });

  it('Pane\'s own system project counts as no project', async () => {
    be.projects.push({ ...mkProject('sys', 'Internal'), is_system: true });
    await startIn(S.a);
    await navigateTo({ view: 'kanban', projectId: 'sys' });
    await settle();
    expect([thread(), asked('sys')]).toEqual([S.a.id, 0]);
  });

  it('a session that cannot be opened keeps the chat and the item, and says so', async () => {
    await startIn(S.a);
    be.failing.add('get_active_session');
    await navigateTo({ view: 'note_editor', noteId: 'note-b', projectId: B });
    await settle();
    expect([thread(), desk().note]).toEqual([S.a.id, 'note-b']);
    expect(get(placeError)).toMatch(/could not be opened/);
  });
});

describe('job visits', () => {
  it('#1215 during a job visit: another project\'s item ends it, the job\'s own item and a page keep it', async () => {
    await startIn(S.jobA);
    jobSessionBackTarget.set(S.home.id);
    await navigateTo({ view: 'jobs' });
    await navigateTo({ view: 'kanban', projectId: A });
    await settle();
    expect([thread(), get(jobSessionBackTarget)]).toEqual([S.jobA.id, S.home.id]);
    await navigateTo({ view: 'kanban', projectId: B });
    await settle();
    expect([thread(), get(jobSessionBackTarget), desk().project]).toEqual([S.b.id, null, B]);
  });

  it('a Home job\'s visit is never ended by an item, and opening a visit leaves the Desk alone', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'kanban', projectId: A });
    await openSessionInChat(S.jobB);
    await settle();
    expect([thread(), desk().project]).toEqual([S.jobB.id, A]);
    await openSessionInChat(S.jobHome);
    jobSessionBackTarget.set(S.a.id);
    await navigateTo({ view: 'kanban', projectId: B });
    await settle();
    expect([thread(), get(jobSessionBackTarget)]).toEqual([S.jobHome.id, S.a.id]);
  });

  it('Back to a session of a deleted project goes to Home', async () => {
    await startIn(S.jobB);
    be.sessions.push(mkSession('old', 'proj-gone'));
    jobSessionBackTarget.set('old');
    await goToJobSessionBackTarget();
    expect([thread(), desk().view]).toEqual([S.home.id, 'home']);
  });
});

describe('a deleted project', () => {
  it('#1215 deleting the open session\'s project moves to Home; a project not listed yet does not', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'kanban', projectId: A });
    projects.set([mkProject(B, 'Beta')]); // the page's list is behind; the backend still has it
    await settle();
    expect(thread()).toBe(S.a.id);
    be.projects = [mkProject(B, 'Beta')];
    projects.set([...be.projects]);
    await settle();
    expect([thread(), desk().view]).toEqual([S.home.id, 'home']);
    expect(asked(A)).toBe(0);
  });

  it('a page with no project stays on the Desk when the chat goes Home', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'jobs' });
    be.projects = [mkProject(B, 'Beta')];
    projects.set([...be.projects]);
    await settle();
    expect([thread(), desk().view]).toEqual([S.home.id, 'jobs']);
  });
});

describe('a new session', () => {
  const made = (project: string) => {
    be.sessions.push(mkSession('new-1', project));
    be.active[project] = 'new-1';
    h.invoke.mockImplementation(async (cmd: string, args: any) => (cmd === 'create_session' ? mkSession('new-1', project) : be.invoke(cmd, args)));
  };

  it('in another place moves you there: the Desk shows it, and the chat is the new session', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'jobs' });
    made(B);
    await createSessionInGroup(B, 'ag1');
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual(['new-1', 'kanban', B]);
    expect(shown.at(-1)).toBe('new-1');
  });

  it('#1215 a new Home session made inside a project moves the Desk to Home', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'note_editor', noteId: 'note-a', projectId: A });
    made(HOME);
    await createSessionInGroup(HOME, 'ag1');
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual(['new-1', 'home', undefined]);
  });

  const keep = { keepDesk: true };
  const beside = async (to: Parameters<typeof navigateTo>[0]) => {
    await startIn(S.home);
    await navigateTo(to);
    await settle();
  };

  it.each([
    ['its board', { view: 'kanban', projectId: B }], ['a note or sheet', { view: 'note_editor', noteId: 'note-b', projectId: B }],
    ['its settings', { view: 'project_config', projectId: B }],
  ] as Array<[string, any]>)('#1255 from the Desk project\'s own row, a Home chat beside %s: the item stays', async (_name, to) => {
    await beside(to);
    const before = desk();
    made(B);
    await createSessionInGroup(B, 'ag1', undefined, undefined, keep);
    await settle();
    expect([thread(), currentPlace(), desk()]).toEqual(['new-1', B, before]);
    expect(shown.at(-1)).toBe('new-1');
  });

  it('#1255 the same without the row moves you to the board, as before', async () => {
    await beside({ view: 'note_editor', noteId: 'note-b', projectId: B });
    made(B);
    await createSessionInGroup(B, 'ag1');
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual(['new-1', 'kanban', B]);
  });

  it.each([
    ['another project\'s note is on the Desk', S.home, { view: 'note_editor', noteId: 'note-a', projectId: A }, B],
    ['a page with no project is on the Desk', S.home, { view: 'jobs' }, B],
    ['the chat is a project\'s', S.a, { view: 'note_editor', noteId: 'note-a', projectId: A }, B],
    ['Home is chosen from inside a project', S.a, { view: 'note_editor', noteId: 'note-a', projectId: A }, HOME],
  ] as Array<[string, typeof S.a, any, string]>)('#1255 the row keeps nothing when %s', async (_name, from, to, chosen) => {
    await startIn(from);
    await navigateTo(to);
    await settle();
    made(chosen);
    await createSessionInGroup(chosen, 'ag1', undefined, undefined, keep);
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual(chosen === HOME ? ['new-1', 'home', undefined] : ['new-1', 'kanban', chosen]);
  });

  it('in the place you are in leaves the Desk as it is', async () => {
    await startIn(S.a);
    await navigateTo({ view: 'note_editor', noteId: 'note-a', projectId: A });
    made(A);
    await createSessionInGroup(A, 'ag1');
    await settle();
    expect([thread(), desk().note]).toEqual(['new-1', 'note-a']);
  });
});

describe('launch', () => {
  const remember = (id: string, projectId: string) => localStorage.setItem('pane-open-session', JSON.stringify({ id, projectId }));

  it('opens the project you were in: its board and its session', async () => {
    projects.set([]);
    remember(S.a.id, A);
    await openLaunchPlace();
    expect([thread(), desk().view, desk().project]).toEqual([S.a.id, 'kanban', A]);
    expect(get(projects).map((p) => p.id), 'the band can name the project').toContain(A);
    expect(be.count('load_chat_messages')).toBe(1);
  });

  it('a Home session, or a deleted project\'s, opens Home', async () => {
    remember(S.home.id, HOME);
    await openLaunchPlace();
    expect([thread(), desk().view]).toEqual([S.home.id, 'home']);
    activeChatThreadId.set(null);
    be.sessions.push(mkSession('old', 'proj-gone'));
    remember('old', 'proj-gone');
    await openLaunchPlace();
    expect([thread(), desk().view]).toEqual([S.home.id, 'home']);
  });

  it('something opened by hand before launch has finished is left alone', async () => {
    remember(S.a.id, A);
    const release = be.hold('load_chat_messages');
    const launch = openLaunchPlace();
    await settle();
    const click = navigateTo({ view: 'jobs' });
    release();
    await Promise.all([launch, click]);
    expect(desk().view).toBe('jobs');
  });
});

describe('#1330 during the Pane Help tour, in its own session, a project\'s name moves only the Desk', () => {
  const touring = (status: 'starting' | 'active' | 'done' | 'skipped', session_id: string = S.home.id) =>
    helpTour.set({ tour: { status, session_id } as any, loaded: true, error: null });

  it('the board opens, and the chat keeps its session without a reload', async () => {
    await startIn(S.home);
    touring('active');
    await openPlace(A);
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual([S.home.id, 'kanban', A]);
    await openPlace(B);
    await settle();
    expect([thread(), desk().view, desk().project]).toEqual([S.home.id, 'kanban', B]);
    expect([asked(A), asked(B), be.count('load_chat_messages'), shown]).toEqual([0, 0, 0, []]);
    expect(moveUnderWay()).toBe(false);
  });

  it('a move already under way is dropped', async () => {
    await startIn(S.home);
    const release = be.hold('get_active_session', (a) => a.projectId === A);
    const before = openPlace(A);
    touring('active');
    await openPlace(B);
    release();
    await before;
    await settle();
    expect([thread(), desk().project]).toEqual([S.home.id, B]);
  });

  it('from Settings, where there is no chat, the messages are loaded', async () => {
    await startIn(S.home);
    touring('active');
    canvasState.set({ view: 'settings', data: {}, context: {} });
    await openPlace(A);
    expect(thread()).toBe(S.home.id);
    expect(shown).toEqual([S.home.id]);
  });

  it('Home works as it does', async () => {
    await startIn(S.home);
    touring('active');
    await openPlace(A);
    await openPlace(HOME);
    expect([thread(), desk().view]).toEqual([S.home.id, 'home']);
  });

  it.each(['starting', 'done', 'skipped'] as const)('a %s tour moves the chat as always', async (status) => {
    await startIn(S.home);
    touring(status);
    await openPlace(A);
    expect([thread(), desk().project]).toEqual([S.a.id, A]);
  });

  it('another Home session moves the chat as always', async () => {
    await startIn(S.home);
    touring('active', 'another-session');
    await openPlace(A);
    expect([thread(), desk().project]).toEqual([S.a.id, A]);
  });

  it('a project session moves the chat as always', async () => {
    await startIn(S.a);
    touring('active');
    await openPlace(B);
    expect([thread(), desk().project]).toEqual([S.b.id, B]);
  });
});
