/**
 * LessonBar.test.ts: #1304 (Part of #1182), spec `docs/spec/onboarding.md` §6.8.
 *
 * The lesson bar in Pane Help. The real ChatSidebar, ChatPanel, stream manager, stores, and open
 * path run over one small backend that also answers the tour commands.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn(), stream: [] as Array<(e: any) => void>, navError: null as string | null }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: any) => void) => {
    if (name === 'ai-stream-chunk') h.stream.push(cb);
    return () => {};
  }),
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
// The real navigation, except where a test makes it fail.
vi.mock('$lib/services/navigation', async (original) => {
  const real = await original<typeof import('$lib/services/navigation')>();
  return {
    ...real,
    navigateTo: async (...args: Parameters<typeof real.navigateTo>) => {
      if (h.navError) throw h.navError;
      return real.navigateTo(...args);
    },
  };
});

import { activeChatThreadId, projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
import { streamManager } from '$lib/services/streamManager';
import { openSessionInChat } from '$lib/services/openInChat';
import ChatSidebar from './ChatSidebar.svelte';

// Both sessions carry the tour's title, so only the saved session id can tell them apart.
const HELP = { ...mkSession('sess-help', HOME), title: 'Pane Help' };
const OTHER = { ...mkSession('sess-other', HOME), title: 'Pane Help' };
const TITLES = ['About Pane', 'Projects', 'Tasks', 'Templates', 'Agents', 'Sessions'];
/** The screen each lesson names, as `help_tour_state` sends it. */
const DESKS = ['lessons', 'all_projects', 'project_board', 'jobs', 'unchanged', 'lessons'];

type Status = 'starting' | 'active' | 'done' | 'skipped';
let tour: { status: Status; number: number; skipped: number[] } | null;
let be: PlaceBackend;
/** Set by a test to replace what `help_tour_next` does. */
let next: ((args: any) => Promise<any>) | null;
let skipError: string | null;

const rowId = (n: number) => `help-${HELP.id}-l${n}`;
const lessonRow = (n: number) => ({ id: rowId(n), session_id: HELP.id, lesson_id: `l${n}`, content: `Lesson ${n} words` });
const applicable = () => TITLES.map((_, i) => i + 1).filter((n) => !tour!.skipped.includes(n));

function state() {
  if (!tour) return null;
  return {
    status: tour.status,
    agent_id: 'ag1',
    session_id: HELP.id,
    lesson_id: `l${tour.number}`,
    lesson_number: tour.number,
    agent_name: 'Guide',
    agent_description: '',
    session_name: 'Pane Help',
    list_title: 'Getting started',
    lesson_count: TITLES.length,
    desk_project_id: null,
    lessons: applicable().map((n) => ({
      id: `l${n}`, number: n, title: TITLES[n - 1], subtitle: '', desk: DESKS[n - 1],
      done: tour!.status === 'done' || n < tour!.number, current: tour!.status !== 'done' && n === tour!.number,
    })),
  };
}

function advance() {
  const following = applicable().find((n) => n > tour!.number);
  if (following === undefined) {
    tour!.status = 'done';
    return null;
  }
  tour!.number = following;
  return lessonRow(following);
}

async function backend(cmd: string, args: any = {}) {
  if (cmd.startsWith('help_tour_')) {
    be.calls.push({ cmd, args });
    if (cmd === 'help_tour_state') return state();
    if (cmd === 'help_tour_next') return next ? next(args) : advance();
    if (cmd === 'help_tour_skip') {
      if (skipError) throw skipError;
      tour!.status = 'skipped';
      return state();
    }
  }
  return be.invoke(cmd, args);
}

beforeAll(forwardWindowEvents);
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.sessions = [HELP, OTHER];
  const row = (id: string, thread: string, content: string, role = 'assistant') => ({ id, thread_id: thread, role, content, created_at: '' });
  be.messages = {
    [HELP.id]: [1, 2, 3].map((n) => row(rowId(n), HELP.id, `Lesson ${n} words`)),
    [OTHER.id]: [row('o1', OTHER.id, 'earlier in other')],
  };
  tour = { status: 'active', number: 3, skipped: [] };
  next = null;
  skipError = null;
  h.navError = null;
  h.invoke.mockImplementation(backend);
  helpTour.set({ tour: null, loaded: false, error: null });
  projects.set([]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});
