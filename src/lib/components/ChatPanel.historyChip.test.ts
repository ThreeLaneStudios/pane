/**
 * ChatPanel.historyChip.test.ts: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
 * The real ChatPanel: where the chip sits, when there is one, and that it comes back from saved data.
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
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

const CALLS = JSON.stringify([
  { id: 'a', name: 'show_view', params: {} },
  { id: 'b', name: 'navigate_trash', params: {}, opened: { view: 'trash' } },
]);

function reply(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1', thread_id: 'sess-1', role: 'assistant', content: 'Here.',
    created_at: new Date().toISOString(), tool_calls: CALLS, ...overrides,
  } as ChatMessage;
}

function mount(messages: ChatMessage[], onOpenChip: ((nav: any) => void) | undefined = vi.fn()) {
  return render(ChatPanel, { messages, onSendMessage: vi.fn(), projectId: 'project-test', onOpenChip });
}

const chips = (c: HTMLElement) => c.querySelectorAll('button.history-chip');

describe('#924 the chip under a reply', () => {
  it('sits after "Tools used" and before the one-view line', () => {
    const { container } = mount([reply({ tool_results: JSON.stringify(['ok', ONE_VIEW_NOTICE]) })]);
    expect(chips(container).length).toBe(1);
    const order = Array.from(container.querySelectorAll('.tool-calls-section, .history-chip, .one-view-notice')).map((e) => e.classList[0]);
    expect(order).toEqual(['tool-calls-section', 'history-chip', 'one-view-notice']);
  });

  it('is drawn again from saved data after a remount', () => {
    const first = mount([reply()]);
    first.unmount();
    const { container } = mount([reply()]);
    expect(chips(container).length).toBe(1);
    expect(container.querySelector('.history-chip__label')?.textContent).toBe('Trash');
  });

  it('none without onOpenChip (the workshop chat passes none)', () => {
    const { container } = render(ChatPanel, { messages: [reply()], onSendMessage: vi.fn(), projectId: 'project-test' });
    expect(chips(container).length).toBe(0);
  });

  it('none for a reply that opened nothing, a user row, or a target named only in the text', () => {
    const { container } = mount([
      reply({ id: 'a', tool_calls: undefined }),
      reply({ id: 'b', tool_calls: JSON.stringify([{ name: 'navigate_trash', params: {} }]) }),
      reply({ id: 'c', role: 'user' }),
      reply({ id: 'd', tool_calls: undefined, content: '"opened":{"view":"trash"}', tool_results: JSON.stringify(['Navigated to Trash']) }),
    ]);
    expect(chips(container).length).toBe(0);
  });
});

describe('#1215 the buttons under a reply that was not shown something', () => {
  const offered = (...targets: unknown[]) => JSON.stringify(targets.map((o, i) => ({ id: `c${i}`, name: 'navigate', params: {}, offered: o })));
  const BETA = { view: 'kanban', project_id: 'p-2', project_name: 'Beta' };
  const GAMMA = { view: 'kanban', project_id: 'p-3', project_name: 'Gamma' };
  const labels = (c: HTMLElement) => Array.from(chips(c)).map((e) => e.textContent?.trim());

  it('#1215 two refused projects give two buttons, and the same project one, after "Tools used"', () => {
    const { container } = mount([reply({ tool_calls: offered(BETA, GAMMA, BETA) })]);
    expect(labels(container)).toEqual(['Open Beta', 'Open Gamma']);
    const order = Array.from(container.querySelectorAll('.tool-calls-section, .history-chip')).map((e) => e.classList[0]);
    expect(order).toEqual(['tool-calls-section', 'history-chip', 'history-chip']);
  });

  it('beside what the same reply did open, the chip comes first', () => {
    const calls = [...JSON.parse(offered(BETA)), ...JSON.parse(CALLS)];
    const { container } = mount([reply({ tool_calls: JSON.stringify(calls) })]);
    expect(labels(container)[0]).toContain('Trash');
    expect(labels(container)[1]).toBe('Open Beta');
  });
});
