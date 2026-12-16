/**
 * ChatSidebar.deskNav.test.ts: #899 (part of #799), spec §42.2.
 *
 * 1. PIN (passes on main by design): while the open thread is streaming, a
 *    navigation to another project does not wipe the streaming placeholder
 *    and does not duplicate messages. The same-thread branch of the
 *    navigation-complete handler (#2051) already does this. After #899 every
 *    navigation without a `sessionId` is a same-thread navigation, so this
 *    pins that the new path still lands in that branch.
 * 2. The remember calls in `handleSessionSwitch` and `loadOrCreateThread`:
 *    a non-job session is written, a job session is not (paired, so the
 *    second is not vacuous).
 */

import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import * as apiMod from '$lib/api';
import { streamManager } from '$lib/services/streamManager';
import { navigateTo } from '$lib/services/navigation';

const { invokeMock, chatPanelProps } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  chatPanelProps: [] as any[],
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

// Records the props ChatSidebar hands ChatPanel, then renders the real panel.
vi.mock('./ChatPanel.svelte', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  const wrapped = (anchor: any, props: any) => {
    chatPanelProps.push(props);
    return original.default(anchor, props);
  };
  return { ...original, default: wrapped };
});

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
  // vitest-setup.ts stubs `window.dispatchEvent` as a no-op. `navigateTo`
  // hands its result to ChatSidebar through `window.dispatchEvent`
  // ('pane-navigation-complete'), so forward it to the real target the
  // listeners above are on. Without this the PIN below would never reach
  // the handler it pins.
  originalDispatch = win.dispatchEvent;
  win.dispatchEvent = (event: Event) => globalThis.dispatchEvent(event);
});