afterEach(() => {
  cleanup();
  streamManager.cancel();
  activeChatThreadId.set(null);
});

const panel = () => document.querySelector('.chat-panel')!;
const bar = () => screen.queryByTestId('lesson-bar');
const nextButton = () => screen.queryByRole('button', { name: 'Next' }) as HTMLButtonElement | null;
const skipButton = () => screen.queryByRole('button', { name: 'Skip' }) as HTMLButtonElement | null;
const allLessons = () => screen.queryByRole('button', { name: 'All lessons' }) as HTMLButtonElement | null;
const calls = (cmd: string) => be.calls.filter((c) => c.cmd === cmd);
const count = (text: string) => panel().textContent!.split(text).length - 1;

async function show(session = HELP) {
  render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  await waitFor(() => expect(h.stream.length).toBeGreaterThan(0));
  await refreshHelpTour();
  await open(session);
}
async function open(session: typeof HELP) {
  await openSessionInChat(session);
  await waitFor(() => expect(get(activeChatThreadId)).toBe(session.id));
  await waitFor(() => expect(panel().textContent).toContain(session === HELP ? 'Lesson 3' : 'earlier in other'));
  await settle();
}
async function ask(text: string) {
  const box = screen.getByPlaceholderText('Message your agents…');
  await fireEvent.input(box, { target: { value: text } });
  await fireEvent.keyDown(box, { key: 'Enter' });
}

describe('where the lesson bar shows', () => {
  it('shows the lesson number, Skip, and Next in the tour session', async () => {
    await show();
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 3 of 6'));
    expect(nextButton()).not.toBeNull();
    expect(skipButton()).not.toBeNull();
    expect(allLessons()).not.toBeNull();
  });

  it('is not in another session with the same title, and comes back with the tour session', async () => {
    await show(OTHER);
    expect(bar()).toBeNull();
    await open(HELP);
    await waitFor(() => expect(bar()).not.toBeNull());
    await open(OTHER);
    expect(bar()).toBeNull();
  });

  it.each(['starting', 'done', 'skipped'] as const)('is not shown for a %s tour', async (status) => {
    tour!.status = status;
    await show();
    expect(bar()).toBeNull();
  });

  it('is not shown with no tour', async () => {
    tour = null;
    await show();
    expect(bar()).toBeNull();
  });

  it('keeps the file count and numbers when a lesson does not apply', async () => {
    tour!.skipped = [4];
    await show();
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 5 of 6'));
  });

  it('stays when the user asks a question', async () => {
    await show();
    await ask('what is a sheet?');
    await waitFor(() => expect(calls('ai_chat_stream').length).toBe(1));
    expect(bar()!.textContent).toContain('Lesson 3 of 6');
  });
});

describe('All lessons', () => {
  it('opens the lesson list on the Desk and keeps the open session and its chat', async () => {
    await show();
    await fireEvent.click(allLessons()!);
    await waitFor(() => expect(get(canvasState).view).toBe('getting_started'));
    await settle();
    expect(get(activeChatThreadId)).toBe(HELP.id);
    expect(panel().textContent).toContain('Lesson 3 words');
    expect(bar()!.textContent).toContain('Lesson 3 of 6');
    expect(count('Lesson 3 words')).toBe(1);
    expect([...calls('help_tour_next'), ...calls('help_tour_skip'), ...calls('ai_chat_stream')]).toEqual([]);
  });

  it('shows its error in the bar when the page cannot be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show();
    h.navError = 'no page';
    await fireEvent.click(allLessons()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toBe('no page'));
  });

  it('is there on the last lesson, where Skip is not', async () => {
    tour!.number = 6;
    be.messages[HELP.id].push({ id: rowId(6), thread_id: HELP.id, role: 'assistant', content: 'Lesson 6 words, after Lesson 3', created_at: '' });
    await show();
    expect(allLessons()).not.toBeNull();
    expect(skipButton()).toBeNull();
  });

  it('is not shown with no bar', async () => {
    tour!.status = 'done';
    await show();
    expect(allLessons()).toBeNull();
  });
});

