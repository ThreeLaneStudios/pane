/**
 * deskBack.session.test.ts: #1222 (part of #799), spec `docs/spec/home-views.md` §42.2 and §42.4. Back on
 * the Desk and the chat. Back only calls `navigateTo`; the place rule moves the chat. Both are real here.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

import ChatSidebar from '$lib/components/ChatSidebar.svelte';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, jobSessionBackTarget, projects } from '$lib/stores/app';
import { deskSteps, goBackOnDesk, startDeskHistory } from '$lib/stores/deskHistory';
import { navigateTo } from './navigation';
import { openSessionInChat } from './openInChat';
import { openPlace, openedByAgent, startPlaceRule } from './openPlace';

const [A, B, C] = ['proj-a', 'proj-b', 'proj-c'];
const S = {
  home: mkSession('home-1', HOME), a: mkSession('a-1', A), b: mkSession('b-1', B), c: mkSession('c-1', C),
  jobB: mkSession('job-b', B, { origin: 'schedule' }), jobHome: mkSession('job-home', HOME, { origin: 'schedule' }),
};
const NOTES: Record<string, string> = { 'note-a': A, 'note-b': B, 'note-c': C };
let be: PlaceBackend;
let stops: Array<() => void>;

const thread = () => get(activeChatThreadId);
const desk = () => { const { view, context } = get(canvasState); return context.noteId ?? context.projectId ?? view; };
const board = (projectId: string) => navigateTo({ view: 'kanban', projectId });
const note = (noteId: string) => navigateTo({ view: 'note_editor', noteId, projectId: NOTES[noteId] });
async function back() {
  be.calls.length = 0;
  await goBackOnDesk();
  await settle();
}
/** The chat is in `session`, and the Desk and its history are empty. */
async function startIn(session: typeof S.a) {
  canvasState.set({ view: 'home', data: {}, context: {} });
  await openSessionInChat(session);
}

beforeAll(forwardWindowEvents);
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta'), mkProject(C, 'Gamma')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id, [A]: S.a.id, [B]: S.b.id, [C]: S.c.id };
  be.notes = NOTES;
  be.messages = { [S.a.id]: [{ id: 'm-a', thread_id: S.a.id, role: 'assistant', content: 'said in Alpha', created_at: '' }] };
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    return cmd === 'get_note_ref' ? { title: args.noteId, project_id: NOTES[args.noteId], folder_id: null, deleted_at: null } : out;
  });
  projects.set(be.projects);
  jobSessionBackTarget.set(null);
  stops = [startPlaceRule(), startDeskHistory()];
});
afterEach(async () => {
  stops.forEach((s) => s());
  await settle();
  cleanup();
  activeChatThreadId.set(null);
});

