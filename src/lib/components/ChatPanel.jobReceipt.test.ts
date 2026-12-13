/** ChatPanel.jobReceipt.test.ts: #810 PR 2. Same harness as ChatPanel.consentReceipt.test.ts. */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';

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

const { listenMock, listenersByEvent } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  listenersByEvent: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

const { getJobStatusMock, getJobReceiptsMock } = vi.hoisted(() => ({ getJobStatusMock: vi.fn(), getJobReceiptsMock: vi.fn() }));
vi.mock('$lib/api', () => ({
  getMainAgent: vi.fn().mockResolvedValue({ name: 'Pane' }),
  listSessions: vi.fn().mockResolvedValue([]),
  createSession: vi.fn().mockResolvedValue({ id: 'sess-1', title: '' }),
  switchSession: vi.fn().mockResolvedValue(undefined),
  hideSession: vi.fn().mockResolvedValue(undefined),
  unhideSession: vi.fn().mockResolvedValue(undefined),
  renameSession: vi.fn().mockResolvedValue(undefined),
  getActiveSession: vi.fn().mockResolvedValue(null),
  getAgents: vi.fn().mockResolvedValue([]),
  listRuntimeConnections: vi.fn().mockResolvedValue([
    { runtime_type: 'openclaw', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'openrouter', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'anthropic', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
    { runtime_type: 'ollama', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] },
  ]),
  getJobStatus: getJobStatusMock,
  getJobReceipts: getJobReceiptsMock,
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
      __set: store.set,
    },
    sortSessions: original.sortSessions,
    shouldShowFilter: (count: number) => count >= 8,
    getSessionDisplayTitle: (s: any) => s.title || 'Session',
    EMPTY_STATE_SINGLE: { headline: 'Just this one so far', body: '' },
    filterSessions: (sessions: any[]) => ({
      visible: sessions.filter((s: any) => s.hidden_at === null),
      hidden: sessions.filter((s: any) => s.hidden_at !== null),
    }),
  };
});

const T = 'thread-open-1';
const row = (id: string, jobId: string, reply: string) => ({
  id, thread_id: T, role: 'assistant' as const, content: `**Agent** (job ${jobId}) reported:\n\n${reply}`,
  created_at: '2026-12-10T12:00:00.000Z', job_id: jobId, model: 'm', synthetic: false,
});
const chip = { id: 'chip-1', thread_id: T, role: 'assistant' as const, content: 'Scheduled: Morning brief', created_at: '2026-12-10T11:00:00.000Z', job_id: 'job-1', synthetic: false };
const receipt = (over: Record<string, unknown> = {}) => ({
  message_id: 'rep-1', job_run_id: 'run-1', job_run_outcome: 'finished', job_id: 'job-1', job_exists: true, job_name: 'Morning brief',
  job_session_id: 'sess-job', anchor_message_id: 'own-1', anchor_exists: true, needs_ok: false, ...over,
});
const FAILED_JOB = { status: 'failed', started_at: null, finished_at: null, last_error: null };
const REPLY = 'Found three notes. The long full reply goes on and on.';

beforeEach(() => {
  listenMock.mockReset();
  getJobStatusMock.mockReset().mockResolvedValue(FAILED_JOB);
  getJobReceiptsMock.mockReset();
  listenersByEvent.clear();
  listenMock.mockImplementation(async (name: string, handler: (event: { payload: unknown }) => void) => {
    listenersByEvent.set(name, handler);
    return () => listenersByEvent.delete(name);
  });
});

const props = (messages: unknown[]) => ({ messages, onSendMessage: vi.fn(), showHeader: false, projectId: 'project-test', activeThreadId: T }) as any;
const chipText = (c: HTMLElement) => c.querySelector('[data-job-id="job-1"] .schedule-chip-text')?.textContent ?? '';

describe('ChatPanel: the job receipt (#810 PR 2)', () => {
  it('draws a receipt for a row that has one, a plain bubble for an old row, and drops the chip word', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt()]);
    const { container } = render(ChatPanel, props([chip, row('rep-1', 'job-1', REPLY), row('old-1', 'job-old', 'Old full reply.')]));
    await waitFor(() => expect(container.querySelector('.job-receipt[data-message-id="rep-1"]')).not.toBeNull());
    expect(container.querySelector('.message[data-message-id="rep-1"]')).toBeNull();
    expect(container.textContent).not.toContain('long full reply');
    expect(container.querySelector('.message[data-message-id="old-1"]')?.textContent).toContain('Old full reply.');
    expect(container.querySelector('.job-receipt[data-message-id="old-1"]')).toBeNull();
    await waitFor(() => expect(chipText(container)).toBe('Scheduled: Morning brief'));
  });

  it('keeps the failed word on a chip whose job has no receipt', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt({ job_id: 'job-other' })]);
    const { container } = render(ChatPanel, props([chip, row('rep-1', 'job-other', REPLY)]));
    await waitFor(() => expect(container.querySelector('.job-receipt')).not.toBeNull());
    await waitFor(() => expect(chipText(container)).toContain('failed'));
  });

  it('still offers Open session for an unsettled run whose anchor is not found', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt({ job_run_outcome: 'failed', anchor_exists: false, anchor_message_id: 'job-run-run-1' })]);
    const { findByRole } = render(ChatPanel, props([row('rep-1', 'job-1', 'This run failed.')]));
    expect(await findByRole('button', { name: 'Open session' })).toBeTruthy();
  });

  it('falls back quietly when the read fails, then draws the receipts after a later read succeeds', async () => {
    getJobReceiptsMock.mockRejectedValue('Pane couldn\'t load this job\'s result. Try again in a moment.');
    const { container, rerender } = render(ChatPanel, props([chip, row('rep-1', 'job-1', REPLY)]));
    await waitFor(() => expect(getJobReceiptsMock).toHaveBeenCalled());
    expect(container.querySelector('.message[data-message-id="rep-1"]')?.textContent).toContain('long full reply');
    expect(container.querySelector('.job-receipt')).toBeNull();
    expect(container.textContent).not.toMatch(/couldn't load|could not read|try again/i);
    await waitFor(() => expect(chipText(container)).toContain('failed'));

    getJobReceiptsMock.mockResolvedValue([receipt()]);
    await rerender(props([chip, row('rep-1', 'job-1', REPLY), row('rep-2', 'job-1', 'Later.')]));
    await waitFor(() => expect(container.querySelector('.job-receipt[data-message-id="rep-1"]')).not.toBeNull());
    expect(container.querySelector('.message[data-message-id="rep-1"]')).toBeNull();
  });

  it('re-reads the receipts on pane-consent-changed so needs your OK follows the run', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt({ needs_ok: true })]);
    const { container } = render(ChatPanel, props([row('rep-1', 'job-1', REPLY)]));
    await waitFor(() => expect(container.querySelector('.job-receipt')?.textContent).toContain('Needs your OK'));
    getJobReceiptsMock.mockResolvedValue([receipt({ needs_ok: false })]);
    listenersByEvent.get('pane-consent-changed')!({ payload: {} });
    await waitFor(() => expect(container.querySelector('.job-receipt')?.textContent).toContain('Finished'));
  });
});
