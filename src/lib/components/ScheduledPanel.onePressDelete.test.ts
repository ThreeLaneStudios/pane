/**
 * ScheduledPanel.onePressDelete.test.ts (#938, Part 2): one press of Yes on
 * a Done row sends one `delete_archived_job_command`. The real panel and the
 * real api layer run; only the Tauri `invoke` is mocked, and the calls are
 * counted by command name.
 *
 * Measured on main before this file was added: one press counts 1. So this
 * is a regression guard, not a red test. No fix is made for it (#938 ruling 4).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';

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

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('$lib/services/navigation', () => ({ navigateTo: vi.fn() }));
vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: writable(null) };
});

const DONE_ROW = {
  id: 'job-done-1', title: 'A finished once-job', kind: 'once', agent: 'Agent A', project: 'Home', project_id: 'workspace',
  next_run_at: null, status: 'done', missed_count: 0, started_at: new Date().toISOString(),
  finished_at: new Date().toISOString(), last_error: null, session_id: 'session-done-1',
};
const count = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd).length;

beforeEach(() => {
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === 'list_scheduled_jobs') return [DONE_ROW];
    if (cmd === 'get_agents') return [];
    return null;
  });
});

describe('ScheduledPanel: one press of Delete on the Done tab (#938)', () => {
  it('sends delete_archived_job_command once for one press of Yes', async () => {
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(count('list_scheduled_jobs')).toBeGreaterThan(0));
    await fireEvent.click(await waitFor(() => utils.getByText('Done').closest('span')!));
    await fireEvent.click(await waitFor(() => utils.getByTestId('delete-btn')));
    await fireEvent.click(await waitFor(() => utils.getByTitle('Confirm delete')));
    await waitFor(() => expect(count('delete_archived_job_command')).toBeGreaterThan(0));
    await waitFor(() => expect(utils.queryByTitle('Confirm delete')).toBeNull());
    expect(count('delete_archived_job_command')).toBe(1);
  });
});
