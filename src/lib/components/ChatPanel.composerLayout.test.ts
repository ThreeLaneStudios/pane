/**
 * ChatPanel.composerLayout.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8, design frames A and F in
 * `docs/design/home/home-views-design.html`.
 *
 * The composer is ONE box. The message box is on top. Under it is one row:
 * attach, the session switcher line, "+ New session", and Send at the right
 * end. The switcher is never above the message box. The sending, stop,
 * attach, and read-only behaviours are pinned here so the layout move cannot
 * change them.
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
  it('the row holds attach, the switcher line, + New session, and Send, in that order', async () => {
    render(ChatPanel, baseProps());
    await waitFor(() => expect(screen.getByTestId('ss-trigger')).toBeTruthy());
    const row = screen.getByTestId('composer-row');
    const attach = screen.getByTestId('attach-file-picker-btn');
    const trigger = screen.getByTestId('ss-trigger');
    const newBtn = screen.getByTestId('ss-new-line');
    const send = screen.getByRole('button', { name: 'Send message' });
    for (const el of [attach, trigger, newBtn, send]) expect(row.contains(el)).toBe(true);
    expect(attach.compareDocumentPosition(trigger) & FOLLOWING).toBeTruthy();
    expect(trigger.compareDocumentPosition(newBtn) & FOLLOWING).toBeTruthy();
    expect(newBtn.compareDocumentPosition(send) & FOLLOWING).toBeTruthy();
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

  it('the switcher is not rendered above the message box', async () => {
    const { container } = render(ChatPanel, baseProps());
    await waitFor(() => expect(screen.getByTestId('ss-trigger')).toBeTruthy());
    const ta = container.querySelector('textarea.message-input') as HTMLElement;
    const sw = container.querySelector('.session-switcher') as HTMLElement;
    expect(sw.compareDocumentPosition(ta) & FOLLOWING).toBeFalsy();
    expect(ta.compareDocumentPosition(sw) & FOLLOWING).toBeTruthy();
  });

  it('read-only: the same row holds the switcher line and + New session, after the disabled strip', async () => {
    const { container } = render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    const box = container.querySelector('[data-testid="composer-box"]') as HTMLElement;
    const off = container.querySelector('.input-area--off') as HTMLElement;
    const row = screen.getByTestId('composer-row');
    expect(box.contains(off) && box.contains(row)).toBe(true);
    expect(off.compareDocumentPosition(row) & FOLLOWING).toBeTruthy();
    expect(row.contains(screen.getByTestId('ss-trigger'))).toBe(true);
    expect(row.contains(screen.getByTestId('ss-new-line'))).toBe(true);
    expect(container.querySelector('textarea.message-input')).toBeNull();
  });

  it('without a session list (the onboarding chat) the row is attach and Send only', () => {
    render(ChatPanel, baseProps({ showSessionSwitcher: false }));
    const row = screen.getByTestId('composer-row');
    expect(row.contains(screen.getByTestId('attach-file-picker-btn'))).toBe(true);
    expect(row.contains(screen.getByRole('button', { name: 'Send message' }))).toBe(true);
    expect(screen.queryByTestId('ss-trigger')).toBeNull();
  });

  it('the list opens from the row and is a sibling-level panel, not inside the message box flow', async () => {
    const { container } = render(ChatPanel, baseProps());
    await fireEvent.click(screen.getByTestId('ss-trigger'));
    const panel = await screen.findByTestId('ss-panel');
    const ta = container.querySelector('textarea.message-input') as HTMLElement;
    const box = screen.getByTestId('composer-box');
    expect(ta.contains(panel)).toBe(false);
    expect(panel.contains(ta)).toBe(false);
    expect(box.contains(panel)).toBe(true); // anchored by the composer box
    expect(ta.compareDocumentPosition(panel) & FOLLOWING).toBeTruthy(); // after the message box, not above it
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

describe('narrow composer rules (real layout is checked in the Playwright spec)', () => {
  it('the row rules key off the measured level, not a container or window width', () => {
    const src = readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
    expect(src).not.toMatch(/container-type: inline-size/);
    expect(src).not.toMatch(/@media/);
    expect(src).toMatch(/\.composer-row:is\(\[data-compact/);
    expect(src).not.toMatch(/@container composer/);
  });

  it('the compiled stylesheets keep a live rule for every level 1 to 7, across the row and the switcher (Svelte drops a scoped selector on an attribute the template never writes)', async () => {
    const { compile } = await import('svelte/compiler');
    const live = (file: string) => {
      const src = readFileSync(resolve(__dirname, file), 'utf8');
      const css = compile(src, { filename: file, css: 'external' }).css?.code ?? '';
      // Svelte keeps a dropped rule as a comment, so look only at live rules.
      expect(css, `${file} has no dropped data-compact rule`).not.toMatch(/\(unused\)[^\n]*data-compact/);
      return css.replace(/\/\*[\s\S]*?\*\//g, '');
    };
    const chat = live('ChatPanel.svelte');
    const switcher = live('SessionSwitcher.svelte');
    // Send and Stop (level 4) are in ChatPanel; the rest are the switcher's.
    expect(chat).toMatch(/data-compact=["']4["']/);
    expect(chat).toMatch(/composer-btn-label/);
    for (const level of [1, 2, 3, 5, 6, 7]) {
      expect(switcher, `level ${level} is live in SessionSwitcher`).toMatch(new RegExp(`data-compact=["']${level}["']`));
    }
  });

  it('Send keeps its accessible name and its click when the label is clipped', async () => {
    const onSendMessage = vi.fn();
    render(ChatPanel, baseProps({ onSendMessage }));
    await waitFor(() => expect(screen.getByTestId('ss-trigger')).toBeTruthy());
    const ta = document.querySelector('textarea.message-input') as HTMLTextAreaElement;
    await fireEvent.input(ta, { target: { value: 'hello' } });
    const send = screen.getByRole('button', { name: 'Send message' });
    expect(send.querySelector('.composer-btn-label')?.textContent).toBe('Send');
    await fireEvent.click(send);
    expect(onSendMessage).toHaveBeenCalled();
  });
});
