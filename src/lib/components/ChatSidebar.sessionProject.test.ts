/**
 * ChatSidebar.sessionProject.test.ts — #897 (part of #799), spec §42.2 and §42.9.
 *
 * The chat keys off the OPEN SESSION's project, not the page's. Every case
 * here puts the page on project A (`activeProject` and the canvas context)
 * and opens a session that belongs to something else, so a chat that still
 * reads the page ($activeProject / canvas project) fails.
 *
 * Home is sent as an ABSENT `context.projectId`, never the string
 * 'workspace' (the backend reads `context.projectId` as a project). Saved
 * rows keep 'workspace'.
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
    sendChatMessage: vi.fn().mockResolvedValue('saved-msg-id-1'),
    saveAssistantMessage: vi.fn().mockResolvedValue(undefined),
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

/** Page on project A (store and canvas), session of another project open. */
async function openSessionWithPageOnA(sessionProjectId: string) {
  appStoreMod.projects.set([PROJ_A, PROJ_B]);
  appStoreMod.activeProject.set(PROJ_A);
  canvasState.update((s) => ({
    ...s,
    view: 'kanban',
    context: { ...s.context, projectId: PROJ_A.id, projectName: PROJ_A.name },
  }));
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  appStoreMod.activeChatThreadId.set('sess-sp-1');
  await openSessionLikeSwitcher(mkSession(sessionProjectId));
  return component;
}

async function send(text: string) {
  const textarea = await screen.findByPlaceholderText(/./) as HTMLTextAreaElement;
  await fireEvent.input(textarea, { target: { value: text } });
  await fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect(callsTo('ai_chat_stream').length).toBeGreaterThan(0));
  return callsTo('ai_chat_stream').at(-1)![1].context;
}

afterEach(() => {
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.projects.set([]);
  canvasState.update((s) => ({ ...s, view: 'home', context: {} as any }));
  chatPanelProps.length = 0;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'ai_chat_stream' ? 'stream-1' : null));
  (apiMod.sendChatMessage as any).mockClear();
  (apiMod.saveAssistantMessage as any).mockClear();
  (streamManager.startStream as any).mockClear();
  (apiMod.getChatMessages as any).mockResolvedValue([]);
});

invokeMock.mockImplementation(async (cmd: string) => (cmd === 'ai_chat_stream' ? 'stream-1' : null));

