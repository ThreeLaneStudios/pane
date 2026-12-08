/**
 * ChatSidebar.homeLockReconnect.test.ts (#740 PR 3b): Home re-checks its lock
 * when `pane-connections-changed` arrives for the bound agent's own provider.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { cleanup } from '@testing-library/svelte/svelte5';
import { render, screen, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as sessionStoreMod from '$lib/stores/sessionStore';
import * as appStoreMod from '$lib/stores/app';
import * as apiMod from '$lib/api';
import { get } from 'svelte/store';

// ─── Global polyfills (mirrors ChatPanel.test.ts / SessionDropdownHeader.test.ts) ──

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
});

vi.mock('@tauri-apps/plugin-shell', () => ({
  open: vi.fn(),
}));

// ChatSidebar.svelte's onMount listens for 'memory-extracted' and
// 'pane-navigate' via @tauri-apps/api/event, then unlistens them on
// teardown. Without this mock, the real listen() import reaches into
// window.__TAURI_EVENT_PLUGIN_INTERNALS__ (unset in jsdom) during unmount,
// throwing an unhandled rejection from _unlisten. Same pattern as
// Onboarding.test.ts / WorkshopReview.test.ts / AgentCreateOverlay.workshopSession.test.ts.
// #740 PR 3b: capture handlers by event name and count unlisten calls.
const evt = vi.hoisted(() => ({
  handlers: {} as Record<string, (e: { payload: any }) => void>,
  unlisten: vi.fn(),
  gate: null as null | { promise: Promise<void> },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: any }) => void) => {
    evt.handlers[name] = cb;
    if (name === 'pane-connections-changed' && evt.gate) await evt.gate.promise;
    return name === 'pane-connections-changed' ? evt.unlisten : () => {};
  }),
}));

vi.mock('$lib/utils/markdown', () => ({
  renderMarkdown: (html: string) => html,
}));

// Deactivated agent bound to the active Home session.
function deactivatedAgent(overrides: Partial<any> = {}) {
  return {
    id: 'agent-deactivated',
    name: 'Deactivated Agent',
    slug: 'deactivated-agent',
    role: 'main',
    description: null,
    model: 'claude-sonnet-4-5',
    is_default: false,
    is_active: false,
    workspace_path: 'WPagent-deactivated',
    soul_hash: null,
    memory_hash: null,
    config_json: '{}',
    owner_id: null,
    runtime_ref: 'oc-main',
    runtime_type: 'openclaw',
    source: 'openclaw',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function mkHomeSession(overrides: Partial<any> = {}) {
  return {
    id: 'sess-home-1',
    project_id: 'workspace',
    title: 'Home session',
    origin: 'user',
    created_at: '2026-08-01T10:00:00Z',
    last_active_at: '2026-08-22T08:00:00Z',
    hidden_at: null,
    is_active: true,
    agent_id: 'agent-deactivated',
    ...overrides,
  };
}

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([deactivatedAgent()]),
    listRuntimeConnections: vi.fn().mockResolvedValue([
      { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
      { runtime_type: 'openrouter', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
      { runtime_type: 'anthropic', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
      { runtime_type: 'ollama', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    ]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openclaw' }),
    listProjects: vi.fn().mockResolvedValue([]),
  };
});

// Real Home config: the session store starts EMPTY (no activeSession) —
// nothing on Home populates it before NAV resolves. getActiveSession is the
// resolution path the fixed Home effect calls, keyed off $activeChatThreadId.
vi.mock('$lib/stores/sessionStore', async (importOriginal) => {
  const original = await importOriginal() as any;
  const { writable } = await import('svelte/store');

  const store = writable({
    sessions: [],
    activeSession: null,
    loading: false,
    error: null,
  });

  return {
    ...original,
    sessionStore: {
      subscribe: store.subscribe,
      loadSessions: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({ id: 'new', title: '' }),
      switchSession: vi.fn().mockResolvedValue(undefined),
      hideSession: vi.fn().mockResolvedValue(undefined),
      unhideSession: vi.fn().mockResolvedValue(undefined),
      renameSession: vi.fn().mockResolvedValue(undefined),
      getActiveSession: vi.fn().mockResolvedValue(mkHomeSession()),
      reset: vi.fn(),
      __set: store.set,
    },
    sortSessions: original.sortSessions,
    shouldShowFilter: (count: number) => count >= 8,
    getSessionDisplayTitle: (s: any) => s.title || 'Session',
    EMPTY_STATE_SINGLE: { headline: 'Just this one so far', body: '' },
    filterSessions: (sessions: any[], q: string) => ({
      visible: sessions.filter((s: any) => s.hidden_at === null),
      hidden: sessions.filter((s: any) => s.hidden_at !== null),
    }),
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

afterEach(() => {
  (sessionStoreMod.sessionStore as any).__set({
    sessions: [],
    activeSession: null,
    loading: false,
    error: null,
  });
  (sessionStoreMod.sessionStore.getActiveSession as any).mockResolvedValue(mkHomeSession());
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
});


const EVENT = 'pane-connections-changed';
const fire = (runtime_type: string) => evt.handlers[EVENT]({ payload: { runtime_type } });

const activeAgent = (over: Partial<any> = {}) =>
  deactivatedAgent({ id: 'agent-lumen', name: 'Lumen', is_active: true, runtime_ref: null, runtime_type: 'openrouter', ...over });
const conn = (over: Partial<any> = {}) => ({
  runtime_type: 'openrouter', connected: false, masked_credential: null, endpoint: null,
  error: 'No OpenRouter API key configured', configured_this_install: false, agents: [], ...over,
});
const down = () => [conn()];
const up = () => [conn({ connected: true, error: null })];
const unknown = () => [conn({ status_unknown: true })];

function setup(first: any[], agents: any[] = [activeAgent()]) {
  (apiMod.getAgents as any).mockReset();
  (apiMod.getAgents as any).mockResolvedValue(agents);
  (sessionStoreMod.sessionStore.getActiveSession as any).mockResolvedValue(mkHomeSession({ agent_id: agents[0].id }));
  const list = apiMod.listRuntimeConnections as any;
  list.mockReset();
  list.mockResolvedValue(first);
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set('sess-home-1');
  return list;
}
const mount = () => render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
const locked = () => !!screen.queryByText(/Composer disabled/);
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  evt.unlisten.mockClear();
  evt.gate = null;
  delete evt.handlers[EVENT];
  (apiMod.getAgents as any).mockResolvedValue([deactivatedAgent()]);
  (sessionStoreMod.sessionStore.getActiveSession as any).mockResolvedValue(mkHomeSession());
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
});

describe('ChatSidebar: Home lock re-checks on a connection change (#740 PR 3b)', () => {
  it('a real lock clears when its provider reconnects, without switching session', async () => {
    const list = setup(down());
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    list.mockResolvedValue(up());
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter');
    await waitFor(() => expect(locked()).toBe(false));
    expect(document.querySelector('textarea.message-input')).toBeTruthy();
    expect(screen.queryByText('This session is read-only')).toBeNull();
  });

  it('an unrelated provider event does nothing and reads nothing', async () => {
    const list = setup(down());
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    list.mockResolvedValue(up());
    const calls = list.mock.calls.length;
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('ollama');
    await flush();
    expect(list.mock.calls.length).toBe(calls);
    expect(locked()).toBe(true);
  });

  it('a matching event whose check still says disconnected keeps the lock', async () => {
    const list = setup(down());
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    const calls = list.mock.calls.length;
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter');
    await waitFor(() => expect(list.mock.calls.length).toBe(calls + 1));
    await flush();
    expect(locked()).toBe(true);
  });

  it('a session that was fine becomes locked when its provider is disconnected', async () => {
    const list = setup(up());
    mount();
    await waitFor(() => expect(list).toHaveBeenCalled());
    await flush();
    expect(locked()).toBe(false);
    list.mockResolvedValue(down());
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter');
    await waitFor(() => expect(locked()).toBe(true));
  });

  it('the event path does not re-resolve the bound agent (no speaker label reset)', async () => {
    const list = setup(down());
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    const resolves = (sessionStoreMod.sessionStore.getActiveSession as any).mock.calls.length;
    list.mockResolvedValue(up());
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter');
    await waitFor(() => expect(locked()).toBe(false));
    expect((sessionStoreMod.sessionStore.getActiveSession as any).mock.calls.length).toBe(resolves);
  });

  it('a slower earlier check on the same thread cannot overwrite a newer event check', async () => {
    const list = setup(down());
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    let resolveSlow!: (v: any) => void;
    list.mockImplementationOnce(() => new Promise(r => (resolveSlow = r)));
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter'); // check 1: slow
    await waitFor(() => expect(resolveSlow).toBeTruthy());
    list.mockResolvedValue(up());
    fire('openrouter'); // check 2: fast, connected
    await waitFor(() => expect(locked()).toBe(false));
    resolveSlow(down()); // check 1 lands late, says locked
    await flush();
    expect(locked()).toBe(false);
  });

  it('an event result for session A landing after a switch to B is ignored', async () => {
    const list = setup(down(), [activeAgent(), activeAgent({ id: 'agent-b', name: 'Bee' })]);
    (sessionStoreMod.sessionStore.getActiveSession as any).mockImplementation(async () => {
      const id = get(appStoreMod.activeChatThreadId);
      return mkHomeSession({ id, agent_id: id === 'sess-home-1' ? 'agent-lumen' : 'agent-b' });
    });
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    let resolveA!: (v: any) => void;
    list.mockImplementationOnce(() => new Promise(r => (resolveA = r)));
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openrouter');
    await waitFor(() => expect(resolveA).toBeTruthy());
    list.mockResolvedValue(up());
    appStoreMod.activeChatThreadId.set('sess-b');
    await waitFor(() => expect(locked()).toBe(false));
    resolveA(down());
    await flush();
    expect(locked()).toBe(false);
  });

  it('a retry pending from an unknown answer and an event never leave two timers, and the chain stops at three', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const list = setup(unknown());
    mount();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    const base = vi.getTimerCount();
    expect(base).toBeGreaterThan(0); // the retry
    fire('openrouter'); // a new chain starts, the old retry is cleared
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(base);
    const calls = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list.mock.calls.length).toBe(calls + 2); // 3 checks per chain: 1 already made, 2 retries
    expect(vi.getTimerCount()).toBeLessThan(base);
  });

  it('OpenClaw re-pair: the first event leaves the agent lock, the second clears it', async () => {
    const oc = (is_active: boolean) => deactivatedAgent({ is_active });
    const ocConn = (connected: boolean) => [{ ...conn({ runtime_type: 'openclaw', connected }), runtime_type: 'openclaw' }];
    const list = setup(ocConn(false), [oc(false)]);
    mount();
    await waitFor(() => expect(locked()).toBe(true));
    list.mockResolvedValue(ocConn(true)); // connection back, agent still inactive
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    fire('openclaw');
    await flush();
    expect(locked()).toBe(true);
    (apiMod.getAgents as any).mockResolvedValue([oc(true)]); // reimport_oc_agents reactivated it
    fire('openclaw');
    await waitFor(() => expect(locked()).toBe(false));
  });

  it('unmount after listen resolved unlistens exactly once and leaves no timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    setup(unknown());
    const { unmount } = mount();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(evt.unlisten).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unmount before listen resolves unlistens as soon as it does', async () => {
    let release!: () => void;
    evt.gate = { promise: new Promise<void>(r => (release = r)) };
    setup(down());
    const { unmount } = mount();
    await waitFor(() => expect(evt.handlers[EVENT]).toBeTruthy());
    unmount();
    expect(evt.unlisten).not.toHaveBeenCalled();
    release();
    await flush();
    expect(evt.unlisten).toHaveBeenCalledTimes(1);
  });
});
