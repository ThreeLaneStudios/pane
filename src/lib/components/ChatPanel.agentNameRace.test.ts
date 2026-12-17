/**
 * ChatPanel.agentNameRace.test.ts — #2604 (session-open agent-name fallback race)
 *
 * Pins the fix documented in
 * docs/audits/2026-08-23-2604-agent-name-fallback-audit.md: on the first
 * message sent immediately after a chat session opens, the agent roster
 * (`getAgents()`, async) can still be loading when the first token renders.
 * A false "no bound agent" there rendered the literal 'Pane' for the first
 * stream token.
 *
 * ChatPanel tells "still loading" (the neutral `chat-sender--loading`
 * treatment) from "genuinely no bound agent" (the literal 'Pane', ADR-0059
 * D5) with the `agentsLoadedProp` flag, and takes the name from
 * `boundAgentNameProp`. Since #905c ChatSidebar resolves both for every page
 * (the old session header, which used to do it on project pages, is gone), so
 * these cases drive the two props through the same states the roster fetch
 * goes through: not loaded, then loaded with a name, or loaded with none. The
 * real fetch timing, end to end through ChatSidebar, is pinned by
 * `ChatSidebar.homeAgentNameRace.test.ts`.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';
import type { ChatMessage } from '$lib/types';

// ─── Global polyfills (mirrors ChatPanel.test.ts) ──────────────────────────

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

vi.mock('$lib/api', () => ({
  getAgents: vi.fn(),
  listRuntimeConnections: vi.fn().mockResolvedValue([
    { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'openrouter', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'anthropic', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'ollama', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
  ]),
}));

function liveStreamingMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-streaming-1',
    thread_id: 'sess-race-1',
    role: 'assistant',
    content: '',
    created_at: new Date().toISOString(),
    tool_calls: null,
    tool_results: null,
    ...overrides,
  } as ChatMessage;
}

function baseProps(overrides: Record<string, any> = {}) {
  return {
    messages: [] as ChatMessage[],
    onSendMessage: vi.fn(),
    projectId: 'project-test',
    ...overrides,
  };
}

describe('ChatPanel — #2604 first-message-after-session-open agent name race', () => {
  it('bound session: does NOT render "Pane" while the roster is loading, renders the bound agent name once it has loaded', async () => {
    const message = liveStreamingMessage({ thread_id: 'sess-oc-race' });
    const { container, rerender } = render(ChatPanel, {
      ...baseProps(),
      messages: [message],
      streamingMessageId: message.id,
      streamingContent: '',
      boundAgentNameProp: null,
      agentsLoadedProp: false,
    });

    // While the roster is still loading, the sender label must NOT be the
    // literal 'Pane': it shows the neutral loading treatment instead.
    await waitFor(() => expect(container.querySelector('.chat-sender')).not.toBeNull());
    const senderDuringLoad = container.querySelector('.chat-sender');
    expect(senderDuringLoad?.textContent).not.toBe('Pane');
    expect(senderDuringLoad?.classList.contains('chat-sender--loading')).toBe(true);

    // The roster lands, including the bound agent.
    await rerender({ boundAgentNameProp: 'Nova', agentsLoadedProp: true });

    await waitFor(() => expect(container.querySelector('.chat-sender')?.textContent).toBe('Nova'));
    expect(container.querySelector('.chat-sender')?.classList.contains('chat-sender--loading')).toBe(false);
  });

  it('a second bound session (another runtime): same loading, then the name, never "Pane" in between', async () => {
    const message = liveStreamingMessage({ id: 'msg-streaming-or-1', thread_id: 'sess-or-race' });
    const { container, rerender } = render(ChatPanel, {
      ...baseProps(),
      messages: [message],
      streamingMessageId: message.id,
      streamingContent: '',
      boundAgentNameProp: null,
      agentsLoadedProp: false,
    });

    await waitFor(() => expect(container.querySelector('.chat-sender')).not.toBeNull());
    expect(container.querySelector('.chat-sender')?.textContent).not.toBe('Pane');
    expect(container.querySelector('.chat-sender')?.classList.contains('chat-sender--loading')).toBe(true);

    await rerender({ boundAgentNameProp: 'Research', agentsLoadedProp: true });

    await waitFor(() => expect(container.querySelector('.chat-sender')?.textContent).toBe('Research'));
    expect(container.querySelector('.chat-sender')?.classList.contains('chat-sender--loading')).toBe(false);
  });

  it('genuinely unbound session: falls back to "Pane" only AFTER the agent roster has loaded, never before', async () => {
    const message = liveStreamingMessage({ id: 'msg-streaming-unbound-1', thread_id: 'sess-unbound-race' });
    const { container, rerender } = render(ChatPanel, {
      ...baseProps(),
      messages: [message],
      streamingMessageId: message.id,
      streamingContent: '',
      boundAgentNameProp: null,
      agentsLoadedProp: false,
    });

    // During the load window, still NOT 'Pane' even though the session has no
    // bound agent: the roster has not loaded, so that is not yet known.
    await waitFor(() => expect(container.querySelector('.chat-sender')).not.toBeNull());
    expect(container.querySelector('.chat-sender')?.textContent).not.toBe('Pane');

    // The roster loaded and found no bound agent: NOW 'Pane' is the genuine
    // ADR-0059 D5 fallback.
    await rerender({ boundAgentNameProp: null, agentsLoadedProp: true });

    await waitFor(() => expect(container.querySelector('.chat-sender')?.textContent).toBe('Pane'));
  });
});
