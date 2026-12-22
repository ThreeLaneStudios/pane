/**
 * ChatSidebar.navCompleteSessionState.test.ts: #905 piece 905a (part of #799).
 *
 * `pane-navigation-complete` is where `navigateTo` and `openSessionInChat`
 * both hand the chat its messages. When the thread changed, the handler must
 * do what `loadMessages` does on a switch: start "load older" from the top
 * again, and re-attach a reply that is still being written for the new
 * thread. A same-thread event (a Desk change) leaves paging alone.
 *
 * `vitest-setup.ts` stubs `window.dispatchEvent` as a no-op, so the listener
 * is captured from `window.addEventListener` and called directly.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { tick } from 'svelte';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as apiMod from '$lib/api';
import { streamManager } from '$lib/services/streamManager';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, activeProject } from '$lib/stores/app';

const captured = vi.hoisted(() => ({ window: {} as Record<string, Set<(e: Event) => void>> }));

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  win.document ??= globalThis.document;
  win.addEventListener = (type: string, fn: (e: Event) => void) => {
    (captured.window[type] ??= new Set()).add(fn);
  };
  win.removeEventListener = (type: string, fn: (e: Event) => void) => {
    captured.window[type]?.delete(fn);
  };
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
const heard = vi.hoisted(() => ({ tauri: {} as Record<string, (e: { payload: any }) => unknown> }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, fn: (e: { payload: any }) => unknown) => { heard.tauri[name] = fn; return () => {}; }),
}));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([]),
    listRuntimeConnections: vi.fn().mockResolvedValue([]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openrouter' }),
    listProjects: vi.fn().mockResolvedValue([]),
    getChatMessages: vi.fn().mockResolvedValue([]),
    getActiveSession: vi.fn().mockRejectedValue(new Error('not used here')),
    setViewingSession: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('$lib/services/streamManager', () => ({
  streamManager: {
    init: vi.fn().mockResolvedValue(undefined),
    consumePendingResult: vi.fn().mockReturnValue(false),
    getBuffer: vi.fn().mockReturnValue(''),
    isStreamingThread: vi.fn().mockReturnValue(false),
    reattachCallbacks: vi.fn(),
    getCapturedContext: vi.fn().mockReturnValue(null),
    setPendingResult: vi.fn(),
    startStream: vi.fn(),
  },
}));

const api = apiMod as any;
const sm = streamManager as any;

function page(threadId: string, prefix: string, n = 3) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${threadId}-${i}`,
    thread_id: threadId,
    role: 'assistant' as const,
    content: `${prefix} ${i}`,
    created_at: '2026-12-16T08:00:00Z',
    tool_calls: null,
    tool_results: null,
  }));
}

/** The writes `openSessionInChat` makes, then the event it sends. */
function open(threadId: string) {
  activeChatThreadId.set(threadId);
  activeSessionOrigin.set('schedule');
  activeSessionProjectId.set('workspace');
  navComplete(threadId);
}

function navComplete(threadId: string) {
  navCompleteWith(threadId, page(threadId, 'newest'));
}

function navCompleteWith(threadId: string, messages: unknown[]) {
  const event = new CustomEvent('pane-navigation-complete', {
    detail: { threadId, messages, shouldClearMessages: true, shouldLoadMessages: true },
  });
  for (const fn of [...(captured.window['pane-navigation-complete'] ?? [])]) fn(event);
}

const area = (c: HTMLElement) => c.querySelector('.messages-area') as HTMLElement;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

/** Scroll to the top of the list, which asks for older messages. */
async function loadOlder(c: HTMLElement) {
  const before = api.getChatMessages.mock.calls.length;
  await fireEvent.scroll(area(c));
  await flush();
  return api.getChatMessages.mock.calls.slice(before);
}

beforeEach(() => {
  api.getChatMessages.mockReset().mockImplementation(async (threadId: string, _limit: number, offset = 0) =>
    page(threadId, `older-${offset}`),
  );
  sm.isStreamingThread.mockReset().mockReturnValue(false);
  sm.reattachCallbacks.mockReset();
  for (const name of Object.keys(heard.tauri)) delete heard.tauri[name];
  sm.getBuffer.mockReset().mockReturnValue('');
  activeProject.set(null);
  activeChatThreadId.set(null);
});

afterEach(() => cleanup());

async function mount() {
  const r = render(ChatSidebar, { layoutMode: 'sidebar', alwaysOpen: true });
  await waitFor(() => expect(captured.window['pane-navigation-complete']?.size).toBeGreaterThan(0));
  return r;
}

