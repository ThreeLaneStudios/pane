/**
 * ChatSidebar.historyChip.test.ts: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
 * The real ChatSidebar: a chip click takes the agent's own navigation path and keeps the session.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import ChatSidebar from './ChatSidebar.svelte';
import * as appStoreMod from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { navigateTo } from '$lib/services/navigation';
import * as api from '$lib/api';
import { openSessionLikeSwitcher } from '$lib/test-helpers/openSessionLikeSwitcher';

const { invokeMock, KINDS } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  KINDS: [
    { opened: { view: 'kanban', project_id: 'proj-a' }, nav: { view: 'kanban', projectId: 'proj-a' } },
    { opened: { view: 'project_config', project_id: 'proj-a' }, nav: { view: 'project_config', projectId: 'proj-a' } },
    { opened: { note_id: 'note-9', project_id: 'proj-a' }, nav: { view: 'note_editor', projectId: 'proj-a', noteId: 'note-9', folderId: undefined } },
    { opened: { view: 'due_today', date: '2026-12-12' }, nav: { view: 'due_today', date: '2026-12-12' } },
    { opened: { view: 'trash' }, nav: { view: 'trash' } },
  ],
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }));
vi.mock('$lib/services/navigation', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return { ...original, navigateTo: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([]),
    getChatMessages: vi.fn(),
    listRuntimeConnections: vi.fn().mockResolvedValue([]),
    aiLoadConfig: vi.fn().mockResolvedValue({ provider: 'mock' }),
    listProjects: vi.fn().mockResolvedValue([{ id: 'proj-a', name: 'Alpha', parent_id: null }]),
    listCategories: vi.fn().mockResolvedValue([]),
  };
});
vi.mock('$lib/services/streamManager', () => ({
  streamManager: {
    init: vi.fn().mockResolvedValue(undefined),
    consumePendingResult: vi.fn().mockReturnValue(false),
    getBuffer: vi.fn().mockReturnValue(''),
    isStreamingThread: vi.fn().mockReturnValue(false),
    reattachCallbacks: vi.fn(),
    getCapturedContext: vi.fn().mockReturnValue({ threadId: 'sess-chip' }),
    setPendingResult: vi.fn(),
    startStream: vi.fn(),
  },
}));

const SESSION = {
  id: 'sess-chip', project_id: 'workspace', title: 'S', origin: 'user', created_at: '2026-08-01T10:00:00Z',
  last_active_at: '2026-08-22T08:00:00Z', hidden_at: null, is_active: true, agent_id: 'agent-1',
} as any;

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: any) =>
    cmd === 'get_note' ? { meta: { id: args.noteId, project_id: 'proj-a', folder_id: null, title: 'Plan' }, content: '' } : null,
  );
  appStoreMod.projects.set([{ id: 'proj-a', name: 'Alpha', parent_id: null } as any]);
});

describe('#924 a chip click', () => {
  for (const kind of KINDS) {
    it(`reaches the agent's path and keeps the session: ${JSON.stringify(kind.opened)}`, async () => {
      canvasState.set({ view: 'home', data: {}, context: {} });
      (api.getChatMessages as any).mockResolvedValue([
        { id: 'm-1', thread_id: SESSION.id, role: 'assistant', content: 'Here.', created_at: '2026-12-01T10:00:00Z',
          tool_calls: JSON.stringify([{ id: 'c', name: 't', params: {}, opened: kind.opened }]) },
      ]);
      const r = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
      appStoreMod.activeChatThreadId.set(SESSION.id);
      await openSessionLikeSwitcher(SESSION);
      const chip = await waitFor(() => {
        const el = r.container.querySelector('button.history-chip') as HTMLButtonElement;
        expect(el).not.toBeNull();
        return el;
      });
      (navigateTo as any).mockClear();
      await fireEvent.click(chip);
      await waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1));
      expect((navigateTo as any).mock.calls[0]).toEqual([kind.nav]);
      expect(get(appStoreMod.activeChatThreadId)).toBe(SESSION.id);
      r.unmount();
    });
  }
});
