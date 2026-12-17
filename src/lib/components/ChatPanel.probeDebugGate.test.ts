/**
 * ChatPanel.probeDebugGate.test.ts — #2682 (gate [2604-PROBE] console
 * markers behind a debug flag)
 *
 * Root problem: the `[2604-PROBE]` diagnostic markers added by #2604 (see
 * ChatPanel.agentNameRace.test.ts / docs/audits/2026-08-23-2604-agent-name-
 * fallback-audit.md) were shipped as unconditional `console.log` calls —
 * useful for the live repro at the time, but left permanently polluting
 * production console output on every session's first stream token.
 *
 * Fix: the call site (`ChatPanel.svelte`'s `resolveSenderName` first-token
 * probe) is gated behind the SAME `pane-debug` localStorage flag already used
 * elsewhere in the codebase (`ChatSidebar.svelte`, `Editor.svelte`,
 * `KanbanBoard.svelte`, `NoteList.svelte`, `Sidebar.svelte`,
 * `CanvasRenderer.svelte`, `NotesBrowser.svelte`, `noteService.ts`) — no new
 * flag mechanism invented.
 *
 * #905c: the two other ChatPanel-side sites lived in the deleted
 * `SessionDropdownHeader` (the suppressed-null-emission and the
 * agentsLoaded=true probes). They are gone with it, so only the first-token
 * probe is driven here. The ChatSidebar site is pinned by
 * `ChatSidebar.probeDebugGate.test.ts`.
 *
 * These tests render a streaming message so the first-token probe fires, then
 * assert on `console.log` calls filtered to the `[2604-PROBE]` prefix — never
 * on the underlying resolution logic itself.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';
import type { ChatMessage } from '$lib/types';

// ─── Global polyfills (mirrors ChatPanel.agentNameRace.test.ts) ───────────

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

// Live-streamed placeholder: exactly what ChatSidebar.svelte creates on
// session open — no agent_name/agent_id at all, being actively streamed.
// This is the shape that drives ChatPanel's first-token probe call site.
function liveStreamingMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-streaming-probe-1',
    thread_id: 'sess-probe-gate-1',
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

/**
 * Renders ChatPanel with a live-streamed message and no agent_name, which is
 * what drives the first-token probe, then lets the roster land.
 */
async function renderAndDriveProbeSites() {
  const message = liveStreamingMessage({ thread_id: 'sess-probe-gate-1' });

  const { container, rerender } = render(ChatPanel, {
    ...baseProps(),
    messages: [message],
    streamingMessageId: message.id,
    streamingContent: '',
    boundAgentNameProp: null,
    agentsLoadedProp: false,
  });

  await waitFor(() => {
    expect(container.querySelector('.chat-sender')).not.toBeNull();
  });

  await rerender({ boundAgentNameProp: 'Nova', agentsLoadedProp: true });

  await waitFor(() => {
    expect(container.querySelector('.chat-sender')?.textContent).toBe('Nova');
  });

  return container;
}

function probeLogCalls(spy: ReturnType<typeof vi.spyOn>): unknown[][] {
  return spy.mock.calls.filter(call => typeof call[0] === 'string' && call[0].startsWith('[2604-PROBE]'));
}

afterEach(() => {
  localStorage.removeItem('pane-debug');
});

describe('#2682 — [2604-PROBE] console markers gated behind pane-debug flag', () => {
  it('markers ABSENT by default: no [2604-PROBE] console.log calls without the flag set', async () => {
    localStorage.removeItem('pane-debug');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await renderAndDriveProbeSites();
      expect(probeLogCalls(logSpy)).toHaveLength(0);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('markers PRESENT with the flag enabled: the ChatPanel first-token probe fires its [2604-PROBE] console.log call', async () => {
    localStorage.setItem('pane-debug', '1');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await renderAndDriveProbeSites();

      const calls = probeLogCalls(logSpy);
      expect(calls.length).toBeGreaterThan(0);

      const messages = calls.map(call => call[0] as string);
      expect(messages).toContain('[2604-PROBE] first-token render for message');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('flag value other than "1" (e.g. unset after being toggled off) keeps markers absent', async () => {
    localStorage.setItem('pane-debug', '0');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await renderAndDriveProbeSites();
      expect(probeLogCalls(logSpy)).toHaveLength(0);
    } finally {
      logSpy.mockRestore();
    }
  });
});
