/** ChatPanel.receiptAnchor.test.ts: #810 follow-up. Open session records a `receiptAnchor`; ChatPanel keeps it until the target session's messages are on screen. */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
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

const ORIGIN = 'thread-origin';
const SESS = 'sess-job';
const msg = (id: string, thread: string, role: 'user' | 'assistant' = 'assistant') => ({
  id, thread_id: thread, role, content: `text ${id}`, created_at: '2026-12-10T12:00:00.000Z', synthetic: false,
});
const sessionMessages = [msg('first-1', SESS), msg('own-1', SESS), msg('last-1', SESS)];
const props = (messages: unknown[], activeThreadId: string) =>
  ({ messages, onSendMessage: vi.fn(), showHeader: false, projectId: 'project-test', activeThreadId }) as any;

let scrolled: string[];
beforeEach(() => {
  receiptAnchor.set(null);
  scrolled = [];
  (Element.prototype as any).scrollIntoView = function (this: Element) { scrolled.push(this.getAttribute('data-message-id') ?? ''); };
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 4321 });
});
const area = (c: HTMLElement) => c.querySelector('.messages-area') as HTMLElement;
const settle = () => new Promise(r => setTimeout(r, 200));

describe('ChatPanel: Open session keeps its anchor until the session has loaded (#810 follow-up)', () => {
  it('scrolls to the anchored message when the session messages arrive after the switch', async () => {
    const { container, rerender } = render(ChatPanel, props([msg('o-1', ORIGIN)], ORIGIN));
    receiptAnchor.set({ sessionId: SESS, messageId: 'own-1' });
    await rerender(props([], SESS));
    await settle();
    expect(get(receiptAnchor)).not.toBeNull();
    area(container).scrollTop = 0;
    await rerender(props(sessionMessages, SESS));
    await waitFor(() => expect(scrolled).toEqual(['own-1']));
    expect(get(receiptAnchor)).toBeNull();
    await settle();
    expect(scrolled).toEqual(['own-1']);
    expect(area(container).scrollTop).toBe(0); // no scroll to the end after it
  });

  it('scrolls to the anchored message when the messages are already loaded', async () => {
    render(ChatPanel, props(sessionMessages, SESS));
    receiptAnchor.set({ sessionId: SESS, messageId: 'own-1' });
    await waitFor(() => expect(scrolled).toEqual(['own-1']));
    expect(get(receiptAnchor)).toBeNull();
  });

  it('scrolls to the end and clears the anchor when the anchored message is not among the loaded ones', async () => {
    const { container } = render(ChatPanel, props(sessionMessages, SESS));
    receiptAnchor.set({ sessionId: SESS, messageId: 'missing-1' });
    await waitFor(() => expect(area(container).scrollTop).toBe(4321));
    expect(scrolled).toEqual([]);
    expect(get(receiptAnchor)).toBeNull();
  });

  it('opens at the end, and clears the anchor, for a run with no stored message', async () => {
    const { container, rerender } = render(ChatPanel, props([msg('o-1', ORIGIN)], ORIGIN));
    receiptAnchor.set({ sessionId: SESS, messageId: null });
    await rerender(props(sessionMessages, SESS));
    await waitFor(() => expect(area(container).scrollTop).toBe(4321));
    expect(scrolled).toEqual([]);
    expect(get(receiptAnchor)).toBeNull();
  });

  it('does not scroll to a stale anchor when the user moves to another session before the load finishes', async () => {
    const { rerender } = render(ChatPanel, props([msg('o-1', ORIGIN)], ORIGIN));
    receiptAnchor.set({ sessionId: SESS, messageId: 'own-1' });
    await rerender(props([], SESS));
    await rerender(props([msg('x-1', 'thread-other')], 'thread-other'));
    await waitFor(() => expect(get(receiptAnchor)).toBeNull());
    await rerender(props(sessionMessages, SESS));
    await settle();
    expect(scrolled).toEqual([]);
  });
});
