/**
 * ChatPanel.sessionSwitcher.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The switcher sits in the composer, including when the composer is
 * read-only. The temporary fold button, and the read-only notice's "Start new
 * session", go through the same create-and-open function.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  getAgents: vi.fn(async () => [
    { id: 'ag-default', name: 'Zed', is_default: true, is_active: true, runtime_type: 'openrouter', role: 'main' },
  ]),
  listRuntimeConnections: vi.fn(async () => []),
  listAllSessions: vi.fn(async () => []),
}));
vi.mock('$lib/services/createSessionInGroup', () => ({
  createSessionInGroup: vi.fn(async () => ({ id: 'made' })),
}));

import { createSessionInGroup } from '$lib/services/createSessionInGroup';
import ChatPanel from './ChatPanel.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  // vitest-setup replaces `window` with a bare stub (dispatchEvent is a no-op there).
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});
beforeEach(() => vi.clearAllMocks());

function baseProps(o: Record<string, any> = {}) {
  return { messages: [], onSendMessage: vi.fn(), projectId: 'project-test', showSessionSwitcher: true, ...o };
}
const agent = { id: 'a1', name: 'Zed', is_default: true, is_active: true, runtime_type: 'openrouter', role: 'main' };

describe('the switcher in the composer', () => {
  it('is mounted inside the composer row, after the message box', async () => {
    const { container } = render(ChatPanel, baseProps());
    await waitFor(() => expect(screen.getByTestId('ss-trigger')).toBeTruthy());
    const row = container.querySelector('[data-testid="composer-row"]') as HTMLElement;
    const ta = container.querySelector('textarea.message-input') as HTMLElement;
    expect(row.contains(screen.getByTestId('ss-trigger'))).toBe(true);
    expect(ta.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is still mounted and usable when the composer is read-only', async () => {
    const { container } = render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    expect(container.querySelector('.input-area--off')).not.toBeNull();
    const trigger = screen.getByTestId('ss-trigger') as HTMLButtonElement;
    expect(trigger.disabled).toBe(false);
    await fireEvent.click(trigger);
    expect(await screen.findByTestId('ss-panel')).toBeTruthy();
  });

  it('is not mounted on a chat surface that has no session list (the onboarding chat)', () => {
    render(ChatPanel, baseProps({ showSessionSwitcher: false }));
    expect(screen.queryByTestId('ss-trigger')).toBeNull();
    expect(screen.queryByTestId('ss-new-line')).toBeNull();
  });

  it('is off unless a surface turns it on', () => {
    const { showSessionSwitcher: _omit, ...withoutIt } = baseProps();
    render(ChatPanel, withoutIt);
    expect(screen.queryByTestId('ss-trigger')).toBeNull();
  });

  it('the gate is the explicit prop, and the deleted onSessionSwitch prop is gone (#905c)', () => {
    const src = readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
    expect(src).not.toMatch(/onSessionSwitch/);
    expect(src).toMatch(/\{#if showSessionSwitcher\}/);
  });

  it('the real chat turns it on and the onboarding chat does not (source scan)', () => {
    const sidebar = readFileSync(resolve(__dirname, 'ChatSidebar.svelte'), 'utf8');
    const workshop = readFileSync(resolve(__dirname, 'WorkshopReview.svelte'), 'utf8');
    expect(sidebar).toMatch(/showSessionSwitcher/);
    expect(workshop).not.toMatch(/showSessionSwitcher/);
  });
});

describe('the temporary fold button (removed later by #925)', () => {
  it('shows whenever the chat can be folded, on every page, and folds on click', async () => {
    const onClose = vi.fn();
    render(ChatPanel, baseProps({ onClose }));
    const btn = screen.getByRole('button', { name: 'Fold the chat' });
    await fireEvent.click(btn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is absent when there is nothing to fold', () => {
    render(ChatPanel, baseProps());
    expect(screen.queryByRole('button', { name: 'Fold the chat' })).toBeNull();
  });

  it('is the only fold control, on a project page and on a Home session alike (#905c)', () => {
    for (const projectId of ['proj-9', '__global__', undefined]) {
      const { unmount } = render(ChatPanel, baseProps({ onClose: vi.fn(), projectId }));
      expect(screen.getAllByRole('button', { name: /fold/i })).toHaveLength(1);
      unmount();
    }
  });

  it('carries a code comment naming #925', () => {
    const src = readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
    const at = src.indexOf('Fold the chat');
    expect(at).toBeGreaterThan(0);
    expect(src.slice(Math.max(0, at - 700), at)).toContain('#925');
  });
});

describe('Start new session from the read-only notice', () => {
  it('creates through createSessionInGroup in Home for the global surface, with the default agent', async () => {
    render(ChatPanel, baseProps({ projectId: undefined, readOnlyState: { reason: 'agent', agent } }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    await waitFor(() => expect(createSessionInGroup).toHaveBeenCalledTimes(1));
    expect(createSessionInGroup).toHaveBeenCalledWith('workspace', 'ag-default');
  });

  it('creates in the surface\'s own project otherwise', async () => {
    render(ChatPanel, baseProps({ projectId: 'proj-9', readOnlyState: { reason: 'agent', agent } }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    await waitFor(() => expect(createSessionInGroup).toHaveBeenCalledWith('proj-9', 'ag-default'));
  });

  it('a failed create is logged, not swallowed', async () => {
    vi.mocked(createSessionInGroup).mockRejectedValueOnce(new Error('nope'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    await waitFor(() => expect(err).toHaveBeenCalled());
    err.mockRestore();
  });

  it('a failed create shows the user the same plain error the switcher shows', async () => {
    vi.mocked(createSessionInGroup).mockRejectedValueOnce(new Error('nope'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    await fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    await waitFor(() => expect(screen.getByText('Could not start a new session.')).toBeTruthy());
    err.mockRestore();
  });

  it('shows the same plain error when no agent exists to start one', async () => {
    const api = await import('$lib/api');
    render(ChatPanel, baseProps({ readOnlyState: { reason: 'agent', agent } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start new session' })).toBeTruthy());
    vi.mocked(api.getAgents).mockReset();
    vi.mocked(api.getAgents).mockResolvedValue([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Start new session' }));
    await waitFor(() => expect(screen.getByText('No agent is available to start a session.')).toBeTruthy());
  });
});

describe('the composer row measures its own fit', () => {
  it('carries a compaction level for the CSS to key off, starting at 0 (nothing shrunk)', async () => {
    const { container } = render(ChatPanel, baseProps());
    const row = container.querySelector('[data-testid="composer-row"]') as HTMLElement;
    await waitFor(() => expect(row.getAttribute('data-compact')).toBe('0'));
  });
});