describe('Next', () => {
  it('sends the current lesson id, adds the returned message once, and reads the tour again', async () => {
    await show();
    const loads = calls('load_chat_messages').length;
    const reads = calls('help_tour_state').length;
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 4 of 6'));
    expect(calls('help_tour_next').map((c) => c.args)).toEqual([{ expectedLessonId: 'l3' }]);
    expect(count('Lesson 4 words')).toBe(1);
    expect(calls('help_tour_state').length).toBeGreaterThan(reads);
    expect(calls('load_chat_messages').length, 'no reload: it would reset paging').toBe(loads);
    expect(calls('ai_chat_stream'), 'no AI call').toEqual([]);
  });

  it('does not add a message the chat already holds', async () => {
    await show();
    next = async () => lessonRow(3);
    await fireEvent.click(nextButton()!);
    await settle();
    expect(panel().querySelectorAll(`[data-message-id="${rowId(3)}"]`).length).toBe(1);
  });

  it('reads the tour again when the backend returns nothing', async () => {
    await show();
    next = async () => {
      tour!.number = 5;
      return null;
    };
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 5 of 6'));
  });

  it('a double click moves one lesson', async () => {
    await show();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    next = async () => {
      await gate;
      return advance();
    };
    const button = nextButton()!;
    button.click();
    button.click();
    await settle();
    expect(nextButton()!.disabled).toBe(true);
    expect(skipButton()!.disabled).toBe(true);
    release();
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 4 of 6'));
    expect(calls('help_tour_next').length).toBe(1);
    await waitFor(() => expect(nextButton()!.disabled).toBe(false));
  });

  it('shows a failure in the bar, and clears it when the next try works', async () => {
    await show();
    next = async () => {
      throw 'Failed to save the lesson message';
    };
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toContain('Failed to save the lesson message'));
    await waitFor(() => expect(nextButton()!.disabled).toBe(false));
    next = null;
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 4 of 6'));
    expect(bar()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows a failed read of the tour in the bar', async () => {
    await show();
    h.invoke.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'help_tour_state') throw 'The saved help tour cannot be read';
      return backend(cmd, args);
    });
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toContain('cannot be read'));
  });

  it('is off while the AI answers or reconnects, and Skip stays on', async () => {
    await show();
    await ask('what is a sheet?');
    await waitFor(() => expect(streamManager.isStreamingThread(HELP.id)).toBe(true));
    expect(nextButton()!.disabled).toBe(true);
    expect(skipButton()!.disabled).toBe(false);
    h.stream.forEach((cb) => cb({ payload: { id: be.streamIds.at(-1), reconnecting: true, retry_attempt: 1 } }));
    await settle();
    expect(nextButton()!.disabled).toBe(true);
    h.stream.forEach((cb) => cb({ payload: { id: be.streamIds.at(-1), done: true, fullText: 'A table.' } }));
    await waitFor(() => expect(nextButton()!.disabled).toBe(false));
  });

  it('a question sent while the lesson is being saved stays last, so an empty reply is asked again', async () => {
    await show();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    next = async () => {
      await gate;
      return advance();
    };
    await fireEvent.click(nextButton()!);
    await ask('what is a sheet?');
    await waitFor(() => expect(calls('ai_chat_stream').length).toBe(1));
    release();
    await waitFor(() => expect(count('Lesson 4 words')).toBe(1));
    const text = panel().textContent!;
    expect(text.indexOf('Lesson 4 words')).toBeLessThan(text.indexOf('what is a sheet?'));
    h.stream.forEach((cb) => cb({ payload: { id: be.streamIds.at(-1), done: true, fullText: '' } }));
    await waitFor(() => expect(calls('ai_chat_stream').length).toBe(2));
    expect(calls('ai_chat_stream')[1].args.messages.at(-1).content).toBe('what is a sheet?');
  });
});

