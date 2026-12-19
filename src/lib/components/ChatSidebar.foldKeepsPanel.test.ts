/**
 * ChatSidebar.foldKeepsPanel.test.ts: #925 (part of #799), spec
 * `docs/spec/home-views.md` §42.11. Amendment 1 on #925, row R11.
 *
 * Folding the chat hides it; it no longer unmounts it. Before #925,
 * `{#if alwaysOpen || $chatSidebarOpen}` removed `ChatPanel` on fold, so a
 * typed draft, the scroll position, and a running stream were thrown away;
 * with drag-to-snap that became easy to hit by accident. Now the chat's box
 * stays mounted and carries `hidden` and `inert` (out of the Tab order and the
 * accessibility tree) while folded.
 *
 * The fold is driven the way the page drives it: the `folded` prop (the page's
 * layout rule says there is no room), and the intent store `chatSidebarOpen`
 * (the strip, the divider, and Cmd+\ set it). jsdom does not apply the
 * component's CSS, so the real-engine proof that a folded chat is drawn as
 * nothing (`display: none`) is the #925 test 11 in
 * `tests/e2e/c65-sidebar-overlay-visual.spec.ts`.
 *
 * Same mount and mock scaffold as the deleted `ChatSidebar.foldButton.test.ts`
 * (row R4), whose mounted "the real chat has the session switcher" test moved
 * here unchanged.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, isInaccessible } from '@testing-library/svelte/svelte5';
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

const DRAFT = 'A draft I have not sent yet';

async function typeDraft() {
  const ta = (await waitFor(() => {
    const el = document.querySelector('textarea.message-input') as HTMLTextAreaElement | null;
    expect(el).not.toBeNull();
    return el!;
  }));
  await fireEvent.input(ta, { target: { value: DRAFT } });
  expect(ta.value).toBe(DRAFT);
  return ta;
}

function expectFolded(ta: HTMLTextAreaElement) {
  expect(ta.isConnected, 'the chat box is still mounted').toBe(true);
  expect(ta.value).toBe(DRAFT);
  expect(ta.closest('[hidden]'), 'hidden').not.toBeNull();
  expect(ta.closest('[inert]'), 'inert').not.toBeNull();
  // Hidden content is out of the accessibility tree. (A test-id query ignores the tree, so the
  // switcher's trigger is found by id and checked with the library's own accessibility rule.)
  expect(isInaccessible(screen.getByTestId('ss-trigger')), 'the switcher is out of the accessibility tree').toBe(true);
  expect(screen.queryByRole('textbox'), 'no textbox is reachable').toBeNull();
}

function expectOpen(ta: HTMLTextAreaElement) {
  expect(ta.isConnected).toBe(true);
  expect(ta.value).toBe(DRAFT);
  expect(ta.closest('[hidden]')).toBeNull();
  expect(ta.closest('[inert]')).toBeNull();
  expect(isInaccessible(screen.getByTestId('ss-trigger'))).toBe(false);
}

describe('#925: folding hides the chat and keeps it mounted', () => {
  it('folded by the page (no room): the same node, the draft kept, hidden and inert; unfolding clears both', async () => {
    appStoreMod.chatSidebarOpen.set(true);
    appStoreMod.activeProject.set({ id: 'p1', name: 'Alpha' } as any);
    const { rerender } = render(ChatSidebar, { layoutMode: 'sidebar', folded: false });
    const ta = await typeDraft();
    await rerender({ layoutMode: 'sidebar', folded: true });
    await waitFor(() => expect(ta.closest('[hidden]')).not.toBeNull());
    expectFolded(ta);
    expect(document.querySelector('textarea.message-input')).toBe(ta);
    await rerender({ layoutMode: 'sidebar', folded: false });
    await waitFor(() => expect(ta.closest('[hidden]')).toBeNull());
    expectOpen(ta);
    expect(document.querySelector('textarea.message-input')).toBe(ta);
  });

  it('folded by the intent store (Cmd+\\, the divider, the strip): the same', async () => {
    appStoreMod.chatSidebarOpen.set(true);
    appStoreMod.activeProject.set({ id: 'p1', name: 'Alpha' } as any);
    render(ChatSidebar, { layoutMode: 'sidebar' });
    const ta = await typeDraft();
    appStoreMod.chatSidebarOpen.set(false);
    await waitFor(() => expect(ta.closest('[hidden]')).not.toBeNull());
    expectFolded(ta);
    appStoreMod.chatSidebarOpen.set(true);
    await waitFor(() => expect(ta.closest('[hidden]')).toBeNull());
    expectOpen(ta);
    expect(document.querySelector('textarea.message-input')).toBe(ta);
  });

  it('Home (always open) is never folded: no hidden, no inert, whatever the intent or the prop', async () => {
    appStoreMod.activeProject.set(null);
    appStoreMod.chatSidebarOpen.set(false);
    const { container } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true, folded: true });
    expect(await screen.findByTestId('ss-trigger')).toBeTruthy();
    expect(container.querySelector('[hidden]')).toBeNull();
    expect(container.querySelector('[inert]')).toBeNull();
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