describe('Back and the place rule', () => {
  it('#1222 Back to another project\'s item moves the chat and keeps the item; a Home chat and a page do not move it', async () => {
    await startIn(S.a);
    await note('note-a');
    await openPlace(B);
    await back();
    expect([desk(), thread()], 'B to an A note').toEqual(['note-a', S.a.id]);

    await startIn(S.a);
    await board(A);
    await navigateTo({ view: 'jobs' });
    await note('note-b');
    await settle();
    expect(thread()).toBe(S.b.id);
    await back();
    expect([desk(), thread()], 'a page moves nothing').toEqual(['jobs', S.b.id]);
    await back();
    expect([desk(), thread()], 'A\'s board').toEqual([A, S.a.id]);

    await startIn(S.home);
    await board(A);
    await note('note-b');
    await back();
    expect([desk(), thread()], 'Home sits beside anything').toEqual([A, S.home.id]);
    expect(be.count('load_chat_messages'), 'and it is not loaded again').toBe(0);
  });

  it('what an agent opened is a step; back to it is by hand, so the chat goes there', async () => {
    await startIn(S.a);
    await board(A);
    await openedByAgent(() => note('note-b'));
    await settle();
    expect(thread()).toBe(S.a.id);
    await back();
    expect([desk(), thread()]).toEqual([A, S.a.id]);
    await openedByAgent(() => note('note-b'));
    await board(A);
    await back();
    expect([desk(), thread()]).toEqual(['note-b', S.b.id]);
  });

  it('#1222 during a job visit, Back to a third project ends the visit', async () => {
    const visit = async (job: typeof S.a, from: string) => { jobSessionBackTarget.set(from); await openSessionInChat(job); };
    await startIn(S.home);
    await note('note-c');
    await board(B);
    await navigateTo({ view: 'jobs' });
    await visit(S.jobB, S.home.id);
    await back();
    expect([desk(), thread(), get(jobSessionBackTarget)], 'the job\'s own item keeps it').toEqual([B, S.jobB.id, S.home.id]);
    await back();
    expect([desk(), thread(), get(jobSessionBackTarget)]).toEqual(['note-c', S.c.id, null]);
    // A Home job's visit stays.
    await startIn(S.home);
    await board(A);
    await board(B);
    await visit(S.jobHome, S.home.id);
    await back();
    expect([desk(), thread(), get(jobSessionBackTarget)]).toEqual([A, S.jobHome.id, S.home.id]);
  });

  it('Back while the chat is still loading a place ends with that place\'s messages on screen', async () => {
    const shown: string[] = [];
    const onShown = (e: Event) => { const d = (e as CustomEvent).detail; if (d.shouldLoadMessages) shown.push(d.threadId); };
    globalThis.addEventListener('pane-navigation-complete', onShown);
    await startIn(S.a);
    await navigateTo({ view: 'jobs' });
    const release = be.hold('load_chat_messages', (a) => a.sessionId === S.b.id);
    const move = openPlace(B);
    await settle();
    expect(thread()).toBe(S.b.id);
    const press = goBackOnDesk();
    await settle();
    release();
    await Promise.all([move, press]);
    globalThis.removeEventListener('pane-navigation-complete', onShown);
    expect([desk(), shown.at(-1)]).toEqual(['jobs', S.b.id]);
  });
});

it('#1222 Back from Settings loads the chat\'s messages', async () => {
  // As the page does: the chat is taken away on Settings and mounted again when it is left.
  let mounted = false;
  stops.push(canvasState.subscribe(({ view }) => {
    if (view === 'settings') { cleanup(); mounted = false; }
    else if (!mounted) { mounted = true; render(ChatSidebar, { layoutMode: 'sidebar', alwaysOpen: true }); }
  }));
  await startIn(S.a);
  await board(A);
  await waitFor(() => expect(screen.getByText('said in Alpha')).toBeTruthy());
  await navigateTo({ view: 'settings' });
  expect(screen.queryByText('said in Alpha')).toBeNull();
  await goBackOnDesk();
  expect([desk(), get(deskSteps).length]).toEqual([A, 0]);
  await waitFor(() => expect(screen.getByText('said in Alpha')).toBeTruthy());
});

it('#1222 the offer\'s button adds one step, and Back returns the chat with it', async () => {
  // A's agent was asked for a B note, then for Home. Neither was shown; each has its button.
  const saved = [{ note_id: 'note-b', note_title: 'Plan', project_id: B, project_name: 'Beta' }, { view: 'home' }];
  be.messages[S.a.id] = [{ id: 'm-a', thread_id: S.a.id, role: 'assistant', content: 'said in Alpha', created_at: '', tool_calls: JSON.stringify(saved.map((offered) => ({ name: 'navigate', params: {}, offered }))) } as any];
  render(ChatSidebar, { layoutMode: 'sidebar', alwaysOpen: true });
  await startIn(S.a);
  await board(A);
  const button = (name: string) => waitFor(() => screen.getByRole('button', { name }));
  await button('Open Beta');
  expect(get(deskSteps), 'a refused request is not a step').toEqual([]);

  await fireEvent.click(await button('Open Beta'));
  await waitFor(() => expect(thread()).toBe(S.b.id));
  await settle();
  expect([desk(), get(deskSteps).map((s) => s.projectId)]).toEqual(['note-b', [A]]);
  await back();
  expect([desk(), thread(), get(deskSteps).length]).toEqual([A, S.a.id, 0]);

  await navigateTo({ view: 'jobs' });
  await fireEvent.click(await button('Go to Home'));
  await waitFor(() => expect(thread()).toBe(S.home.id));
  expect([desk(), get(deskSteps)], 'Home empties the history').toEqual(['home', []]);
});
