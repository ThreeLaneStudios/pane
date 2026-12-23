/**
 * ChatPanel.composerLayout.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8, design frames A and F in
 * `docs/design/home/home-views-design.html`.
 *
 * The composer is ONE box. The message box is on top. Under it is one row:
 * attach, and Send at the right end. The session controls are in the chat's
 * band above the messages (#1215). The sending, stop, attach, and read-only
 * behaviours are pinned here so the layout move cannot change them.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  getAgents: vi.fn(async () => []),
  listRuntimeConnections: vi.fn(async () => []),
  listAllSessions: vi.fn(async () => []),
}));

import ChatPanel from './ChatPanel.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});
beforeEach(() => vi.clearAllMocks());

const agent = { id: 'a1', name: 'Zed', is_default: true, is_active: true, runtime_type: 'openrouter', role: 'main' };
function baseProps(o: Record<string, any> = {}) {
  return { messages: [], onSendMessage: vi.fn(), projectId: 'project-test', showSessionSwitcher: true, ...o };
}
const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;

describe('one composer box, message box on top, one row under it', () => {
  it('the row holds attach and Send, in that order, and nothing else (#1215)', async () => {
    render(ChatPanel, baseProps());
    const row = screen.getByTestId('composer-row');
    expect(Array.from(row.querySelectorAll('button')).map((b) => b.getAttribute('aria-label'))).toEqual(['Attach a file', 'Send message']);
  });

  it('the message box is in the same composer box and comes before the row', async () => {
    const { container } = render(ChatPanel, baseProps());
    const box = container.querySelector('[data-testid="composer-box"]') as HTMLElement;
    const ta = container.querySelector('textarea.message-input') as HTMLElement;
    const row = screen.getByTestId('composer-row');
    expect(box).not.toBeNull();
    expect(box.contains(ta)).toBe(true);
    expect(box.contains(row)).toBe(true);
    expect(ta.compareDocumentPosition(row) & FOLLOWING).toBeTruthy();
  });

  it('the switcher and New session are above the messages, outside the composer box (#1215)', async () => {
    const { container } = render(ChatPanel, baseProps());
    const box = screen.getByTestId('composer-box');
    const messages = container.querySelector('.messages-area') as HTMLElement;
    for (const id of ['ss-trigger', 'ss-new-line']) {
      const el = screen.getByTestId(id);
      expect(box.contains(el), id).toBe(false);
      expect(el.compareDocumentPosition(messages) & FOLLOWING, id).toBeTruthy();
    }
  });

  it('read-only: the disabled strip alone, with no empty row under it (#1215)', async () => {
    const { container } = render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    const box = container.querySelector('[data-testid="composer-box"]') as HTMLElement;
    expect(box.contains(container.querySelector('.input-area--off'))).toBe(true);
    expect(screen.queryByTestId('composer-row')).toBeNull();
    expect(container.querySelector('textarea.message-input')).toBeNull();
    expect(screen.getByTestId('ss-new-line')).toBeTruthy();
  });

  it('without a session list (the onboarding chat) the row is attach and Send only', () => {
    render(ChatPanel, baseProps({ showSessionSwitcher: false }));
    const row = screen.getByTestId('composer-row');
    expect(row.contains(screen.getByTestId('attach-file-picker-btn'))).toBe(true);
    expect(row.contains(screen.getByRole('button', { name: 'Send message' }))).toBe(true);
    expect(screen.queryByTestId('ss-trigger')).toBeNull();
  });

  it('the list is in the band, not in the message box or its box (#1215)', async () => {
    render(ChatPanel, baseProps());
    await fireEvent.click(screen.getByTestId('ss-trigger'));
    const panel = await screen.findByTestId('ss-panel');
    expect(screen.getByTestId('chat-band').contains(panel)).toBe(true);
    expect(screen.getByTestId('composer-box').contains(panel)).toBe(false);
  });
});

describe('kept as it works today', () => {
  it('Enter sends and Shift+Enter does not', async () => {
    const onSendMessage = vi.fn();
    const { container } = render(ChatPanel, baseProps({ onSendMessage }));
    const ta = container.querySelector('textarea.message-input') as HTMLTextAreaElement;
    await fireEvent.input(ta, { target: { value: 'hello' } });
    await fireEvent.keyDown(ta, { key: 'Enter', shiftKey: true });
    expect(onSendMessage).not.toHaveBeenCalled();
    await fireEvent.keyDown(ta, { key: 'Enter' });
    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(onSendMessage.mock.calls[0][0]).toBe('hello');
  });

  it('the Send button is disabled when empty and sends when there is text', async () => {
    const onSendMessage = vi.fn();
    const { container } = render(ChatPanel, baseProps({ onSendMessage }));
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const ta = container.querySelector('textarea.message-input') as HTMLTextAreaElement;
    await fireEvent.input(ta, { target: { value: 'hi there' } });
    expect(send.disabled).toBe(false);
    await fireEvent.click(send);
    expect(onSendMessage).toHaveBeenCalledTimes(1);
  });

  it('while a reply is written, Stop takes Send\'s place in the row and calls onStop', async () => {
    const onStop = vi.fn();
    render(ChatPanel, baseProps({ isStreaming: true, onStop }));
    const row = screen.getByTestId('composer-row');
    const stop = screen.getByRole('button', { name: 'Stop this turn' });
    expect(row.contains(stop)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
    await fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('the message box grows with its text (autoResize sets the height from scrollHeight)', async () => {
    const { container } = render(ChatPanel, baseProps());
    const ta = container.querySelector('textarea.message-input') as HTMLTextAreaElement;
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, value: 180 });
    await fireEvent.input(ta, { target: { value: 'a\nb\nc\nd\ne\nf' } });
    expect(ta.style.height).toBe('180px');
  });

  it('disabled: the box, attach, and Send are disabled', () => {
    const { container } = render(ChatPanel, baseProps({ disabled: true }));
    expect((container.querySelector('textarea.message-input') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId('attach-file-picker-btn') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('read-only keeps the disabled strip and shows no attach or Send', () => {
    render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    expect(screen.queryByTestId('attach-file-picker-btn')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
    expect(screen.getByText(/Composer disabled while Zed is deactivated/)).toBeTruthy();
  });
});

describe('narrow rules (real layout is checked in the Playwright spec)', () => {
  it('the composer has no shrink rule left, and the band\'s key off the measured level, not a container or window width (#1215)', () => {
    const panel = readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
    const header = readFileSync(resolve(__dirname, 'ChatHeader.svelte'), 'utf8');
    expect(panel).not.toMatch(/data-compact|fitComposerRow/);
    expect(header).toMatch(/\.chat-band:is\(\[data-compact|\.chat-band\[data-compact/);
    for (const src of [panel, header]) expect(src).not.toMatch(/container-type|@container|@media/);
  });

  it('the compiled band keeps a live rule for the steps it owns (Svelte drops a scoped selector on an attribute the template never writes)', async () => {
    const { compile } = await import('svelte/compiler');
    const src = readFileSync(resolve(__dirname, 'ChatHeader.svelte'), 'utf8');
    const css = compile(src, { filename: 'ChatHeader.svelte', css: 'external' }).css?.code ?? '';
    expect(css).not.toMatch(/\(unused\)/);
    const live = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const level of [3, 4]) expect(live, `level ${level}`).toMatch(new RegExp(`data-compact=["']${level}["']`));
  });

  it('Send keeps its accessible name and shows its word', async () => {
    const onSendMessage = vi.fn();
    render(ChatPanel, baseProps({ onSendMessage }));
    const ta = document.querySelector('textarea.message-input') as HTMLTextAreaElement;
    await fireEvent.input(ta, { target: { value: 'hello' } });
    const send = screen.getByRole('button', { name: 'Send message' });
    expect(send.textContent?.trim()).toBe('Send');
    await fireEvent.click(send);
    expect(onSendMessage).toHaveBeenCalled();
  });
});
