/**
 * ChatSidebar.sessionGroupsRefresh.test.ts — #903 (part of #799), spec §42.8.
 *
 * After the user's message is saved, ChatSidebar asks the grouped session
 * list store to re-fetch, because the has-messages flag just flipped. The
 * store is a no-op until a screen has subscribed. These cases use the real
 * `sendChatMessage` and count the `list_all_sessions` invoke calls.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import * as apiMod from '$lib/api';
import { streamManager } from '$lib/services/streamManager';
import { sessionGroups, resetSessionGroups } from '$lib/stores/sessionGroups';
import { openSessionLikeSwitcher } from '$lib/test-helpers/openSessionLikeSwitcher';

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
  const original = await importOriginal() as any;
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

function activeAgent() {
  return {
    id: 'agent-sp-1', name: 'Nova', slug: 'nova', role: 'main', description: null,
    model: 'claude-sonnet-4-5', is_default: false, is_active: true,
    workspace_path: 'WPagent-sp-1', soul_hash: null, memory_hash: null,
    config_json: '{}', owner_id: null, runtime_ref: 'oc-main', runtime_type: 'openclaw',
    source: 'openclaw', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
}

function mkSession(projectId: string) {
  return {
    id: 'sess-sg-1', project_id: projectId, title: 'S', origin: 'user',
    created_at: '2026-08-01T10:00:00Z', last_active_at: '2026-08-22T08:00:00Z', hidden_at: null,
    is_active: true, agent_id: 'agent-sp-1',
  } as any;
}

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([activeAgent()]),
    getChatMessages: vi.fn().mockResolvedValue([]),
    listRuntimeConnections: vi.fn().mockResolvedValue([
      { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    ]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openclaw' }),
    listProjects: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('$lib/stores/sessionStore', async (importOriginal) => {
  const original = await importOriginal() as any;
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

function callsTo(cmd: string) {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd);
}

async function openSession() {
  appStoreMod.projects.set([PROJ_A]);
  appStoreMod.activeProject.set(PROJ_A);
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  appStoreMod.activeChatThreadId.set('sess-sg-1');
  await openSessionLikeSwitcher(mkSession('workspace'));
  return component;
}

async function send(text: string) {
  const textarea = await screen.findByPlaceholderText(/./) as HTMLTextAreaElement;
  await fireEvent.input(textarea, { target: { value: text } });
  await fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBeGreaterThan(0));
}

const settle = () => new Promise((r) => setTimeout(r, 20));

function resetInvoke() {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'ai_chat_stream') return 'stream-1';
    if (cmd === 'list_all_sessions') return [];
    return null;
  });
}

afterEach(() => {
  resetSessionGroups();
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.projects.set([]);
  canvasState.update((s) => ({ ...s, view: 'home', context: {} as any }));
  chatPanelProps.length = 0;
  resetInvoke();
  (streamManager.startStream as any).mockClear();
  (apiMod.getChatMessages as any).mockResolvedValue([]);
});

resetInvoke();

describe('#903 the grouped session list refreshes after a message is sent', () => {
  it('re-fetches once the user message is saved, when the store is loaded', async () => {
    await openSession();
    const unsub = sessionGroups.subscribe(() => {});
    await settle();
    invokeMock.mockClear();
    await send('hello');
    await settle();
    expect(callsTo('save_chat_message').length).toBeGreaterThan(0);
    expect(callsTo('list_all_sessions').length).toBe(1);
    unsub();
  });

  it('makes no backend call when the store was never loaded', async () => {
    await openSession();
    invokeMock.mockClear();
    await send('hello');
    await settle();
    expect(callsTo('save_chat_message').length).toBeGreaterThan(0);
    expect(callsTo('list_all_sessions').length).toBe(0);
  });
});
