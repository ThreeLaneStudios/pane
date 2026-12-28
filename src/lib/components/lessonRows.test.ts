/**
 * lessonRows.test.ts: #1330, spec `docs/spec/onboarding.md` §6.8.
 *
 * A click on a row of "Getting started" scrolls the chat to that lesson. The real list, ChatSidebar,
 * ChatPanel, stores, and open path run over one small backend that pages messages as the app's does.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

import { activeChatThreadId, chatSidebarOpen, projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
import { receiptAnchor } from '$lib/jobReceipt';
import { openSessionInChat } from '$lib/services/openInChat';
import ChatSidebar from './ChatSidebar.svelte';
import GettingStarted from './GettingStarted.svelte';

const HELP = { ...mkSession('sess-help', HOME), title: 'Pane Help' };
const OTHER = { ...mkSession('sess-other', HOME), title: 'Other' };
const rowId = (n: number) => `help-${HELP.id}-l${n}`;
const msg = (id: string, content: string, thread = HELP.id) => ({ id, thread_id: thread, role: 'assistant', content, created_at: '' });
const lesson = (n: number) => msg(rowId(n), `Lesson ${n} words`);
const filler = (from: number, many: number) => Array.from({ length: many }, (_, i) => msg(`m-${from + i}`, `chatter ${from + i}`));

const tour = {
  status: 'active', agent_id: 'ag1', session_id: HELP.id, lesson_id: 'l3', lesson_number: 3, agent_name: 'Guide',
  agent_description: '', session_name: 'Pane Help', list_title: 'Getting started', lesson_count: 4,
  desk_project_id: null,
  lessons: [1, 2, 3, 4].map((n) => ({ id: `l${n}`, number: n, title: `Title ${n}`, subtitle: '', desk: n === 2 ? 'all_projects' : 'jobs', done: n < 3, current: n === 3 })),
};

let be: PlaceBackend;
let failOlder: boolean;
let scrolled: Array<[string | null, ScrollLogicalPosition | undefined]>;

async function backend(cmd: string, args: any = {}) {
  if (cmd.startsWith('help_tour_')) {
    be.calls.push({ cmd, args });
    return tour;
  }
  if (cmd === 'load_chat_messages') {
    be.calls.push({ cmd, args });
    const offset = args.offset ?? 0;
    if (offset && failOlder) throw 'database is locked';
    const newestFirst = [...(be.messages[args.sessionId] ?? [])].reverse();
    return newestFirst.slice(offset, offset + args.limit);
  }
  return be.invoke(cmd, args);
}

beforeAll(forwardWindowEvents);
beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  localStorage.clear();
  be = makePlaceBackend();
  be.sessions = [HELP, OTHER];
  be.messages = { [HELP.id]: [lesson(1), lesson(2), lesson(3)], [OTHER.id]: [msg('o1', 'earlier in other', OTHER.id)] };
  failOlder = false;
  scrolled = [];
  (Element.prototype as any).scrollIntoView = function (this: Element, how?: ScrollIntoViewOptions) {
    scrolled.push([this.getAttribute('data-message-id'), how?.block]);
  };
  h.invoke.mockImplementation(backend);
  helpTour.set({ tour: null, loaded: false, error: null });
  receiptAnchor.set(null);
  projects.set([]);
  canvasState.set({ view: 'getting_started', data: {}, context: {} } as any);
});
afterEach(() => {
  cleanup();
  activeChatThreadId.set(null);
  receiptAnchor.set(null);
});

const panel = () => document.querySelector('.chat-panel')!;
const rowButton = (n: number) => screen.queryByRole('button', { name: new RegExp(`^Show lesson ${n},`) });
const offsets = () => be.calls.filter((c) => c.cmd === 'load_chat_messages' && c.args.offset).map((c) => c.args.offset);
const pause = () => new Promise((r) => setTimeout(r, 150));

async function show(session = HELP) {
  render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  render(GettingStarted, { props: {} });
  await refreshHelpTour();
  await openSessionInChat(session);
  await waitFor(() => expect(panel().textContent).toContain(session === HELP ? 'words' : 'earlier in other'));
  await waitFor(() => expect(rowButton(1)).not.toBeNull());
  await pause();
  scrolled = [];
  be.calls.length = 0;
}

async function click(n: number) {
  await fireEvent.click(rowButton(n)!);
}

/** The click moved neither the tour nor the Desk. */
function unmoved() {
  expect(get(canvasState).view).toBe('getting_started');
  expect(be.calls.filter((c) => c.cmd === 'help_tour_next' || c.cmd === 'help_tour_skip')).toEqual([]);
  expect(screen.getByText('You are here').closest('li')!.getAttribute('value')).toBe('3');
}

