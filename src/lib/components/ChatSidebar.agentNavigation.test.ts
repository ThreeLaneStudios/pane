/**
 * ChatSidebar.agentNavigation.test.ts — #909 (Fixes #1093; Part of #799).
 *
 * Agent navigation lands on the board and the note view, and a page tool
 * moves the screen once. Renders the real `ChatSidebar`, drives the real
 * stream callbacks (`onDone` with a `navigate` payload, the way the backend's
 * done event does) and the real `navigateToNoteById`, and watches
 * `navigateTo`.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { streamManager } from '$lib/services/streamManager';
import { navigateTo } from '$lib/services/navigation';
import { listen } from '@tauri-apps/api/event';
import { openSessionLikeSwitcher } from '$lib/test-helpers/openSessionLikeSwitcher';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

vi.mock('$lib/services/navigation', async (importOriginal) => {
  const original = await importOriginal() as any;
  return { ...original, navigateTo: vi.fn().mockResolvedValue(undefined) };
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
    getCapturedContext: vi.fn().mockReturnValue({ threadId: 'sess-nav-1' }),
    setPendingResult: vi.fn(),
    startStream: vi.fn(),
  },
}));

let dispatchSpy: any = null;

const SESSION = {
  id: 'sess-nav-1', project_id: 'workspace', title: 'S', origin: 'user',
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

describe('#909 a note link opens the note view with no timer', () => {
  it('navigateToNoteById calls navigateTo with note_editor, the project, and the note, and leaves no pending timer and no pane-select-note event', async () => {
    const component = await mount();
    (navigateTo as any).mockClear();
    const dispatched = (dispatchSpy = vi.spyOn(window, 'dispatchEvent'));
    vi.useFakeTimers();
    await component.navigateToNoteById('note-9');
    expect((navigateTo as any).mock.calls).toEqual([
      [{ view: 'note_editor', projectId: 'proj-a', noteId: 'note-9', folderId: 'folder-1' }],
    ]);
    expect(vi.getTimerCount(), 'a timer is still pending after the open').toBe(0);
    const events = dispatched.mock.calls.map((c) => (c[0] as Event).type);
    expect(events).not.toContain('pane-select-note');
  });
});

describe('#909 the done event moves the screen once', () => {
  it('a project payload opens that project on the board', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ view: 'kanban', project_id: 'proj-a', project_name: 'Alpha' }));
    expect((navigateTo as any).mock.calls).toEqual([[{ view: 'kanban', projectId: 'proj-a' }]]);
  });

  it('a payload with only a project id (no view) opens the board too', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ project_id: 'proj-a', project_name: 'Alpha' }));
    expect((navigateTo as any).mock.calls).toEqual([[{ view: 'kanban', projectId: 'proj-a' }]]);
  });

  for (const view of ['home', 'project_list', 'all_tasks', 'trash']) {
    it(`a ${view} payload calls navigateTo exactly once`, async () => {
      await mount();
      const callbacks = await startTurn();
      (navigateTo as any).mockClear();
      await callbacks.onDone(done({ view }));
      expect((navigateTo as any).mock.calls).toEqual([[{ view }]]);
    });
  }

  it('a note payload opens the note view', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ note_id: 'note-9', project_id: 'proj-a', folder_id: 'folder-1' }));
    expect((navigateTo as any).mock.calls).toEqual([
      [{ view: 'note_editor', projectId: 'proj-a', noteId: 'note-9', folderId: 'folder-1' }],
    ]);
  });
});

describe('#909 nothing listens for pane-navigate any more', () => {
  it('ChatSidebar never registers a pane-navigate listener', async () => {
    await mount();
    await waitFor(() => expect((listen as any).mock.calls.length).toBeGreaterThan(0));
    const names = (listen as any).mock.calls.map((c: any[]) => c[0]);
    expect(names).not.toContain('pane-navigate');
  });

  function mentionsPaneNavigateListener(src: string): boolean {
    return /listen\(\s*['"]pane-navigate['"]/.test(src);
  }

  it('the scan reports a listener when one is injected (injection proof)', () => {
    expect(mentionsPaneNavigateListener("listen('pane-navigate', () => {})")).toBe(true);
    expect(mentionsPaneNavigateListener('listen("pane-navigate", cb)')).toBe(true);
    expect(mentionsPaneNavigateListener("listen('pane-note-changed', cb)")).toBe(false);
  });

  it('+page.svelte and ChatSidebar.svelte contain no pane-navigate at all', () => {
    const page = readFileSync(resolve(__dirname, '../../routes/+page.svelte'), 'utf-8');
    const sidebar = readFileSync(resolve(__dirname, 'ChatSidebar.svelte'), 'utf-8');
    expect(page.length).toBeGreaterThan(1000);
    expect(sidebar.length).toBeGreaterThan(1000);
    expect(mentionsPaneNavigateListener(page)).toBe(false);
    expect(page).not.toContain('pane-navigate');
    expect(sidebar).not.toContain("'pane-navigate'");
  });
});

describe('#909 GUARD (passes before and after, #899): agent navigation keeps the open session', () => {
  it('no navigation path calls switch_session or changes the open session', async () => {
    await mount();
    const callbacks = await startTurn();
    await callbacks.onDone(done({ view: 'trash' }));
    await callbacks.onDone(done({ project_id: 'proj-a', project_name: 'Alpha' }));
    await callbacks.onDone(done({ note_id: 'note-9', project_id: 'proj-a' }));
    const cmds = invokeMock.mock.calls.map((c) => c[0]);
    expect(cmds).not.toContain('switch_session');
    let open: string | null = null;
    appStoreMod.activeChatThreadId.subscribe((v) => (open = v))();
    expect(open).toBe(SESSION.id);
  });
});

describe('#923 the due-today payload: the date rides through, and a bad one is a visible error', () => {
  it('a due_today payload opens the view with its date, once', async () => {
    await mount();
    const callbacks = await startTurn();
    (navigateTo as any).mockClear();
    await callbacks.onDone(done({ view: 'due_today', date: '2026-12-12' }));
    expect((navigateTo as any).mock.calls).toEqual([[{ view: 'due_today', date: '2026-12-12' }]]);
  });

  for (const [label, payload] of [
    ['no date', { view: 'due_today' }],
    ['a date that is not YYYY-MM-DD', { view: 'due_today', date: 'today' }],
    ['a date that is not on the calendar', { view: 'due_today', date: '2026-02-30' }],
  ] as const) {
    it(`${label}: the Desk does not change, and the error is on the screen`, async () => {
      await mount();
      const callbacks = await startTurn();
      (navigateTo as any).mockClear();
      await callbacks.onDone(done(payload));
      expect((navigateTo as any).mock.calls).toEqual([]);
      expect(await screen.findByText('Navigation failed: due today needs a date.')).toBeTruthy();
    });
  }
});
