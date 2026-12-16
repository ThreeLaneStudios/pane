/**
 * ChatSidebar.deskStamp.test.ts — #901 (part of #799), spec §42.10.
 *
 * The Desk's project is stamped on each message at SEND time and rides into
 * the stream callbacks, so moving the Desk later does not change it. These
 * cases use the real `sendChatMessage` and `saveAssistantMessage`, and read
 * the `save_chat_message` invoke arguments.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import * as apiMod from '$lib/api';
import { streamManager } from '$lib/services/streamManager';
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
    id: 'sess-sp-1', project_id: projectId, title: 'S', origin: 'user',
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

const PROJ_S = { id: 'proj-s', name: 'Sigma', parent_id: null, created_at: '', updated_at: '' } as any;

function setDesk(view: string, projectId?: string) {
  canvasState.update((s) => ({ ...s, view: view as any, context: projectId ? { projectId, projectName: projectId } : {} as any }));
}

async function openSession(sessionProjectId: string) {
  appStoreMod.projects.set([PROJ_A, PROJ_B, PROJ_S]);
  appStoreMod.activeProject.set(PROJ_A);
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  appStoreMod.activeChatThreadId.set('sess-sp-1');
  await openSessionLikeSwitcher(mkSession(sessionProjectId));
  return component;
}

async function send(text: string) {
  const textarea = await screen.findByPlaceholderText(/./) as HTMLTextAreaElement;
  await fireEvent.input(textarea, { target: { value: text } });
  await fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBeGreaterThan(0));
  return (streamManager.startStream as any).mock.calls.at(-1)[3];
}

function saves(role: 'user' | 'assistant') {
  return callsTo('save_chat_message').map((c) => c[1]).filter((a) => a.role === role && !String(a.id).startsWith('greeting'));
}

afterEach(() => {
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.projects.set([]);
  canvasState.update((s) => ({ ...s, view: 'home', context: {} as any }));
  chatPanelProps.length = 0;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'ai_chat_stream' ? 'stream-1' : null));
  (streamManager.startStream as any).mockClear();
  (apiMod.getChatMessages as any).mockResolvedValue([]);
});

invokeMock.mockImplementation(async (cmd: string) => (cmd === 'ai_chat_stream' ? 'stream-1' : null));

const DONE = { fullText: 'Noted.', model: 'm', toolResults: [], navigate: null, toolCalls: [] };

describe('#901 the Desk project is stamped at send time', () => {
  it('(2) Home session, Desk on A: the user row carries deskProjectId A and projectId workspace', async () => {
    setDesk('kanban', PROJ_A.id);
    await openSession('workspace');
    await send('hello');
    const row = saves('user').at(-1)!;
    expect(row.deskProjectId).toBe(PROJ_A.id);
    expect(row.projectId).toBe('workspace');
  });

  it('(3) the assistant row keeps A after the Desk moves to B before onDone', async () => {
    setDesk('kanban', PROJ_A.id);
    await openSession('workspace');
    const callbacks = await send('hello');
    setDesk('kanban', PROJ_B.id);
    await callbacks.onDone(DONE);
    const row = saves('assistant').at(-1)!;
    expect(row.deskProjectId).toBe(PROJ_A.id);
    expect(row.projectId).toBe('workspace');
  });

  it('(4) the partial save on stream error also carries A after the Desk moves', async () => {
    setDesk('kanban', PROJ_A.id);
    await openSession('workspace');
    const callbacks = await send('hello');
    setDesk('kanban', PROJ_B.id);
    await callbacks.onError('boom', { fullText: 'partial words', toolCalls: [], toolResults: [] });
    const row = saves('assistant').at(-1)!;
    expect(row.deskProjectId).toBe(PROJ_A.id);
  });

  it('(5) Home session on All Tasks with a stale project in context: both rows carry null', async () => {
    setDesk('all_tasks', PROJ_A.id);
    await openSession('workspace');
    const callbacks = await send('hello');
    await callbacks.onDone(DONE);
    expect(saves('user').at(-1)!.deskProjectId).toBeNull();
    expect(saves('assistant').at(-1)!.deskProjectId).toBeNull();
    const ctx = callsTo('ai_chat_stream').at(-1)![1].context;
    expect(ctx.deskProjectId ?? null).toBeNull();
  });

  it('(6) project session S with the Desk on B: rows keep projectId S and carry deskProjectId B', async () => {
    setDesk('kanban', PROJ_B.id);
    await openSession(PROJ_S.id);
    const callbacks = await send('hello');
    await callbacks.onDone(DONE);
    for (const row of [saves('user').at(-1)!, saves('assistant').at(-1)!]) {
      expect(row.projectId).toBe(PROJ_S.id);
      expect(row.deskProjectId).toBe(PROJ_B.id);
    }
  });

  it('(7) the live user and assistant messages carry desk_project_id, and it survives the id swap and onDone', async () => {
    setDesk('kanban', PROJ_A.id);
    await openSession('workspace');
    const callbacks = await send('hello');
    await callbacks.onDone(DONE);
    const live = chatPanelProps.at(-1).messages as any[];
    const user = live.find((m) => m.role === 'user' && m.content === 'hello');
    const assistant = live.find((m) => m.role === 'assistant' && m.content === 'Noted.');
    expect(user?.desk_project_id).toBe(PROJ_A.id);
    expect(assistant?.desk_project_id).toBe(PROJ_A.id);
  });

  it('(13) retry: an empty first answer is never saved, so the retried row is the only one and has its own id and stamp', async () => {
    setDesk('kanban', PROJ_A.id);
    await openSession('workspace');
    const first = await send('hello');
    setDesk('kanban', PROJ_B.id);
    await first.onDone({ ...DONE, fullText: '' });
    await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBe(2));
    expect(saves('assistant')).toHaveLength(0);
    const retry = (streamManager.startStream as any).mock.calls.at(-1)[3];
    await retry.onDone(DONE);
    const rows = saves('assistant');
    expect(rows).toHaveLength(1);
    expect(rows[0].deskProjectId).toBe(PROJ_B.id);
  });
});