describe('a click on a lesson row', () => {
  it('the "You are here" row scrolls the chat and opens its lesson\'s screen', async () => {
    await show();
    await click(3);
    await waitFor(() => expect(scrolled).toEqual([[rowId(3), 'start']]));
    await waitFor(() => expect(get(canvasState).view).toBe('jobs'));
    expect(get(activeChatThreadId)).toBe(HELP.id);
    expect(be.calls.filter((c) => c.cmd === 'help_tour_next' || c.cmd === 'load_chat_messages')).toEqual([]);
  });

  it.each([1, 2])('a finished row scrolls the chat to lesson %i, top aligned, and keeps the list', async (n) => {
    await show();
    await click(n);
    await waitFor(() => expect(scrolled).toEqual([[rowId(n), 'start']]));
    expect(get(receiptAnchor)).toBeNull();
    expect(be.calls.filter((c) => c.cmd === 'switch_session'), 'the session is already open').toEqual([]);
    unmoved();
  });

  it('opens the tour session first when another one is open', async () => {
    await show(OTHER);
    await click(1);
    await waitFor(() => expect(scrolled).toEqual([[rowId(1), 'start']]));
    expect(get(activeChatThreadId)).toBe(HELP.id);
    unmoved();
  });

  it('loads older pages until a lesson older than the loaded one is there, then scrolls to it', async () => {
    be.messages[HELP.id] = [lesson(1), ...filler(0, 120), lesson(2), lesson(3)];
    await show();
    expect(panel().querySelector(`[data-message-id="${rowId(1)}"]`)).toBeNull();
    await click(1);
    await waitFor(() => expect(scrolled).toEqual([[rowId(1), 'start']]));
    expect(offsets()).toEqual([50, 100]);
    await pause();
    expect(scrolled).toEqual([[rowId(1), 'start']]);
    unmoved();
  });

  it('says so, without scrolling, when the lesson is in no page', async () => {
    be.messages[HELP.id] = [...filler(0, 60), lesson(2), lesson(3)];
    await show();
    await click(1);
    await waitFor(() => expect(screen.getByText('That lesson is no longer in this chat.')).not.toBeNull());
    expect(offsets()).toEqual([50, 100]);
    expect(get(receiptAnchor)).toBeNull();
    await pause();
    expect(scrolled).toEqual([]);
  });

  it('shows a failed older load, and the next click skips no page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    be.messages[HELP.id] = [lesson(1), ...filler(0, 60), lesson(2), lesson(3)];
    await show();
    failOlder = true;
    await click(1);
    await waitFor(() => expect(screen.getByText('Could not load earlier messages.')).not.toBeNull());
    expect(get(receiptAnchor)).toBeNull();
    expect(scrolled).toEqual([]);
    failOlder = false;
    be.calls.length = 0;
    await click(1);
    await waitFor(() => expect(scrolled).toEqual([[rowId(1), 'start']]));
    expect(offsets()).toEqual([50]);
  });

  it('unfolds a folded chat', async () => {
    await show();
    chatSidebarOpen.set(false);
    await settle();
    await click(1);
    await waitFor(() => expect(get(chatSidebarOpen)).toBe(true));
  });
});
