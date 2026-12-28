/**
 * lessonDesk.test.ts: #1330, spec `docs/spec/onboarding.md` §6.8.
 *
 * The Desk follows the lesson: each value the lesson file can name, the relaunch, and "Try again".
 * The real `navigateTo`, open path, and stores run over one small backend.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, activeSessionOrigin, activeSessionProjectId, projects } from '$lib/stores/app';
import { helpTour } from '$lib/stores/helpTour';
import { openSessionInChat } from '$lib/services/openInChat';
import { openHelpTour } from '$lib/services/openHelpTour';
import { openLaunchPlace, startPlaceRule } from '$lib/services/openPlace';
import { lessonDeskError, openLessonDesk } from '$lib/services/showLesson';

const NEW = 'proj-new';
const HELP = mkSession('sess-help', HOME);
const OTHER = mkSession('sess-other', HOME);
const A = mkSession('sess-a', 'proj-old');

type Desk = 'lessons' | 'all_projects' | 'project_board' | 'jobs' | 'unchanged';
type Status = 'active' | 'done' | 'skipped';
const tour = (desk: Desk, over: { status?: Status; desk_project_id?: string | null } = {}) =>
  ({
    status: over.status ?? 'active', session_id: HELP.id, lesson_id: 'l2', lesson_number: 2,
    desk_project_id: over.desk_project_id === undefined ? NEW : over.desk_project_id,
    lessons: [
      { id: 'l1', number: 1, desk: 'jobs', done: true, current: false },
      { id: 'l2', number: 2, desk, done: over.status === 'done', current: over.status !== 'done' },
    ],
  }) as any;

let be: PlaceBackend;
let saved: ReturnType<typeof tour> | null;
let stopRule: () => void;
let loads: number;
const desk = () => { const { view, context } = get(canvasState); return { view, project: context.projectId }; };

beforeAll(forwardWindowEvents);
beforeEach(async () => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject('proj-old', 'Old'), mkProject(NEW, 'New')];
  be.sessions = [HELP, OTHER, A];
  be.active = { [HOME]: OTHER.id };
  saved = null;
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'help_tour_state') {
      be.calls.push({ cmd, args });
      if (be.failing.has(cmd)) throw 'The saved help tour cannot be read';
      return saved;
    }
    return be.invoke(cmd, args);
  });
  projects.set(be.projects);
  activeNote.set(null);
  activeChatThreadId.set(null);
  activeSessionOrigin.set(null);
  activeSessionProjectId.set(null);
  helpTour.set({ tour: null, loaded: false, error: null });
  lessonDeskError?.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} });
  await openSessionInChat(HELP);
  loads = be.count('load_chat_messages');
  stopRule = startPlaceRule();
});
afterEach(async () => {
  stopRule();
  await settle();
});

/** The chat is left exactly as it was: same session, nothing loaded again, nothing asked of the AI. */
function chatUntouched() {
  expect(get(activeChatThreadId)).toBe(HELP.id);
  expect(be.count('load_chat_messages')).toBe(loads);
  expect(be.count('ai_chat_stream')).toBe(0);
  expect(be.count('get_active_session')).toBe(0);
}