describe('ChatSidebar: the nav-complete event resets session state on a thread change (#905a)', () => {
  it('11: after loading older twice on A, the first "load older" on B asks from offset 50', async () => {
    const { container } = await mount();
    open('sess-a');
    await flush();
    expect(await loadOlder(container)).toEqual([['sess-a', 50, 50]]);
    expect(await loadOlder(container)).toEqual([['sess-a', 50, 100]]);

    open('sess-b');
    await flush();

    expect(await loadOlder(container)).toEqual([['sess-b', 50, 50]]);
  });

  it('12: "load older" is available again on B after A ran out of older messages', async () => {
    const { container } = await mount();
    open('sess-a');
    await flush();
    api.getChatMessages.mockResolvedValueOnce([]); // A has nothing older
    expect(await loadOlder(container)).toEqual([['sess-a', 50, 50]]);
    expect(await loadOlder(container)).toEqual([]); // A: no more to ask for

    open('sess-b');
    await flush();

    expect(await loadOlder(container)).toEqual([['sess-b', 50, 50]]);
  });

  it('13: a reply still being written for B is re-attached and shown when B opens', async () => {
    const { container } = await mount();
    open('sess-a');
    await flush();

    sm.isStreamingThread.mockImplementation((id: string) => id === 'sess-b');
    sm.getBuffer.mockImplementation((id: string) => (id === 'sess-b' ? 'Half a reply' : ''));
    open('sess-b');
    await flush();

    expect(sm.reattachCallbacks).toHaveBeenCalledTimes(1);
    expect(sm.reattachCallbacks.mock.calls[0][0]).toBe('sess-b');
    expect(container.textContent).toContain('Half a reply');
  });

  it('PIN: a same-thread event (a Desk change) does not reset paging', async () => {
    const { container } = await mount();
    open('sess-a');
    await flush();
    expect(await loadOlder(container)).toEqual([['sess-a', 50, 50]]);

    navComplete('sess-a'); // the Desk moved, the session did not
    await flush();

    expect(await loadOlder(container)).toEqual([['sess-a', 50, 100]]);
  });
});

/**
 * #1187: a Desk change sends the chat the newest page of the session it already
 * shows. With no new row the list is left as it is, so the chat does not scroll.
 * jsdom has no layout: `scrollHeight` is a fixed number, and the end scroll
 * writes it to `scrollTop`, so a jump reads as END.
 */
describe('ChatSidebar: a Desk change with no new row leaves the chat where it is (#1187)', () => {
  const END = 4321;
  // The panel's end scroll is a 50ms timeout, so the timers are faked and run by hand: `tick` lets
  // the panel ask for its scroll, and advancing 50ms runs it. Nothing here waits on the clock.
  const settle = async () => { await tick(); await vi.advanceTimersByTimeAsync(50); };
  let real: PropertyDescriptor | undefined;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => END });
  });
  afterEach(() => {
    vi.useRealTimers();
    if (real) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', real);
    else delete (HTMLElement.prototype as any).scrollHeight;
  });

  it('a same-thread event with no new row does not scroll', async () => {
    const { container } = await mount();
    open('sess-a');
    await settle();
    expect(area(container).scrollTop, 'a session opens at the end').toBe(END);
    area(container).scrollTop = 200;

    navComplete('sess-a');
    await settle();

    expect(area(container).scrollTop, 'the chat stayed where the user left it').toBe(200);
  });

  it('a same-thread event with a new row adds it once and goes to the end', async () => {
    const { container } = await mount();
    open('sess-a');
    await settle();
    area(container).scrollTop = 200;

    const messages = [...page('sess-a', 'newest'), { ...page('sess-a', 'newest')[0], id: 'late-1', content: 'A late row' }];
    navCompleteWith('sess-a', messages);
    await settle();

    expect(container.textContent!.split('A late row').length - 1, 'the new row is on screen once').toBe(1);
    expect(area(container).scrollTop).toBe(END);
  });

  it('after the thread was loaded by a reload, the first Desk change does not scroll', async () => {
    const { container } = await mount();
    await waitFor(() => expect(heard.tauri['pane-oc-message-ingested']).toBeTruthy());
    api.getChatMessages.mockImplementation(async (threadId: string) => page(threadId, 'newest'));
    activeSessionOrigin.set('schedule');
    activeSessionProjectId.set('workspace');
    activeChatThreadId.set('sess-c');
    await heard.tauri['pane-oc-message-ingested']({ payload: { session_id: 'sess-c' } });
    await settle();
    area(container).scrollTop = 200;

    navComplete('sess-c');
    await settle();

    expect(area(container).scrollTop, 'the chat stayed where the user left it').toBe(200);
  });
});