describe('#897 chat keys off its session project, not the page', () => {
  it('(a) project-B session on page A: context.projectId is B, deskProjectId is A, user row is B', async () => {
    await openSessionWithPageOnA(PROJ_B.id);
    const context = await send('hello');
    expect(context.projectId).toBe(PROJ_B.id);
    expect(context.projectName).toBe('Beta');
    expect(context.deskProjectId).toBe(PROJ_A.id);
    const call = (apiMod.sendChatMessage as any).mock.calls.at(-1);
    expect(call[1]).toBe(PROJ_B.id);
  });

  it('(b) Home session on page A: no context.projectId key, deskProjectId is A, rows say workspace', async () => {
    await openSessionWithPageOnA('workspace');
    const context = await send('hello');
    expect(Object.prototype.hasOwnProperty.call(context, 'projectId')).toBe(false);
    expect(context.deskProjectId).toBe(PROJ_A.id);
    const call = (apiMod.sendChatMessage as any).mock.calls.at(-1);
    expect(call[1]).toBe('workspace');
  });

  it('(c) a __recovered__ session acts as Home', async () => {
    await openSessionWithPageOnA('__recovered__');
    const context = await send('hello');
    expect(Object.prototype.hasOwnProperty.call(context, 'projectId')).toBe(false);
    expect(context.deskProjectId).toBe(PROJ_A.id);
    const call = (apiMod.sendChatMessage as any).mock.calls.at(-1);
    expect(call[1]).toBe('workspace');
  });

  it('(d) memory is read for the session project, not the page project', async () => {
    await openSessionWithPageOnA(PROJ_B.id);
    await send('hello');
    const mem = callsTo('get_chat_memory');
    expect(mem.length).toBeGreaterThan(0);
    expect(mem.at(-1)![1]).toEqual({ projectId: PROJ_B.id });
  });

  it('(e) empty thread: greeting names and saves under the session project; empty Home session seeds none', async () => {
    await openSessionWithPageOnA(PROJ_B.id);
    await waitFor(() => expect(callsTo('save_chat_message').length).toBeGreaterThan(0));
    const saved = callsTo('save_chat_message').at(-1)![1];
    expect(saved.projectId).toBe(PROJ_B.id);
    expect(saved.content).toContain('Beta');
    expect(saved.content).not.toContain('Alpha');
  });

  it('(e2) empty Home session on page A seeds no greeting', async () => {
    await openSessionWithPageOnA('workspace');
    // Let the nav/load effects settle before asserting an absence.
    await waitFor(() => expect(chatPanelProps.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(callsTo('save_chat_message')).toHaveLength(0);
  });

  it('(f) ChatPanel receives the session project as projectId', async () => {
    await openSessionWithPageOnA(PROJ_B.id);
    await waitFor(() => {
      expect(chatPanelProps.at(-1).projectId).toBe(PROJ_B.id);
    });
  });

  /** Drives the real stream onDone callback and returns the project the assistant row saved under. */
  async function finishStreamAndGetAssistantRowProject() {
    await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBeGreaterThan(0));
    const startCall = (streamManager.startStream as any).mock.calls.at(-1);
    const callbacks = startCall[3];
    await callbacks.onDone({ fullText: 'reply', toolResults: [], navigate: null, toolCalls: [] });
    await waitFor(() => expect((apiMod.saveAssistantMessage as any).mock.calls.length).toBeGreaterThan(0));
    return {
      streamProject: startCall[2],
      rowProject: (apiMod.saveAssistantMessage as any).mock.calls.at(-1)[1],
    };
  }

  it('(h) project-B session on page A: the assistant row is saved under B', async () => {
    await openSessionWithPageOnA(PROJ_B.id);
    await send('hello');
    const { streamProject, rowProject } = await finishStreamAndGetAssistantRowProject();
    expect(streamProject).toBe(PROJ_B.id);
    expect(rowProject).toBe(PROJ_B.id);
  });

  it('(i) Home session on page A: the assistant row is saved under workspace', async () => {
    await openSessionWithPageOnA('workspace');
    await send('hello');
    const { streamProject, rowProject } = await finishStreamAndGetAssistantRowProject();
    expect(streamProject).toBeNull();
    expect(rowProject).toBe('workspace');
  });

  it('(#1081 j) Home session on page A: context has no projectName key, still has deskProjectId, still no projectId', async () => {
    await openSessionWithPageOnA('workspace');
    const context = await send('hello');
    expect(Object.prototype.hasOwnProperty.call(context, 'projectName')).toBe(false);
    expect(context.deskProjectId).toBe(PROJ_A.id);
    expect(Object.prototype.hasOwnProperty.call(context, 'projectId')).toBe(false);
  });

  it('(#1081 k) Home session with a real project named "General": no folders are sent', async () => {
    const general = { id: 'proj-g', name: 'General', parent_id: null, created_at: '', updated_at: '' } as any;
    const child = { id: 'proj-g-child', name: 'GeneralChild', parent_id: 'proj-g', created_at: '', updated_at: '' } as any;
    (apiMod.listProjects as any).mockResolvedValue([PROJ_A, PROJ_B, general, child]);
    try {
      await openSessionWithPageOnA('workspace');
      const context = await send('hello');
      expect(context.folders).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(context, 'projectName')).toBe(false);
    } finally {
      (apiMod.listProjects as any).mockResolvedValue([]);
    }
  });

  it('(#1081 l) project session: folders come from the session project by id, not by name', async () => {
    const child = { id: 'proj-b-child', name: 'BetaChild', parent_id: 'proj-b', created_at: '', updated_at: '' } as any;
    // A second top-level project that shares Beta's name must not be picked up.
    const twin = { id: 'proj-twin', name: 'Beta', parent_id: null, created_at: '', updated_at: '' } as any;
    const twinChild = { id: 'proj-twin-child', name: 'TwinChild', parent_id: 'proj-twin', created_at: '', updated_at: '' } as any;
    (apiMod.listProjects as any).mockResolvedValue([twin, twinChild, PROJ_A, PROJ_B, child]);
    try {
      await openSessionWithPageOnA(PROJ_B.id);
      const context = await send('hello');
      expect(context.projectName).toBe('Beta');
      expect(context.projectId).toBe(PROJ_B.id);
      expect(context.folders).toEqual(['BetaChild']);
    } finally {
      (apiMod.listProjects as any).mockResolvedValue([]);
    }
  });
});
