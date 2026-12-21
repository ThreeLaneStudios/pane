/**
 * ChatPanel.oneViewNotice.test.ts — #921 (Part of #799, §42.7)
 *
 * Mounts the real ChatPanel and proves the one-view line is drawn from saved
 * tool results: under the reply, once, with or without saved tool calls, and
 * again when the message is loaded back from saved data.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';
import { ONE_VIEW_NOTICE } from '$lib/utils/oneViewNotice';
import type { ChatMessage } from '$lib/types';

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

function reply(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    thread_id: 'sess-1',
    role: 'assistant',
    content: 'Here is the board.',
    created_at: new Date().toISOString(),
    ...overrides,
  } as ChatMessage;
}

function mount(message: ChatMessage) {
  return render(ChatPanel, { messages: [message], onSendMessage: vi.fn(), projectId: 'project-test' });
}

const TWO_CALLS = JSON.stringify([
  { name: 'show_view', arguments: { project_id: 'a' } },
  { name: 'show_due_today', arguments: {} },
]);

describe('#921 the one-view line under a reply', () => {
  it('the line shows under a reply with the refusal saved', () => {
    const { container } = mount(
      reply({ tool_calls: TWO_CALLS, tool_results: JSON.stringify(['✅ Showing kanban view', ONE_VIEW_NOTICE]) }),
    );
    const notes = container.querySelectorAll('.one-view-notice');
    expect(notes.length).toBe(1);
    expect(notes[0].textContent?.trim()).toBe(ONE_VIEW_NOTICE);
  });

  it('no line without it', () => {
    const { container } = mount(
      reply({ tool_calls: TWO_CALLS, tool_results: JSON.stringify(['✅ Showing kanban view', "ℹ️ Already opening 'A'."]) }),
    );
    expect(container.querySelector('.one-view-notice')).toBeNull();
    const { container: bare } = mount(reply());
    expect(bare.querySelector('.one-view-notice')).toBeNull();
  });

  it('one line even when two refusals are saved', () => {
    const { container } = mount(
      reply({ tool_calls: TWO_CALLS, tool_results: JSON.stringify([ONE_VIEW_NOTICE, ONE_VIEW_NOTICE]) }),
    );
    expect(container.querySelectorAll('.one-view-notice').length).toBe(1);
  });

  it('the notice reads results without a saved tool_calls', () => {
    const { container } = mount(reply({ tool_results: JSON.stringify([ONE_VIEW_NOTICE]) }));
    expect(container.querySelectorAll('.one-view-notice').length).toBe(1);
  });

  it('the line stays after the message is reloaded from saved data', () => {
    const saved = JSON.parse(
      JSON.stringify(reply({ tool_calls: TWO_CALLS, tool_results: JSON.stringify(['✅ Showing kanban view', ONE_VIEW_NOTICE]) })),
    );
    const { container } = mount(saved);
    expect(container.querySelectorAll('.one-view-notice').length).toBe(1);
  });

  it('a user message never draws the line', () => {
    const { container } = mount(reply({ role: 'user', tool_results: JSON.stringify([ONE_VIEW_NOTICE]) }));
    expect(container.querySelector('.one-view-notice')).toBeNull();
  });
});
