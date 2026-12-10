/**
 * ChatPanel.consentReceipt.test.ts: #553 build PR 4d, frame 8.
 *
 * The one-line receipt in the chat where the job was created says the job
 * needs an OK while a request is pending, and drops it when the card is
 * answered (`pane-consent-changed`). No card is written in that chat; this
 * only reads the status. Same harness as `ChatPanel.chipListener.test.ts`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';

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
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

const { listenMock, listenersByEvent } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  listenersByEvent: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

const { getJobStatusMock } = vi.hoisted(() => ({ getJobStatusMock: vi.fn() }));
vi.mock('$lib/api', () => ({
  getMainAgent: vi.fn().mockResolvedValue({ name: 'Pane' }),
  listSessions: vi.fn().mockResolvedValue([]),
  createSession: vi.fn().mockResolvedValue({ id: 'sess-1', title: '' }),
  switchSession: vi.fn().mockResolvedValue(undefined),
  hideSession: vi.fn().mockResolvedValue(undefined),
  unhideSession: vi.fn().mockResolvedValue(undefined),
  renameSession: vi.fn().mockResolvedValue(undefined),
  getActiveSession: vi.fn().mockResolvedValue(null),
  getAgents: vi.fn().mockResolvedValue([]),
  listRuntimeConnections: vi.fn().mockResolvedValue([
    { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'openrouter', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'anthropic', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'ollama', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
  ]),
  getJobStatus: getJobStatusMock,
}));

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

function chipMessage() {
  return {
    id: 'msg-chip-1',
    thread_id: 'thread-open-1',
    role: 'assistant' as const,
    content: 'Scheduled: Morning brief',
    created_at: '2026-12-10T12:00:00.000Z',
    job_id: 'job-1',
    synthetic: 0,
  };
}

const NEEDS_OK = { status: 'done', started_at: '2026-12-10 07:00:00', finished_at: '2026-12-10 07:00:42', last_error: null, needs_ok: true };

beforeEach(() => {
  listenMock.mockReset();
  getJobStatusMock.mockReset();
  listenersByEvent.clear();
  listenMock.mockImplementation(async (name: string, handler: (event: { payload: unknown }) => void) => {
    listenersByEvent.set(name, handler);
    return () => listenersByEvent.delete(name);
  });
});

function chipText(container: HTMLElement): string {
  return container.querySelector('[data-job-id="job-1"] .schedule-chip-text')?.textContent ?? '';
}

describe('ChatPanel: the receipt says the job needs an OK (#553 4d, frame 8)', () => {
  /// Mutation: leave `needs_ok` out of the chip text, and this reddens.
  it('shows "needs your OK" on the receipt while a request is pending', async () => {
    getJobStatusMock.mockResolvedValue(NEEDS_OK);
    const { container } = render(ChatPanel, {
      messages: [chipMessage()],
      onSendMessage: vi.fn(),
      showHeader: false,
      projectId: 'project-test',
      activeThreadId: 'thread-open-1',
    });
    await waitFor(() => expect(chipText(container)).toContain('needs your OK'));
    expect(chipText(container)).not.toContain('done in');
  });

  /// Allow and Not now emit `pane-consent-changed`. A done job is terminal,
  /// so only this event can refresh its receipt. Mutation: drop the
  /// listener, and this reddens.
  it('re-reads the receipt on pane-consent-changed and drops the suffix', async () => {
    getJobStatusMock.mockResolvedValue(NEEDS_OK);
    const { container } = render(ChatPanel, {
      messages: [chipMessage()],
      onSendMessage: vi.fn(),
      showHeader: false,
      projectId: 'project-test',
      activeThreadId: 'thread-open-1',
    });
    await waitFor(() => expect(chipText(container)).toContain('needs your OK'));

    getJobStatusMock.mockResolvedValue({ ...NEEDS_OK, needs_ok: false });
    expect(listenersByEvent.has('pane-consent-changed')).toBe(true);
    listenersByEvent.get('pane-consent-changed')!({ payload: { request_id: 'req-1' } });
    await waitFor(() => expect(chipText(container)).toContain('done in 42s'));
    expect(chipText(container)).not.toContain('needs your OK');
  });
});