let originalDispatch: ((event: Event) => boolean) | undefined;
afterAll(() => {
  (globalThis.window as any).dispatchEvent = originalDispatch;
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock('$lib/utils/markdown', () => ({
  renderMarkdown: (html: string) => html,
}));

const PROJ_A = { id: 'proj-a', name: 'Alpha', parent_id: null, created_at: '', updated_at: '' } as any;
const PROJ_B = { id: 'proj-b', name: 'Beta', parent_id: null, created_at: '', updated_at: '' } as any;
const THREAD = 'sess-dn-1';

function activeAgent() {
  return {
    id: 'agent-dn-1', name: 'Nova', slug: 'nova', role: 'main', description: null,
    model: 'claude-sonnet-4-5', is_default: false, is_active: true,
    workspace_path: 'WPagent-dn-1', soul_hash: null, memory_hash: null,
    config_json: '{}', owner_id: null, runtime_ref: 'oc-main', runtime_type: 'openclaw',
    source: 'openclaw', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
}

function mkSession(overrides: Record<string, any> = {}) {
  return {
    id: THREAD, project_id: PROJ_A.id, title: 'S', origin: 'user',
    created_at: '2026-08-01T10:00:00Z', last_active_at: '2026-08-22T08:00:00Z', hidden_at: null,
    is_active: true, agent_id: 'agent-dn-1',
    ...overrides,
  } as any;
}

// Two stored rows for the open thread, in the DB's DESC order.
const STORED_DESC = [
  { id: 'msg-2', thread_id: THREAD, role: 'assistant', content: 'earlier reply', created_at: '2026-08-22T08:00:02Z' },
  { id: 'msg-1', thread_id: THREAD, role: 'user', content: 'earlier question', created_at: '2026-08-22T08:00:01Z' },
];

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([activeAgent()]),
    getChatMessages: vi.fn(),
    listRuntimeConnections: vi.fn().mockResolvedValue([
      { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    ]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openclaw' }),
    listProjects: vi.fn().mockResolvedValue([]),
    sendChatMessage: vi.fn().mockResolvedValue('saved-msg-id-1'),
    saveAssistantMessage: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('$lib/stores/sessionStore', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  const { writable } = await import('svelte/store');
  const store = writable({ sessions: [], activeSession: null, loading: false, error: null });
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
      getActiveSession: vi.fn().mockResolvedValue(null),
      reset: vi.fn(),
      __set: store.set,
    },
    sortSessions: original.sortSessions,
    shouldShowFilter: (count: number) => count >= 8,
    getSessionDisplayTitle: (s: any) => s.title || 'Session',
    EMPTY_STATE_SINGLE: { headline: 'Just this one so far', body: '' },
    filterSessions: (sessions: any[]) => ({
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

// The real `navigateTo` reaches the backend through `invoke`. On main it asks
// `get_active_session` for the destination; answering with the open session
// keeps main on the same thread, so the streaming test is a true PIN.
function defaultInvoke(cmd: string): any {
  if (cmd === 'ai_chat_stream') return 'stream-1';
  if (cmd === 'get_active_session') return mkSession();
  if (cmd === 'list_sessions') return [];
  return null;
}

function resetInvoke() {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => defaultInvoke(cmd));
}
resetInvoke();

afterEach(() => {
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.activeSessionOrigin.set(null);
  appStoreMod.activeSessionProjectId.set(null);
  appStoreMod.projects.set([]);
  canvasState.update((s) => ({ ...s, view: 'home', context: {} as any }));
  chatPanelProps.length = 0;
  localStorage.clear();
  resetInvoke();
  (apiMod.sendChatMessage as any).mockClear();
  (streamManager.startStream as any).mockClear();
});

async function mountWithOpenSession() {
  (apiMod.getChatMessages as any).mockImplementation(async () => STORED_DESC.map((m) => ({ ...m })));
  appStoreMod.projects.set([PROJ_A, PROJ_B]);
  appStoreMod.activeProject.set(PROJ_A);
  canvasState.update((s) => ({
    ...s,
    view: 'kanban',
    context: { ...s.context, projectId: PROJ_A.id, projectName: PROJ_A.name },
  }));
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  await (component as any).handleSessionSwitch(mkSession());
  return component;
}

function threadMessages() {
  return (chatPanelProps.at(-1).messages as any[]).filter((m) => m.thread_id === THREAD);
}

describe('#899 PIN: a Desk navigation during a stream keeps the chat intact', () => {
  it('PIN: navigating to another project while streaming keeps the placeholder and does not duplicate', async () => {
    await mountWithOpenSession();
    await waitFor(() => expect(threadMessages().map((m) => m.id)).toEqual(['msg-1', 'msg-2']));

    const textarea = (await screen.findByPlaceholderText(/./)) as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: 'hello' } });
    await fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBeGreaterThan(0));
    const placeholderId = chatPanelProps.at(-1).streamingMessageId as string;
    expect(placeholderId).toBeTruthy();
    expect(chatPanelProps.at(-1).isStreaming).toBe(true);

    // The DB now also has the saved user row.
    (apiMod.getChatMessages as any).mockImplementation(async () => [
      { id: 'saved-msg-id-1', thread_id: THREAD, role: 'user', content: 'hello', created_at: '2026-08-22T08:00:03Z' },
      ...STORED_DESC.map((m) => ({ ...m })),
    ]);

    const navComplete = vi.fn();
    globalThis.addEventListener('pane-navigation-complete', navComplete);
    await navigateTo({ view: 'kanban', projectId: PROJ_B.id });
    globalThis.removeEventListener('pane-navigation-complete', navComplete);
    // The navigation-complete handler really ran for the open thread.
    expect(navComplete).toHaveBeenCalledTimes(1);
    expect(navComplete.mock.calls[0][0].detail.threadId).toBe(THREAD);

    await waitFor(() => {
      const ids = threadMessages().map((m) => m.id);
      expect(ids).toContain(placeholderId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.filter((id) => id === 'msg-1')).toHaveLength(1);
      expect(ids.filter((id) => id === 'saved-msg-id-1')).toHaveLength(1);
    });
    expect(chatPanelProps.at(-1).activeThreadId).toBe(THREAD);
    expect(chatPanelProps.at(-1).isStreaming).toBe(true);
  });
});

describe('#899 remembering the open session from ChatSidebar (T7 pair)', () => {
  it('handleSessionSwitch to a non-job session writes the remembered session', async () => {
    await mountWithOpenSession();
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: THREAD, projectId: PROJ_A.id });
  });

  it.each(['spawn', 'schedule'])('handleSessionSwitch to a job session (origin %s) does not overwrite it', async (origin) => {
    const component = await mountWithOpenSession();
    await (component as any).handleSessionSwitch(mkSession({ id: 'sess-job', origin, project_id: PROJ_B.id }));
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: THREAD, projectId: PROJ_A.id });
  });

  it('loadOrCreateThread (onboarding complete, nothing open) writes the session it opens', async () => {
    (apiMod.getChatMessages as any).mockResolvedValue([]);
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'get_active_session' ? mkSession({ id: 'sess-home', project_id: 'workspace' }) : defaultInvoke(cmd),
    );
    const addSpy = vi.spyOn(window, 'addEventListener');
    render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    // Three listeners: ChatPanel's own, ChatSidebar's Home agent re-resolve
    // ($effect), and, last, after streamManager.init, ChatSidebar's
    // onboarding greeting, the one that calls loadOrCreateThread.
    await waitFor(() =>
      expect(addSpy.mock.calls.filter((c) => c[0] === 'pane-onboarding-complete')).toHaveLength(3),
    );
    addSpy.mockRestore();

    globalThis.dispatchEvent(new CustomEvent('pane-onboarding-complete'));

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('pane-open-session') ?? 'null')).toEqual({ id: 'sess-home', projectId: 'workspace' }),
    );
  });
});
