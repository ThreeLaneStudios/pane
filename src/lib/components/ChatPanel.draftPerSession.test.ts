/**
 * ChatPanel.draftPerSession.test.ts: #1215 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.8.
 *
 * A half-typed message and its files stay with the session they were written in, while Pane is open.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import { forwardWindowEvents } from '$lib/test-helpers/placeBackend';

const pick = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pick.open }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  copyAttachmentFromPath: vi.fn(),
}));

import * as api from '$lib/api';
import ChatPanel from './ChatPanel.svelte';

const onSendMessage = vi.fn();
const props = (activeThreadId: string, projectId = `project-of-${activeThreadId}`, messages: unknown[] = []) =>
  ({ messages, onSendMessage, activeThreadId, projectId }) as any;
const box = () => screen.getByPlaceholderText('Message your agents…') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.input(box(), { target: { value } });
const files = () => Array.from(document.querySelectorAll('.attachment-preview')).map((e) => e.textContent ?? '').join('|');
async function attach(name: string) {
  pick.open.mockResolvedValueOnce([`/tmp/${name}`]);
  await fireEvent.click(screen.getByTestId('attach-file-picker-btn'));
}
const uploaded = (name: string) => ({ id: `att-${name}`, filename: name, mime_type: 'application/pdf', size: 10, path: `/p/${name}` }) as any;

beforeAll(forwardWindowEvents);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.copyAttachmentFromPath).mockImplementation(async (name: string) => uploaded(name));
});
afterEach(() => cleanup());

describe('a draft belongs to its session', () => {
  it('#1215 a draft and its files survive a move to another place and back, and are never sent there', async () => {
    const { rerender } = render(ChatPanel, props('d1-a'));
    await type('half a thought');
    await attach('plan.pdf');
    await waitFor(() => expect(files()).toContain('plan.pdf'));

    await rerender(props('d1-b'));
    expect(box().value).toBe('');
    expect(files()).toBe('');
    await type('for B');
    await fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSendMessage.mock.calls).toEqual([['for B', undefined]]);

    await rerender(props('d1-a'));
    expect(box().value).toBe('half a thought');
    expect(files()).toContain('plan.pdf');
    await fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSendMessage.mock.calls[1]).toEqual(['half a thought', 'att-plan.pdf']);

    // Sent, so nothing is left of it on the next visit.
    await rerender(props('d1-b'));
    await rerender(props('d1-a'));
    expect(box().value).toBe('');
    expect(files()).toBe('');
  });

  it('two sessions of one project keep apart too', async () => {
    const { rerender } = render(ChatPanel, props('d2-a', 'p'));
    await type('first');
    await rerender(props('d2-b', 'p'));
    expect(box().value).toBe('');
  });

  it('a file that finishes uploading after the move goes to the session it was attached in', async () => {
    let done!: (v: unknown) => void;
    vi.mocked(api.copyAttachmentFromPath).mockReturnValueOnce(new Promise((r) => { done = r; }) as any);
    const { rerender } = render(ChatPanel, props('d3-a'));
    await attach('slow.pdf');
    await waitFor(() => expect(api.copyAttachmentFromPath).toHaveBeenCalledWith('slow.pdf', '/tmp/slow.pdf', 'project-of-d3-a'));
    await rerender(props('d3-b'));
    done(uploaded('slow.pdf'));
    await Promise.resolve();
    expect(files()).toBe('');
    await rerender(props('d3-a'));
    await waitFor(() => expect(files()).toContain('slow.pdf'));
  });

  it('a draft survives the chat being taken away and mounted again, as Settings does', async () => {
    const first = render(ChatPanel, props('d4-a'));
    await type('before Settings');
    first.unmount();
    render(ChatPanel, props('d4-a'));
    expect(box().value).toBe('before Settings');
  });
});

describe('focus after the chat moves', () => {
  const linked = { id: 'm1', thread_id: 'f-a', role: 'assistant', content: 'a reply', created_at: '' };

  it('goes to the message box when what had it left with the old session', async () => {
    const { rerender } = render(ChatPanel, props('f-a', 'p', [linked]));
    const inMessage = document.querySelector('[data-message-id="m1"]')!.appendChild(document.createElement('button'));
    inMessage.focus();
    expect(document.activeElement).toBe(inMessage);
    await rerender(props('f-b', 'q', []));
    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it('is left alone when it was anywhere else', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    const { rerender } = render(ChatPanel, props('f-a', 'p', [linked]));
    outside.focus();
    await rerender(props('f-b', 'q', []));
    await Promise.resolve();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
