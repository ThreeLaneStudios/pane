/**
 * ChatPanel.fileOnlyMessage.test.ts: #1083 (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * A message with no text shows no empty bubble, only its attachments. A
 * file-only send saves `content: ''` plus `attachment_ids`; the bubble used to
 * render empty. The streaming empty assistant message (cursor and thinking)
 * and the '...' placeholder keep their bubble.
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

vi.mock('@tauri-apps/plugin-shell', () => ({
  open: vi.fn(),
}));

vi.mock('$lib/utils/markdown', () => ({
  renderMarkdown: (html: string) => html,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

const { getAttachmentMock, getAttachmentDataMock } = vi.hoisted(() => ({
  getAttachmentMock: vi.fn(),
  getAttachmentDataMock: vi.fn(),
}));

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
  getJobStatus: vi.fn().mockResolvedValue({ status: 'done', started_at: null, finished_at: null, last_error: null }),
  getAttachment: getAttachmentMock,
  getAttachmentData: getAttachmentDataMock,
}));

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

function baseProps(overrides: Partial<any> = {}) {
  return {
    messages: [] as any[],
    onSendMessage: vi.fn(),
    projectId: 'project-test',
    activeThreadId: 'thread-open-1',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAttachmentMock.mockReset();
  getAttachmentDataMock.mockReset();
});

const NOW = new Date().toISOString();
function msg(o: Record<string, any>) {
  return { id: 'm1', thread_id: 'thread-open-1', role: 'user', content: '', created_at: NOW, ...o };
}
function bubbles(container: HTMLElement) {
  return container.querySelectorAll('.message-content');
}

describe('a message with no text shows no empty bubble (#1083)', () => {
  beforeEach(() => {
    getAttachmentMock.mockResolvedValue({ id: 'att-1', original_filename: 'pic.png', mime_type: 'image/png', size_bytes: 10 });
    getAttachmentDataMock.mockResolvedValue({ data: 'aGVsbG8=' });
  });

  it('a user message with empty text and an attachment has no bubble, and shows the attachment', async () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ attachment_ids: 'att-1' })] }));
    await waitFor(() => expect(container.querySelector('.attachment-image')).toBeTruthy());
    expect(bubbles(container).length).toBe(0);
  });

  it('whitespace-only text with an attachment has no bubble', async () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ content: '   \n ', attachment_ids: 'att-1' })] }));
    await waitFor(() => expect(container.querySelector('.attachment-image')).toBeTruthy());
    expect(bubbles(container).length).toBe(0);
  });

  it('an assistant message with empty text and an image has no bubble', async () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ role: 'assistant', attachment_ids: 'att-1' })] }));
    await waitFor(() => expect(container.querySelector('.attachment-image')).toBeTruthy());
    expect(bubbles(container).length).toBe(0);
  });

  it('a message with text still has its bubble, with or without an attachment', async () => {
    const { container } = render(ChatPanel, baseProps({
      messages: [msg({ id: 'a', content: 'hello there' }), msg({ id: 'b', content: 'with a file', attachment_ids: 'att-1' })],
    }));
    await waitFor(() => expect(bubbles(container).length).toBe(2));
    expect(bubbles(container)[0].textContent).toContain('hello there');
  });

  it('an empty message with no attachment is left as it was (tool-only turns keep their bubble)', () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ role: 'assistant', content: '' })] }));
    expect(bubbles(container).length).toBe(1);
  });

  it('the streaming empty assistant message keeps its bubble and its cursor', () => {
    const { container } = render(ChatPanel, baseProps({
      messages: [msg({ role: 'assistant', content: '' })],
      streamingMessageId: 'm1',
    }));
    expect(bubbles(container).length).toBe(1);
    expect(container.querySelector('.message-content .cursor')).toBeTruthy();
  });

  it('the "..." placeholder keeps its bubble even with an attachment', async () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ role: 'assistant', content: '...', attachment_ids: 'att-1' })] }));
    expect(bubbles(container).length).toBe(1);
  });
});

describe('a sent message keeps its line breaks (#767)', () => {
  const TEXT = 'line1\nline2\n\nline4 after blank\n- bullet';

  it('the user bubble holds the text as typed and renders its line breaks', async () => {
    const { container } = render(ChatPanel, baseProps({ messages: [msg({ content: TEXT })] }));
    await waitFor(() => expect(bubbles(container).length).toBe(1));
    const bubble = bubbles(container)[0] as HTMLElement;
    expect(bubble.textContent).toBe(TEXT);
    expect(getComputedStyle(bubble).whiteSpace).toBe('pre-wrap');
  });
});
