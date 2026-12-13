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
  win.addEventListener ??= globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  win.removeEventListener ??= globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  win.document ??= globalThis.document;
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
  getAgents: vi.fn().mockResolvedValue([]),
  listRuntimeConnections: vi.fn().mockResolvedValue([]),
  getJobStatus: getJobStatusMock,
  getJobReceipts: getJobReceiptsMock,
}));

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
    await waitFor(() => expect(container.querySelector('[data-job-id="job-1"]')?.getAttribute('data-job-status')).toBe('failed'));
    expect(chipText(container)).toBe('Scheduled: Morning brief');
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

  // #938: a streamed chunk replaces the message list with the same rows and a
  // changed streaming reply. The receipts are for the same report rows, so
  // nothing is read. Mutation (actually run): removed `untrack` from the
  // effect. Failure: each chunk sends `get_job_receipts`, and this reddens.
  it('does not re-read the receipts when a streamed chunk changes another message (#938)', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt()]);
    const stream = (text: string) => ({ id: 'stream-1', thread_id: T, role: 'assistant' as const, content: text, created_at: '2026-12-10T12:05:00.000Z', synthetic: false });
    const rows = (text: string) => [chip, row('rep-1', 'job-1', REPLY), stream(text)];
    const { container, rerender } = render(ChatPanel, props(rows('Hel')));
    await waitFor(() => expect(container.querySelector('.job-receipt[data-message-id="rep-1"]')).not.toBeNull());
    expect(getJobReceiptsMock).toHaveBeenCalledTimes(1);
    for (const text of ['Hello', 'Hello th', 'Hello there, here is']) {
      await rerender(props(rows(text)));
      await waitFor(() => expect(container.textContent).toContain(text));
    }
    expect(getJobReceiptsMock).toHaveBeenCalledTimes(1);
  });

  it('still re-reads when the set of report rows changes (#938)', async () => {
    getJobReceiptsMock.mockResolvedValue([receipt()]);
    const { container, rerender } = render(ChatPanel, props([chip, row('rep-1', 'job-1', REPLY)]));
    await waitFor(() => expect(container.querySelector('.job-receipt[data-message-id="rep-1"]')).not.toBeNull());
    expect(getJobReceiptsMock).toHaveBeenCalledTimes(1);
    await rerender(props([chip, row('rep-1', 'job-1', REPLY), row('rep-2', 'job-1', 'Later.')]));
    await waitFor(() => expect(getJobReceiptsMock).toHaveBeenCalledTimes(2));
  });
});