describe('the screen a lesson names', () => {
  it.each([
    ['lessons', 'getting_started', undefined],
    ['all_projects', 'project_list', undefined],
    ['project_board', 'kanban', NEW],
    ['jobs', 'jobs', undefined],
  ] as const)('%s opens %s and leaves the chat as it is', async (value, view, project) => {
    await openLessonDesk(tour(value));
    await settle();
    expect(desk()).toEqual({ view, project });
    chatUntouched();
  });

  it('unchanged leaves the Desk, or shows the list where the Desk has nothing yet', async () => {
    canvasState.set({ view: 'trash', data: {}, context: {} });
    await openLessonDesk(tour('unchanged'));
    expect(desk().view).toBe('trash');
    await openLessonDesk(tour('unchanged'), { listIfUnchanged: true });
    expect(desk().view).toBe('getting_started');
  });

  it('a finished tour shows the lesson list', async () => {
    await openLessonDesk(tour('jobs', { status: 'done' }));
    expect(desk().view).toBe('getting_started');
  });

  it.each([
    ['there is no project', null],
    ['the project is gone', 'proj-gone'],
  ])('project_board shows All Projects when %s', async (_why, id) => {
    await openLessonDesk(tour('project_board', { desk_project_id: id }));
    expect(desk()).toEqual({ view: 'project_list', project: undefined });
  });

  it('project_board loads a project the page does not hold yet', async () => {
    projects.set([]);
    await openLessonDesk(tour('project_board'));
    expect(desk()).toEqual({ view: 'kanban', project: NEW });
    expect(get(projects).map((p) => p.id)).toContain(NEW);
  });

  it('clears an open note first', async () => {
    canvasState.set({ view: 'note_editor', data: {}, context: { noteId: 'note-1', projectId: NEW } });
    activeNote.set({ id: 'note-1' } as any);
    await openLessonDesk(tour('jobs'));
    expect(get(activeNote)).toBeNull();
    expect(desk().view).toBe('jobs');
  });

  it('moves nothing once another session is open', async () => {
    await openSessionInChat(OTHER);
    await openLessonDesk(tour('jobs'));
    expect(desk().view).toBe('home');
  });

  it('records a screen that could not be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    projects.set([]);
    be.failing.add('get_projects');
    await openLessonDesk(tour('project_board'));
    expect(get(lessonDeskError)).toContain('get_projects failed');
    be.failing.delete('get_projects');
    await openLessonDesk(tour('project_board'));
    expect(get(lessonDeskError)).toBeNull();
  });
});

describe('relaunch', () => {
  /** A new launch: nothing open, and the last session remembered. */
  async function relaunch(remembered = HELP) {
    await openSessionInChat(remembered);
    activeChatThreadId.set(null);
    activeSessionProjectId.set(null);
    canvasState.set({ view: 'home', data: {}, context: {} });
    be.calls.length = 0;
    await openLaunchPlace();
    await settle();
  }

  it.each([
    ['jobs', 'jobs'],
    ['project_board', 'kanban'],
    ['unchanged', 'getting_started'],
    ['lessons', 'getting_started'],
  ] as const)('an active tour in its own session opens %s as %s', async (value, view) => {
    saved = tour(value);
    await relaunch();
    expect(desk().view).toBe(view);
    expect(get(activeChatThreadId)).toBe(HELP.id);
  });

  it.each(['skipped', 'done'] as const)('a %s tour launches as before', async (status) => {
    saved = tour('jobs', { status });
    await relaunch();
    expect(desk().view).toBe('home');
  });

  it('another Home session launches as before', async () => {
    saved = tour('jobs');
    await relaunch(OTHER);
    expect(desk().view).toBe('home');
    expect(get(activeChatThreadId)).toBe(OTHER.id);
  });

  it("a project's session launches on its board, as before", async () => {
    saved = tour('jobs');
    be.active['proj-old'] = A.id;
    await relaunch(A);
    expect(desk()).toEqual({ view: 'kanban', project: 'proj-old' });
  });

  it('a tour that cannot be read leaves Home, without failing the launch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    be.failing.add('help_tour_state');
    await relaunch();
    expect(desk().view).toBe('home');
  });

  it.each([
    ['jobs', 'jobs'],
    ['unchanged', 'getting_started'],
  ] as const)('"Try again" opens %s as %s', async (value, view) => {
    saved = tour(value);
    await openHelpTour(saved);
    await settle();
    expect(desk().view).toBe(view);
  });

  it('setup landing on a finished tour shows the list', async () => {
    saved = tour('jobs', { status: 'done' });
    await openHelpTour(saved);
    expect(desk().view).toBe('getting_started');
  });
});
