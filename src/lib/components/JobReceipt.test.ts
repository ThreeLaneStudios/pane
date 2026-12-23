/** #810 PR 2: the receipt row. Pane draws it from the fields, as text. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JobReceipt from './JobReceipt.svelte';
import { receiptAnchor } from '$lib/jobReceipt';
import type { JobReceiptFields } from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId } from '$lib/stores/app';

const { switchSessionMock, navigateToMock, setViewingSessionMock } = vi.hoisted(() => ({ switchSessionMock: vi.fn(), navigateToMock: vi.fn(), setViewingSessionMock: vi.fn() }));
vi.mock('$lib/api', () => ({
  switchSession: switchSessionMock,
  getActiveSession: vi.fn(),
  setViewingSession: setViewingSessionMock,
  getChatMessages: vi.fn().mockResolvedValue([]),
}));
// #904: the real module with only `navigateTo` replaced, so the helpers
// `openSessionInChat` shares with it are real.
vi.mock('$lib/services/navigation', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  navigateTo: navigateToMock,
}));
vi.mock('$lib/stores/sessionStore', () => ({ sessionStore: { setActiveSessionFromSwitch: vi.fn() } }));

const base: JobReceiptFields = {
  message_id: 'm1', job_run_id: 'run-1', job_run_outcome: 'finished', job_id: 'job-1', job_exists: true,
  job_name: 'Morning brief', job_session_id: 'sess-job', anchor_message_id: 'own-1', anchor_exists: true, needs_ok: false, blocked: false,
};
const HEADER = '**Agent** (job job-1) reported:\n\n';
const draw = (fields: Partial<JobReceiptFields>, content = HEADER + 'Found three notes. Extra.') =>
  render(JobReceipt, { fields: { ...base, ...fields }, content, timeText: '9:00 AM' });

beforeEach(() => {
  switchSessionMock.mockReset().mockResolvedValue({ id: 'sess-job', project_id: 'workspace' });
  navigateToMock.mockReset().mockResolvedValue(undefined);
  setViewingSessionMock.mockReset().mockResolvedValue(undefined);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'proj-q' } as any });
  receiptAnchor.set(null);
});

describe('JobReceipt', () => {
  it('receipt_row_never_renders_as_html', () => {
    const { container } = draw({}, HEADER + '<img src=x onerror="window.__pwned=1"> done.');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="window.__pwned=1"> done.');
  });

  it('shows the name, the outcome word, the line, and the time for a finished run', () => {
    const { container } = draw({});
    expect(container.textContent).toContain('Morning brief');
    expect(container.textContent).toContain('Finished');
    expect(container.textContent).toContain('Found three notes.');
    expect(container.textContent).not.toContain('Extra');
    expect(container.textContent).not.toContain('job-1');
    expect(container.textContent).not.toContain('Agent');
    expect(container.textContent).toContain('9:00 AM');
  });

  it('receipt_failed_shows_run_failed_line_and_open_session', () => {
    const { container, queryByRole } = draw({ job_run_outcome: 'failed' }, HEADER + 'provider error - see transcript');
    expect(container.textContent).toContain('This run failed. Open the session to see why.');
    expect(container.textContent).not.toContain('provider error');
    expect(queryByRole('button', { name: 'Open session' })).not.toBeNull();
  });

  it('receipt_failed_and_needs_ok_shows_needs_your_ok_and_no_line', () => {
    const { container } = draw({ job_run_outcome: 'failed', needs_ok: true }, HEADER + 'provider error');
    expect(container.textContent).toContain('Needs your OK');
    expect(container.querySelector('.job-receipt-line')).toBeNull();
    expect(container.textContent).not.toContain('This run failed');
  });

  it('receipt_could_not_start_shows_fixed_line_and_no_open_session', () => {
    const { container, queryByRole } = draw({ job_run_outcome: 'could_not_start', anchor_exists: false, anchor_message_id: 'job-run-run-1' }, 'Pane could not start this job, so it did not run.');
    expect(container.textContent).toContain('Pane could not start this job, so it did not run.');
    expect(queryByRole('button', { name: 'Open session' })).toBeNull();
  });

  it('receipt_deleted_job_shows_a_deleted_job_and_no_open_session', () => {
    const { container, queryByRole } = draw({ job_exists: false, job_name: null, job_session_id: null });
    expect(container.querySelector('.job-receipt-name')?.textContent).toBe('A deleted job');
    expect(queryByRole('button', { name: 'Open session' })).toBeNull();
  });

  it('shows "Needs your OK" in place of the outcome, with no line', () => {
    const { container } = draw({ needs_ok: true });
    expect(container.textContent).toContain('Needs your OK');
    expect(container.textContent).not.toContain('Finished');
    expect(container.textContent).not.toContain('Found three notes');
  });

  /// #1219. Mutation: pass only `needs_ok` on, and this reddens.
  it('shows "Blocked" in place of the outcome, with no line, and keeps Open session', () => {
    for (const job_run_outcome of ['finished', 'failed'] as const) {
      const { container, queryByRole, unmount } = draw({ blocked: true, job_run_outcome });
      expect(container.querySelector('.job-receipt-status')?.textContent, job_run_outcome).toBe('Blocked');
      expect(container.querySelector('.job-receipt-line'), job_run_outcome).toBeNull();
      expect(queryByRole('button', { name: 'Open session' }), job_run_outcome).not.toBeNull();
      unmount();
    }
  });

  it('Open session switches to the job session and records the anchor; an unsettled run opens at the end', async () => {
    const { getByRole, unmount } = draw({});
    await fireEvent.click(getByRole('button', { name: 'Open session' }));
    // #904 (§42.12): the chat switches to the job session; the Desk stays.
    await vi.waitFor(() => expect(setViewingSessionMock).toHaveBeenCalledWith('sess-job'));
    expect(get(activeChatThreadId)).toBe('sess-job');
    expect(navigateToMock).not.toHaveBeenCalled();
    expect(switchSessionMock).toHaveBeenCalledWith('sess-job');
    expect(get(receiptAnchor)).toEqual({ sessionId: 'sess-job', messageId: 'own-1' });
    unmount();
    receiptAnchor.set(null);
    const { getByRole: getSecond } = draw({ job_run_outcome: 'failed', anchor_exists: false, anchor_message_id: 'job-run-run-1' });
    await fireEvent.click(getSecond('button', { name: 'Open session' }));
    await vi.waitFor(() => expect(get(receiptAnchor)).toEqual({ sessionId: 'sess-job', messageId: null }));
  });

  it('clears the anchor when the session cannot be opened', async () => {
    switchSessionMock.mockRejectedValue(new Error('gone'));
    const { getByRole } = draw({});
    await fireEvent.click(getByRole('button', { name: 'Open session' }));
    await vi.waitFor(() => expect(switchSessionMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(get(receiptAnchor)).toBeNull());
  });
});

describe('JobReceipt: one press of Open session (#938)', () => {
  it('sends switch_session once, with the real navigateTo', async () => {
    // The real navigateTo, not the mock: the count only means something if the
    // code that used to send the second command is in the run. #904: only the
    // Settings case still calls navigateTo (to show Home), so open from there.
    const actual = await vi.importActual<typeof import('$lib/services/navigation')>('$lib/services/navigation');
    navigateToMock.mockImplementation(actual.navigateTo);
    canvasState.set({ view: 'settings', data: {}, context: {} as any });
    const { getByRole } = draw({});
    await fireEvent.click(getByRole('button', { name: 'Open session' }));
    await vi.waitFor(() => expect(navigateToMock).toHaveBeenCalled());
    await navigateToMock.mock.results[0].value;
    expect(navigateToMock).toHaveBeenCalledWith({ view: 'home' });
    expect(switchSessionMock).toHaveBeenCalledTimes(1);
  });

  // #934 (Matt's ruling 4): Open session is a teal link, same words, still a real button.
  it('Open session is a button named Open session, styled as the Jobs panel link', () => {
    const { getByRole } = draw({});
    const button = getByRole('button', { name: 'Open session' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent?.trim()).toBe('Open session');
    const src = readFileSync(resolve(__dirname, 'JobReceipt.svelte'), 'utf8');
    const rule = src.match(/\.job-receipt-open\s*\{[^}]*\}/)?.[0] ?? '';
    const hover = src.match(/\.job-receipt-open:hover\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('color: var(--accent)');
    expect(rule).toMatch(/font-size:\s*12px/);
    expect(rule).toMatch(/font-weight:\s*500/);
    expect(rule).toMatch(/border:\s*none/);
    expect(rule).toMatch(/background:\s*none/);
    expect(hover).toContain('var(--accent-hover)');
    expect(rule + hover).not.toMatch(/outline:\s*(none|0)/);
  });
});
