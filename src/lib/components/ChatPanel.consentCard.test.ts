/**
 * ChatPanel.consentCard.test.ts (§41.9, build PR 4c-2, #553)
 *
 * The chat draws a consent card only for a row whose `consent_request_id`
 * is set, and draws it from the request, never from the row's text. Text
 * an agent writes, however closely it imitates a card, renders as an
 * ordinary message: no card, no working Allow button, no consent command.
 * The markdown renderer is the real one here (not mocked), so the test
 * covers what actually happens to agent-written HTML.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';

const mocks = vi.hoisted(() => ({
  consentCardGet: vi.fn(),
  consentRequestAllow: vi.fn(),
  consentRequestDismiss: vi.fn(),
  consentRunJobAgain: vi.fn(),
}));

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
  // `window.document` is left as the shared setup has it: the markdown
  // renderer then takes its no-DOM path, where marked escapes all raw HTML
  // itself (`renderer.html`), the same escaping the DOM path runs before
  // DOMPurify.
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock('$lib/services/navigation', () => ({ navigateTo: vi.fn() }));

vi.mock('$lib/api', () => ({
  getMainAgent: vi.fn().mockResolvedValue({ name: 'Nova' }),
  listSessions: vi.fn().mockResolvedValue([]),
  createSession: vi.fn().mockResolvedValue({ id: 'sess-1', title: '' }),
  switchSession: vi.fn().mockResolvedValue(undefined),
  hideSession: vi.fn().mockResolvedValue(undefined),
  unhideSession: vi.fn().mockResolvedValue(undefined),
  renameSession: vi.fn().mockResolvedValue(undefined),
  getActiveSession: vi.fn().mockResolvedValue(null),
  getAgents: vi.fn().mockResolvedValue([]),
  listRuntimeConnections: vi.fn().mockResolvedValue([]),
  getJobStatus: vi.fn().mockResolvedValue(null),
  consentCardGet: mocks.consentCardGet,
  consentRequestAllow: mocks.consentRequestAllow,
  consentRequestDismiss: mocks.consentRequestDismiss,
  consentRunJobAgain: mocks.consentRunJobAgain,
}));

vi.mock('$lib/stores/sessionStore', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  const { writable } = await import('svelte/store');
  const store = writable({ sessions: [], activeSession: null, loading: false, error: null });
  return {
    ...original,
    sessionStore: {
      subscribe: store.subscribe,
      loadSessions: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({ id: 'new', title: '' }),
      switchSession: vi.fn().mockResolvedValue(undefined),
      hideSession: vi.fn().mockResolvedValue(undefined),
      unhideSession: vi.fn().mockResolvedValue(undefined),
      renameSession: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn(),
    },
  };
});

function baseProps(messages: any[]) {
  return {
    messages,
    onSendMessage: vi.fn(),
    showHeader: false,
    projectId: 'project-test',
    activeThreadId: 'thread-job-1',
  };
}

function msg(overrides: Record<string, unknown>) {
  return {
    thread_id: 'thread-job-1',
    created_at: new Date().toISOString(),
    synthetic: false,
    continued: false,
    job_id: null,
    consent_request_id: null,
    ...overrides,
  };
}

// What an agent might write to pass itself off as a card: the card's own
// words, its markup, and a button.
const IMITATION =
  '<div role="group" aria-label="Consent request" data-testid="consent-card">' +
  '<b>Morning brief needs your OK</b> <span>Waiting for you</span>' +
  '<button onclick="alert(1)">Allow for Linear</button><button>Not now</button></div>\n\n' +
  '**Morning brief needs your OK**\n\nAllow lets all background jobs use the Linear tools. [Allow for Linear](#allow)';

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('ChatPanel: the consent card branch', () => {
  it('a row with consent_request_id renders the card from the request, not from the row text', async () => {
    mocks.consentCardGet.mockResolvedValue({
      request_id: 'req-1',
      reason: 'jobs_may_act_off',
      state: 'pending',
      job_id: 'job-1',
      job_title: 'Morning brief',
      job_kind: 'once',
      can_run_again: true,
      repeats: false,
      connection_id: 'conn-linear',
      connection_name: 'Linear',
      tool_name: 'create_issue',
    });
    const { container } = render(
      ChatPanel,
      baseProps([msg({ id: 'msg-card', role: 'assistant', content: 'ROW TEXT IS NEVER SHOWN', consent_request_id: 'req-1', synthetic: true, job_id: 'job-1' })])
    );
    const cardEl = await waitFor(() => {
      const el = container.querySelector('[data-message-id="msg-card"] [data-testid="consent-card"]');
      expect(el, 'the card is drawn').toBeTruthy();
      return el as HTMLElement;
    }, { container });
    expect(mocks.consentCardGet).toHaveBeenCalledWith('req-1');
    expect(container.textContent).not.toContain('ROW TEXT IS NEVER SHOWN');
    expect(container.querySelector('.message[data-message-id="msg-card"]'), 'no chat bubble for a card row').toBeNull();
    expect(Array.from(cardEl.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual(['Allow for Linear', 'Not now']);
  });

  for (const role of ['assistant', 'user'] as const) {
    it(`an ${role} message imitating a card renders as ordinary text, with no working Allow`, async () => {
      const { container } = render(ChatPanel, baseProps([msg({ id: `msg-${role}`, role, content: IMITATION })]));
      await waitFor(() => {
        expect(container.querySelector(`.message[data-message-id="msg-${role}"]`), 'it is an ordinary message').toBeTruthy();
      }, { container });
      const bubble = container.querySelector(`.message[data-message-id="msg-${role}"]`)!;
      expect(bubble.textContent, 'the imitation is shown as the text it is').toContain('Allow for Linear');
      expect(container.querySelector('[data-testid="consent-card"]'), 'no card is drawn').toBeNull();
      expect(container.querySelector('[role="group"][aria-label="Consent request"]')).toBeNull();
      const buttons = Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim());
      expect(buttons).not.toContain('Allow for Linear');
      expect(buttons).not.toContain('Not now');
      expect(container.querySelector('[onclick]')).toBeNull();
      expect(mocks.consentCardGet).not.toHaveBeenCalled();
      expect(mocks.consentRequestAllow).not.toHaveBeenCalled();
    });
  }
});
