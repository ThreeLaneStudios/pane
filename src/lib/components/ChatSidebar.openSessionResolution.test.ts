/**
 * ChatSidebar.openSessionResolution.test.ts: #905 piece 905a (part of #799),
 * spec `docs/spec/home-views.md` §42.8.
 *
 * The chat resolves the lock banner and the bound agent's name for the OPEN
 * session on every page, not only on the Home layout. The open session's
 * record comes from `openSessionRecord` (kept when `sessionStore` holds the
 * open thread), or, for a non-job session with no record, from
 * `sessionStore.getActiveSession(<the session's project>)` with an id check.
 * A job session with no record fetches nothing.
 *
 * These mount the real `sessionStore` (only `$lib/api` is mocked), so a
 * `loadSessions` or `getActiveSession` write lands in the store the way it
 * does in the app.
 *
 * `vitest-setup.ts` stubs `window.dispatchEvent` as a no-op, so these tests
 * capture the listeners ChatSidebar registers through `window.addEventListener`
 * and deliver events to them directly.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import ChatSidebar from './ChatSidebar.svelte';
import * as apiMod from '$lib/api';
import { sessionStore } from '$lib/stores/sessionStore';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, activeProject } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { openSessionInChat } from '$lib/services/openInChat';

// ─── Event capture ────────────────────────────────────────────────────────────

const captured = vi.hoisted(() => ({
  window: {} as Record<string, Set<(e: Event) => void>>,
  tauri: {} as Record<string, (e: { payload: any }) => void>,
}));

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

function deliver(type: string, detail?: unknown) {
  const event = new CustomEvent(type, { detail });
  for (const fn of [...(captured.window[type] ?? [])]) fn(event);
}

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: any }) => void) => {
    captured.tauri[name] = cb;
    return () => {};
  }),
}));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function agent(over: Partial<any> = {}) {
  return {
    id: 'agent-ok',
    name: 'Okay Agent',
    slug: 'okay-agent',
    role: 'main',
    description: null,
    model: 'test-model',
    is_default: false,
    is_active: true,
    workspace_path: 'WPagent-ok',
    soul_hash: null,
    memory_hash: null,
    config_json: '{}',
    owner_id: null,
    runtime_ref: null,
    runtime_type: 'openrouter',
    source: 'pane',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}
const OK = agent();
const LOCKED = agent({ id: 'agent-locked', name: 'Locked Agent', slug: 'locked-agent', is_active: false });

function session(over: Partial<any> = {}) {
  return {
    id: 'sess-1',
    project_id: 'workspace',
    title: 'A session',
    origin: 'user',
    created_at: '2026-12-01T10:00:00Z',
    last_active_at: '2026-12-16T08:00:00Z',
    hidden_at: null,
    is_active: true,
    agent_id: 'agent-ok',
    ...over,
  } as any;
}

function message(threadId: string, id = `msg-${threadId}`) {
  return {
    id,
    thread_id: threadId,
    role: 'assistant' as const,
    content: 'Here is my answer.',
    created_at: '2026-12-16T08:00:00Z',
    tool_calls: null,
    tool_results: null,
  };
}

const connected = (runtime_type: string) => ({
  runtime_type, connected: true, masked_credential: null, endpoint: null, error: null, agents: [],
});
const disconnected = (runtime_type: string) => ({
  runtime_type, connected: false, masked_credential: null, endpoint: null, error: 'No key', agents: [],
});
const allConnected = () => ['openclaw', 'openrouter', 'anthropic', 'ollama'].map(connected);

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn(),
    listRuntimeConnections: vi.fn(),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openrouter' }),
    listProjects: vi.fn().mockResolvedValue([]),
    getChatMessages: vi.fn().mockResolvedValue([]),
    getActiveSession: vi.fn(),
    listSessions: vi.fn().mockResolvedValue([]),
    setViewingSession: vi.fn().mockResolvedValue(undefined),
    switchSession: vi.fn(),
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
const locked = () => !!screen.queryByText(/Composer disabled/);
const banner = () => !!screen.queryByText('This session is read-only');
const sender = (c: HTMLElement) => c.querySelector('.chat-sender')?.textContent ?? null;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

/** Mount on a page with no header and no Home layout (All Tasks, Trash, All Projects). */
const mountOffHome = () => render(ChatSidebar, { layoutMode: 'sidebar', alwaysOpen: true });
/** Mount on the Home layout. */
const mountHome = () => render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });

/** The writes `navigateTo`'s launch branch and `openSessionInChat` make, in one run. */
function openWithRecord(s: any) {
  activeChatThreadId.set(s.id);
  activeSessionOrigin.set(s.origin ?? null);
  activeSessionProjectId.set(s.project_id ?? null);
  sessionStore.setActiveSessionFromSwitch(s);
}

/** The writes a path that does not touch `sessionStore` makes (`openSessionLikeSwitcher`, `loadOrCreateThread`). */
function openWithoutRecord(s: any) {
  activeChatThreadId.set(s.id);
  activeSessionOrigin.set(s.origin ?? null);
  activeSessionProjectId.set(s.project_id ?? null);
}

function showMessage(threadId: string) {
  deliver('pane-navigation-complete', {
    threadId,
    messages: [message(threadId)],
    shouldClearMessages: true,
    shouldLoadMessages: true,
  });
}

beforeEach(() => {
  api.getAgents.mockReset().mockResolvedValue([OK, LOCKED]);
  api.listRuntimeConnections.mockReset().mockResolvedValue(allConnected());
  api.getActiveSession.mockReset().mockImplementation(async () => {
    throw new Error('getActiveSession not expected in this test');
  });
  api.getChatMessages.mockReset().mockResolvedValue([]);
  api.listSessions.mockReset().mockResolvedValue([]);
  api.setViewingSession.mockReset().mockResolvedValue(undefined);
  sessionStore.reset();
  activeChatThreadId.set(null);
  activeSessionOrigin.set(null);
  activeSessionProjectId.set(null);
  activeProject.set(null);
  canvasState.set({ view: 'all_tasks', data: {}, context: {} } as any);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete captured.tauri['pane-connections-changed'];
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('ChatSidebar: the open session resolves on every page (#905a)', () => {
  it('1: a locked project session on a page with no header and no Home layout shows the banner and the read-only composer', async () => {
    mountOffHome();
    openWithRecord(session({ id: 'sess-proj-locked', project_id: 'proj-1', agent_id: 'agent-locked' }));

    await waitFor(() => expect(banner()).toBe(true));
    expect(locked()).toBe(true);
    expect(document.querySelector('textarea.message-input')).toBeNull();
  });

  it('2: on Home, opening unlocked B while its fetch is pending clears locked A banner and name at once', async () => {
    const A = session({ id: 'sess-a', agent_id: 'agent-locked' });
    const B = session({ id: 'sess-b', agent_id: 'agent-ok' });
    let releaseB!: (s: any) => void;
    api.getActiveSession.mockImplementation(async () => {
      const thread = get(activeChatThreadId);
      if (thread === 'sess-a') return A;
      return new Promise(r => (releaseB = r));
    });
    const { container } = mountHome();
    openWithoutRecord(A);
    showMessage('sess-a');
    await waitFor(() => expect(banner()).toBe(true));
    await waitFor(() => expect(sender(container)).toBe('Locked Agent'));

    openWithoutRecord(B);
    showMessage('sess-b');
    await waitFor(() => expect(releaseB).toBeTruthy());

    // B's fetch has not answered: A's lock and A's name must already be gone.
    expect(banner()).toBe(false);
    expect(locked()).toBe(false);
    expect(sender(container)).not.toBe('Locked Agent');

    releaseB(B);
    await waitFor(() => expect(sender(container)).toBe('Okay Agent'));
    expect(banner()).toBe(false);
  });

  it('3: the speaker label gets the bound agent name on a page with no header', async () => {
    const { container } = mountOffHome();
    openWithRecord(session({ id: 'sess-p', project_id: 'proj-1', agent_id: 'agent-ok' }));
    showMessage('sess-p');

    await waitFor(() => expect(sender(container)).toBe('Okay Agent'));
  });

  it('3: agents count as loaded on a page with no header, so an unbound session falls back to the app name', async () => {
    const { container } = mountOffHome();
    openWithRecord(session({ id: 'sess-unbound', project_id: 'proj-1', agent_id: null }));
    showMessage('sess-unbound');

    // `null` (no label) means "still loading"; the fallback shows only once loaded.
    await waitFor(() => expect(sender(container)).toBe('Pane'));
  });

  it('4: a job session opened through openSessionInChat on Home resolves from the record and never calls getActiveSession', async () => {
    const homeActive = session({ id: 'sess-home-active', agent_id: 'agent-ok' });
    api.getActiveSession.mockResolvedValue(homeActive);
    const job = session({ id: 'sess-job', origin: 'schedule', is_active: false, agent_id: 'agent-locked' });
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    const { container } = mountHome();

    await openSessionInChat(job);
    showMessage('sess-job');

    await waitFor(() => expect(banner()).toBe(true));
    await waitFor(() => expect(sender(container)).toBe('Locked Agent'));
    await flush();
    expect(api.getActiveSession).not.toHaveBeenCalled();
  });

  it('5: after a job session opens, a loadSessions write for another session leaves its banner and name in place', async () => {
    const job = session({ id: 'sess-job', origin: 'schedule', is_active: false, agent_id: 'agent-locked' });
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    const { container } = mountHome();
    await openSessionInChat(job);
    showMessage('sess-job');
    await waitFor(() => expect(banner()).toBe(true));
    await waitFor(() => expect(sender(container)).toBe('Locked Agent'));

    // The header's list reload: the project's active session lands in `activeSession`.
    api.listSessions.mockResolvedValue([session({ id: 'sess-other', agent_id: 'agent-ok' })]);
    await sessionStore.loadSessions('workspace', true);
    expect(get(sessionStore).activeSession?.id).toBe('sess-other');
    await flush();

    expect(banner()).toBe(true);
    expect(sender(container)).toBe('Locked Agent');
    expect(api.getActiveSession).not.toHaveBeenCalled();
  });

  it('6: a non-job thread with no record asks getActiveSession for its own project; an id mismatch leaves the state empty', async () => {
    // B is in proj-2 and has no record. Its project's active session is another, locked one.
    api.getActiveSession.mockResolvedValue(session({ id: 'sess-not-b', project_id: 'proj-2', agent_id: 'agent-locked' }));
    const { container } = mountOffHome();
    openWithoutRecord(session({ id: 'sess-b', project_id: 'proj-2', agent_id: 'agent-ok' }));
    showMessage('sess-b');

    await waitFor(() => expect(api.getActiveSession).toHaveBeenCalledWith('proj-2'));
    expect(api.getActiveSession).not.toHaveBeenCalledWith('workspace');
    await flush();
    // The other session's lock and name are not applied to B.
    expect(banner()).toBe(false);
    expect(locked()).toBe(false);
    expect(sender(container)).not.toBe('Locked Agent');
  });

  it('7: a slow fetch for A that resolves after B opened leaves B in sessionStore.activeSession', async () => {
    const A = session({ id: 'sess-a', agent_id: 'agent-ok' });
    const B = session({ id: 'sess-b', agent_id: 'agent-ok' });
    let releaseA!: (s: any) => void;
    api.getActiveSession.mockImplementation(() => new Promise(r => (releaseA = r)));
    canvasState.set({ view: 'home', data: {}, context: {} } as any);
    mountHome();
    openWithoutRecord(A);
    await waitFor(() => expect(releaseA).toBeTruthy());

    await openSessionInChat(B);
    expect(get(sessionStore).activeSession?.id).toBe('sess-b');

    releaseA(A);
    await flush();

    expect(get(activeChatThreadId)).toBe('sess-b');
    expect(get(sessionStore).activeSession?.id).toBe('sess-b');
  });

  it('8: pane-onboarding-complete re-fetches a project session on a page with no header, and the name appears', async () => {
    const before = session({ id: 'sess-p', project_id: 'proj-1', agent_id: null });
    const after = session({ id: 'sess-p', project_id: 'proj-1', agent_id: 'agent-fern' });
    const fern = agent({ id: 'agent-fern', name: 'Fern', slug: 'fern' });
    api.getAgents.mockResolvedValue([]);
    const { container } = mountOffHome();
    openWithRecord(before);
    showMessage('sess-p');
    await waitFor(() => expect(sender(container)).toBe('Pane'));

    api.getAgents.mockResolvedValue([fern]);
    api.getActiveSession.mockResolvedValue(after);
    deliver('pane-onboarding-complete');

    await waitFor(() => expect(sender(container)).toBe('Fern'));
    expect(api.getActiveSession).toHaveBeenCalledWith('proj-1');
  });

  it('9: a connection change for the bound agent runtime re-runs the lock check for a session off Home', async () => {
    api.listRuntimeConnections.mockResolvedValue([disconnected('openrouter')]);
    mountOffHome();
    openWithRecord(session({ id: 'sess-p', project_id: 'proj-1', agent_id: 'agent-ok' }));
    await waitFor(() => expect(locked()).toBe(true));

    api.listRuntimeConnections.mockResolvedValue([connected('openrouter')]);
    await waitFor(() => expect(captured.tauri['pane-connections-changed']).toBeTruthy());
    captured.tauri['pane-connections-changed']({ payload: { runtime_type: 'openrouter' } });

    await waitFor(() => expect(locked()).toBe(false));
    expect(banner()).toBe(false);
  });
});
