/**
 * ChatSidebar.navFolderTab.test.ts: #1104 (Fixes #1104; Part of #799).
 *
 * The agent opens the board on a folder tab. Renders the real `ChatSidebar`,
 * drives the real stream callback (`onDone` with a `navigate` payload, the way
 * the backend's done event does), and watches `navigateTo`. The last test runs
 * the real `navigateTo` and reads the canvas state the board reads
 * (`KanbanBoard.folderTabs.test.ts` proves the board then shows that tab).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { projects } from '$lib/stores/app';
import { streamManager } from '$lib/services/streamManager';
import { navigateTo } from '$lib/services/navigation';
import * as navigationMod from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { openSessionLikeSwitcher } from '$lib/test-helpers/openSessionLikeSwitcher';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

vi.mock('$lib/services/navigation', async (importOriginal) => {
  const original = await importOriginal() as any;
  // The spy records every call; `__real` is the untouched function for the one
  // test that proves the canvas state a folder navigation writes.
  return { ...original, navigateTo: vi.fn().mockResolvedValue(undefined), __real: original.navigateTo };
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

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([
      {
        id: 'agent-1', name: 'Nova', slug: 'nova', role: 'main', description: null,
        model: 'claude-sonnet-4-5', is_default: false, is_active: true,
        workspace_path: 'WPagent-1', soul_hash: null, memory_hash: null,
        config_json: '{}', owner_id: null, runtime_ref: 'oc-main', runtime_type: 'openclaw',
        source: 'openclaw', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      },
    ]),
    getChatMessages: vi.fn().mockResolvedValue([]),
    listRuntimeConnections: vi.fn().mockResolvedValue([
      { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    ]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'openclaw' }),
    listProjects: vi.fn().mockResolvedValue([
      { id: 'proj-a', name: 'Alpha', parent_id: null, created_at: '', updated_at: '' },
    ]),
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
    getCapturedContext: vi.fn().mockReturnValue({ threadId: 'sess-navtab-1' }),
    setPendingResult: vi.fn(),
    startStream: vi.fn(),
  },
}));

let dispatchSpy: any = null;

const SESSION = {
  id: 'sess-navtab-1', project_id: 'workspace', title: 'S', origin: 'user',
  created_at: '2026-08-01T10:00:00Z', last_active_at: '2026-08-22T08:00:00Z', hidden_at: null,
  is_active: true, agent_id: 'agent-1',
} as any;

function resetInvoke() {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'ai_chat_stream') return 'stream-1';
    if (cmd === 'get_note') {
      return { meta: { id: args.noteId, project_id: 'proj-a', folder_id: 'folder-1', title: 'Plan' }, content: 'body' };
    }
    return null;
  });
}
resetInvoke();

async function mount() {
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  appStoreMod.activeChatThreadId.set(SESSION.id);
  await openSessionLikeSwitcher(SESSION);
  return component as any;
}

async function startTurn() {
  const textarea = await screen.findByPlaceholderText(/./) as HTMLTextAreaElement;
  await fireEvent.input(textarea, { target: { value: 'hello' } });
  await fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect((streamManager.startStream as any).mock.calls.length).toBeGreaterThan(0));
  return (streamManager.startStream as any).mock.calls.at(-1)[3];
}

function done(navigate: any) {
  return { fullText: 'Done.', model: 'm', toolResults: [], navigate, toolCalls: [] };
}

afterEach(() => {
  (navigateTo as any).mockReset();
  (navigateTo as any).mockResolvedValue(undefined);
  projects.set([]);
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.activeNote.set(null);
  resetInvoke();
  (navigateTo as any).mockClear();
  (streamManager.startStream as any).mockClear();
  vi.useRealTimers();
  dispatchSpy?.mockRestore();
  dispatchSpy = null;
});

describe('#1104 the open_project path carries the folder', () => {
  it('a board payload with folder_id calls navigateTo with the folder id', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ view: 'kanban', project_id: 'proj-a', project_name: 'Alpha', folder_id: 'folder-1' }));
    expect((navigateTo as any).mock.calls).toEqual([[{ view: 'kanban', projectId: 'proj-a', folderId: 'folder-1' }]]);
  });

  it('a board payload without folder_id calls navigateTo with no folderId key at all', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ view: 'kanban', project_id: 'proj-a', project_name: 'Alpha' }));
    expect((navigateTo as any).mock.calls.length).toBe(1);
    expect((navigateTo as any).mock.calls[0][0]).not.toHaveProperty('folderId');
  });

  it('a project settings payload that carries a folder_id does not pass it on', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ view: 'project_config', project_id: 'proj-a', folder_id: 'folder-1' }));
    expect((navigateTo as any).mock.calls.length).toBe(1);
    expect((navigateTo as any).mock.calls[0][0]).not.toHaveProperty('folderId');
  });

  it('after a navigation with a folder, the canvas context carries folderId and folderName, and the session stays', async () => {
    await mount();
    const callbacks = await startTurn();
    projects.set([
      { id: 'proj-a', name: 'Alpha', parent_id: null, created_at: '', updated_at: '' } as any,
      { id: 'folder-1', name: 'Design', parent_id: 'proj-a', created_at: '', updated_at: '' } as any,
    ]);
    (navigateTo as any).mockImplementation((navigationMod as any).__real);
    await callbacks.onDone(done({ view: 'kanban', project_id: 'proj-a', project_name: 'Alpha', folder_id: 'folder-1' }));
    let ctx: any = null;
    canvasState.subscribe((v) => (ctx = v))();
    expect(ctx.view).toBe('kanban');
    expect(ctx.context.projectId).toBe('proj-a');
    expect(ctx.context.folderId).toBe('folder-1');
    expect(ctx.context.folderName).toBe('Design');
    expect(invokeMock.mock.calls.map((c) => c[0])).not.toContain('switch_session');
    let open: string | null = null;
    appStoreMod.activeChatThreadId.subscribe((v) => (open = v))();
    expect(open).toBe(SESSION.id);
  });
});
