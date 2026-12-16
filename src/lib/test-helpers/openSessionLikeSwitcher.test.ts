/**
 * #905c: `openSessionLikeSwitcher` must do what `openSessionInChat` does, or
 * the Home tests that use it prove nothing about the real open path. Both run
 * against the same mocks here and their effects are compared.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  setViewingSession: vi.fn(async () => {}),
  getChatMessages: vi.fn(async (id: string) => [
    { id: `${id}-m2`, thread_id: id, role: 'assistant', content: 'two', created_at: '2026-12-01T00:00:02Z' },
    { id: `${id}-m1`, thread_id: id, role: 'user', content: 'one', created_at: '2026-12-01T00:00:01Z' },
  ]),
}));

import * as api from '$lib/api';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, chatSidebarOpen } from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';
import { OPEN_SESSION_STORAGE_KEY } from '$lib/services/openSession';
import { openSessionInChat } from '$lib/services/openInChat';
import { openSessionLikeSwitcher } from './openSessionLikeSwitcher';

const session = (o: Record<string, unknown> = {}) => ({
  id: 's1', project_id: 'p1', title: 'T', origin: 'user', created_at: '2026-12-01T00:00:00Z',
  last_active_at: '2026-12-01T00:00:00Z', hidden_at: null, is_active: true, agent_id: null, ...o,
}) as any;

let events: CustomEvent[] = [];
const onNav = (e: Event) => events.push(e as CustomEvent);

/** What an open leaves behind, read from the stores, storage, the api mock, and the event. */
function snapshot() {
  return {
    thread: get(activeChatThreadId),
    origin: get(activeSessionOrigin),
    project: get(activeSessionProjectId),
    unfolded: get(chatSidebarOpen),
    remembered: localStorage.getItem(OPEN_SESSION_STORAGE_KEY),
    viewing: vi.mocked(api.setViewingSession).mock.calls.map((c) => c[0]),
    loaded: vi.mocked(api.getChatMessages).mock.calls.map((c) => [c[0], c[1]]),
    events: events.map((e) => e.detail),
  };
}
function reset() {
  vi.clearAllMocks();
  events = [];
  activeChatThreadId.set(null);
  activeSessionOrigin.set(null);
  activeSessionProjectId.set(null);
  chatSidebarOpen.set(false);
  localStorage.removeItem(OPEN_SESSION_STORAGE_KEY);
  sessionStore.reset();
}

beforeEach(() => {
  reset();
  globalThis.addEventListener('pane-navigation-complete', onNav);
  // vitest-setup stubs window.dispatchEvent as a no-op; the real function's event goes through it.
  vi.spyOn(globalThis.window, 'dispatchEvent').mockImplementation((e: Event) => globalThis.dispatchEvent(e));
});
afterEach(() => {
  globalThis.removeEventListener('pane-navigation-complete', onNav);
  vi.restoreAllMocks();
});

describe('openSessionLikeSwitcher mirrors openSessionInChat', () => {
  it.each([
    ['a Home session', session({ id: 'h1', project_id: 'workspace' })],
    ['a project session', session({ id: 'p-1', project_id: 'proj-7' })],
    ['a job session', session({ id: 'j1', origin: 'schedule', project_id: 'proj-7' })],
  ])('%s: same stores, remembered session, viewing call, load, and event', async (_n, s) => {
    await openSessionInChat(s);
    const real = snapshot();
    reset();
    await openSessionLikeSwitcher(s);
    expect(snapshot()).toEqual(real);
    expect(real.events).toHaveLength(1);
  });

  it('delivers the navigation-complete event to a listener registered on window', async () => {
    const seen = vi.fn();
    (globalThis.window as any).addEventListener = globalThis.addEventListener.bind(globalThis);
    (globalThis.window as any).addEventListener('pane-navigation-complete', seen);
    await openSessionLikeSwitcher(session());
    expect(seen).toHaveBeenCalledTimes(1);
    expect((seen.mock.calls[0][0] as CustomEvent).detail.threadId).toBe('s1');
    globalThis.removeEventListener('pane-navigation-complete', seen);
  });

  it('does not clear the job-session back target (the switcher does)', async () => {
    const { jobSessionBackTarget } = await import('$lib/stores/app');
    jobSessionBackTarget.set({ kind: 'x' } as any);
    await openSessionLikeSwitcher(session());
    expect(get(jobSessionBackTarget)).not.toBeNull();
    jobSessionBackTarget.set(null);
  });

  it('a failed viewing call is not fatal: the messages still load', async () => {
    vi.mocked(api.setViewingSession).mockRejectedValueOnce(new Error('no'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await openSessionLikeSwitcher(session());
    expect(events).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
  });

  it('a newer open supersedes an older one still loading', async () => {
    let release: (v: any[]) => void = () => {};
    vi.mocked(api.getChatMessages).mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = openSessionLikeSwitcher(session({ id: 'old' }));
    await Promise.resolve();
    await openSessionLikeSwitcher(session({ id: 'new' }));
    release([]);
    await first;
    expect(events.map((e) => e.detail.threadId)).toEqual(['new']);
  });
});
