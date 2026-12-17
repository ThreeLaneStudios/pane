/**
 * ChatSidebar.foldButton.test.ts: #905c (part of #799), spec `docs/spec/home-views.md` §42.8.
 *
 * With the old session header gone, the temporary fold button in the chat is
 * the only fold control (#925 replaces it). It shows wherever the chat can be
 * folded. Home's chat is always open (`alwaysOpen`), so folding it would do
 * nothing on screen yet close the chat for the next project page: no button
 * there. The real chat, not the onboarding chat, has the session switcher.
 *
 * Same mount and mock scaffold as `ChatSidebar.composerPlaceholder.test.ts`.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import ChatSidebar from './ChatSidebar.svelte';
import * as sessionStoreMod from '$lib/stores/sessionStore';
import * as appStoreMod from '$lib/stores/app';
import * as apiMod from '$lib/api';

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
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

function mkSession(overrides: Partial<any> = {}) {
  return {
    id: 'sess-1',
    project_id: 'workspace',
    title: 'Session',
    origin: 'user',
    created_at: '2026-08-01T10:00:00Z',
    last_active_at: '2026-08-22T08:00:00Z',
    hidden_at: null,
    is_active: true,
    agent_id: null,
    ...overrides,
  };
}

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    getAgents: vi.fn().mockResolvedValue([]),
    getChatMessages: vi.fn().mockResolvedValue([]),
    listRuntimeConnections: vi.fn().mockResolvedValue([]),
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
      getActiveSession: vi.fn().mockResolvedValue(mkSession()),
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
  (sessionStoreMod.sessionStore as any).__set({ sessions: [], activeSession: null, loading: false, error: null });
  appStoreMod.activeProject.set(null);
  appStoreMod.activeChatThreadId.set(null);
  appStoreMod.chatSidebarOpen.set(true);
});

describe('ChatSidebar: the fold button and the switcher (#905c)', () => {
  it('a project page shows the fold button, and it folds and unfolds the chat', async () => {
    appStoreMod.chatSidebarOpen.set(true);
    appStoreMod.activeProject.set({ id: 'p1', name: 'Alpha' } as any);
    render(ChatSidebar, { layoutMode: 'sidebar' });
    const btn = await screen.findByRole('button', { name: 'Fold the chat' });
    await fireEvent.click(btn);
    expect(get(appStoreMod.chatSidebarOpen)).toBe(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Fold the chat' })).toBeNull());
    // Unfold, as the page's expand button does.
    appStoreMod.chatSidebarOpen.set(true);
    expect(await screen.findByRole('button', { name: 'Fold the chat' })).toBeTruthy();
  });

  it('a project page has no other fold control and no session header', async () => {
    appStoreMod.activeProject.set({ id: 'p1', name: 'Alpha' } as any);
    const { container } = render(ChatSidebar, { layoutMode: 'sidebar' });
    await screen.findByRole('button', { name: 'Fold the chat' });
    expect(screen.getAllByRole('button', { name: /fold|collapse|close chat/i })).toHaveLength(1);
    expect(container.querySelector('[data-testid="session-dropdown-header"], .sdh-bar, .sdh-container')).toBeNull();
  });

  it('Home (always open) shows no fold button, and a click path cannot close its chat', async () => {
    appStoreMod.activeProject.set(null);
    render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    await screen.findByTestId('ss-trigger');
    expect(screen.queryByRole('button', { name: 'Fold the chat' })).toBeNull();
    expect(get(appStoreMod.chatSidebarOpen)).toBe(true);
  });

  it('the real chat has the session switcher, on Home and on a project page', async () => {
    appStoreMod.activeProject.set(null);
    const home = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    expect(await screen.findByTestId('ss-trigger')).toBeTruthy();
    home.unmount();
    appStoreMod.activeProject.set({ id: 'p1', name: 'Alpha' } as any);
    render(ChatSidebar, { layoutMode: 'sidebar' });
    expect(await screen.findByTestId('ss-trigger')).toBeTruthy();
  });
});