describe('#1330 the Desk follows the lesson', () => {
  const view = () => get(canvasState).view;

  it("Next opens the new lesson's screen, with no reload and no AI call", async () => {
    await show();
    const loads = calls('load_chat_messages').length;
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(view()).toBe('jobs'));
    await settle();
    expect(get(activeChatThreadId)).toBe(HELP.id);
    expect(calls('load_chat_messages').length).toBe(loads);
    expect(calls('ai_chat_stream')).toEqual([]);
    expect(count('Lesson 4 words')).toBe(1);
  });

  it('a lesson that names nothing leaves the Desk', async () => {
    tour!.number = 4;
    await show();
    canvasState.set({ view: 'trash', data: {}, context: {} } as any);
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 5 of 6'));
    await settle();
    expect(view()).toBe('trash');
  });

  it('Finish shows the lesson list', async () => {
    tour!.number = 6;
    await show();
    await fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(view()).toBe('getting_started'));
  });

  it('Skip leaves the Desk', async () => {
    await show();
    await fireEvent.click(skipButton()!);
    await waitFor(() => expect(bar()).toBeNull());
    await settle();
    expect(view()).toBe('home');
  });

  it('a Next that moved nothing leaves the Desk', async () => {
    await show();
    next = async () => null;
    await fireEvent.click(nextButton()!);
    await settle();
    expect(view()).toBe('home');
  });

  it('shows a screen that could not be opened in the bar, and clears it with All lessons', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show();
    h.navError = 'no page';
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toBe('no page'));
    h.navError = null;
    await fireEvent.click(allLessons()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')).toBeNull());
  });

  it('says so too when Finish cannot open the list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    tour!.number = 6;
    await show();
    h.navError = 'no page';
    await fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toBe('no page'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull());
    expect(bar()!.querySelector('[role="alert"]')!.textContent).toBe('no page');
    await open(OTHER);
    expect(bar()).toBeNull();
  });
});

describe('Skip and Finish', () => {
  it('Skip ends the tour and takes the bar away', async () => {
    await show();
    await fireEvent.click(skipButton()!);
    await waitFor(() => expect(bar()).toBeNull());
    expect(calls('help_tour_skip').length).toBe(1);
    expect(calls('help_tour_next')).toEqual([]);
  });

  it('shows a failed Skip in the bar', async () => {
    await show();
    skipError = 'database is locked';
    await fireEvent.click(skipButton()!);
    await waitFor(() => expect(bar()!.querySelector('[role="alert"]')!.textContent).toContain('database is locked'));
  });

  it('the last lesson has Finish and no Skip, and Finish takes the bar away', async () => {
    tour!.number = 6;
    await show();
    expect(nextButton()).toBeNull();
    expect(skipButton()).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(bar()).toBeNull());
    expect(calls('help_tour_next').map((c) => c.args)).toEqual([{ expectedLessonId: 'l6' }]);
  });

  it('the last lesson that applies is the last one', async () => {
    tour!.skipped = [6];
    tour!.number = 5;
    await show();
    expect(screen.queryByRole('button', { name: 'Finish' })).not.toBeNull();
    expect(bar()!.textContent).toContain('Lesson 5 of 6');
  });
});

describe('earlier lessons', () => {
  const line = (n: number) => screen.queryByRole('button', { name: `Lesson ${n}, ${TITLES[n - 1]}` });
  const row = (n: number) => ({ id: rowId(n), thread_id: HELP.id, role: 'assistant', content: `Lesson ${n} words`, created_at: '' });
  /** The lesson messages drawn, top to bottom. */
  const open_ = () => Array.from(panel().querySelectorAll('[data-message-id]')).map((e) => e.getAttribute('data-message-id')!);
  const rows = (...n: number[]) => n.map(rowId);

  const everyOpen = (...n: number[]) => {
    expect(open_()).toEqual(rows(...n));
    for (const i of n) {
      expect(count(`Lesson ${i} words`)).toBe(1);
      expect(line(i), `lesson ${i} has no title line`).toBeNull();
    }
  };

  it('every lesson stays open, in order', async () => {
    await show();
    await waitFor(() => expect(bar()).not.toBeNull());
    everyOpen(1, 2, 3);
  });

  it('every lesson stays open, in order, after Next', async () => {
    await show();
    await fireEvent.click(nextButton()!);
    await waitFor(() => expect(bar()!.textContent).toContain('Lesson 4 of 6'));
    everyOpen(1, 2, 3, 4);
  });

  it('every lesson stays open, in order, after Skip', async () => {
    await show();
    await fireEvent.click(skipButton()!);
    await waitFor(() => expect(bar()).toBeNull());
    everyOpen(1, 2, 3);
  });

  it('every lesson stays open, in order, after Finish', async () => {
    tour!.number = 6;
    be.messages[HELP.id] = [1, 2, 3, 4, 5, 6].map(row);
    await show();
    await fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(bar()).toBeNull());
    await settle();
    expect(get(helpTour).tour!.status).toBe('done');
    everyOpen(1, 2, 3, 4, 5, 6);
  });
});
