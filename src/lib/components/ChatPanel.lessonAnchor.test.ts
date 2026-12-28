/** ChatPanel.lessonAnchor.test.ts: #1330. What a lesson anchor does that a job receipt's does not. */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor, fireEvent } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';
import { receiptAnchor } from '$lib/jobReceipt';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  win.addEventListener ??= globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  win.removeEventListener ??= globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  win.document ??= globalThis.document;
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/api', () => ({
  getMainAgent: vi.fn().mockResolvedValue({ name: 'Pane' }),
  getAgents: vi.fn().mockResolvedValue([]),
  listRuntimeConnections: vi.fn().mockResolvedValue([]),
  getJobStatus: vi.fn().mockResolvedValue(null),
  getJobReceipts: vi.fn().mockResolvedValue([]),
}));

const SESS = 'sess-help';
const msg = (id: string) => ({ id, thread_id: SESS, role: 'assistant', content: `text ${id}`, created_at: '2026-12-10T12:00:00.000Z' });
const onLoadOlder = vi.fn(async () => false);
const props = () =>
  ({ messages: [msg('a'), msg('b')], onSendMessage: vi.fn(), activeThreadId: SESS, onLoadOlder, hasMoreMessages: true }) as any;
const area = (c: HTMLElement) => c.querySelector('.messages-area') as HTMLElement;
const pause = () => new Promise((r) => setTimeout(r, 150));

beforeEach(() => {
  receiptAnchor.set(null);
  onLoadOlder.mockClear();
  (Element.prototype as any).scrollIntoView = function () {};
});

describe('ChatPanel: a lesson anchor', () => {
  it('the scroll to a lesson does not load older messages, until the user moves the list', async () => {
    const { container } = render(ChatPanel, props());
    await pause();
    receiptAnchor.set({ sessionId: SESS, messageId: 'a', lesson: true });
    await pause();
    onLoadOlder.mockClear();
    area(container).scrollTop = 0;
    await fireEvent.scroll(area(container));
    expect(onLoadOlder).not.toHaveBeenCalled();
    await fireEvent.wheel(area(container));
    await fireEvent.scroll(area(container));
    await waitFor(() => expect(onLoadOlder).toHaveBeenCalledTimes(1));
  });

  it('the lesson lands below the fade at the top of the chat', async () => {
    const { container } = render(ChatPanel, props());
    await pause();
    receiptAnchor.set({ sessionId: SESS, messageId: 'b', lesson: true });
    await pause();
    const target = container.querySelector<HTMLElement>('[data-message-id="b"]')!;
    expect(target.style.scrollMarginTop).toBe('var(--chat-fade-h)');
  });

  it('a job receipt anchor whose message is not loaded loads nothing', async () => {
    render(ChatPanel, props());
    await pause();
    onLoadOlder.mockClear();
    receiptAnchor.set({ sessionId: SESS, messageId: 'gone' });
    await pause();
    expect(onLoadOlder).not.toHaveBeenCalled();
  });
});
