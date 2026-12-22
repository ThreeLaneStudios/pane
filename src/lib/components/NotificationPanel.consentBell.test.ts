/**
 * NotificationPanel.consentBell.test.ts: #553 build PR 4d, frame 5.
 *
 * The consent bell is a plain row: clicking it opens the job's own session
 * (where the card is), and the panel offers no Allow control. Only the
 * card has Allow (spec 41.9).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte/svelte5';
import NotificationPanel from './NotificationPanel.svelte';
import { get } from 'svelte/store';
import { activeChatThreadId, activeSessionOrigin, jobSessionBackTarget } from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';
import { chatNoRoom, NO_ROOM_MESSAGE } from '$lib/stores/jobs';
import { deskNotice, clearDeskNotice } from '$lib/stores/deskNotice';
import { navigateTo } from '$lib/services/navigation';
import { tick } from 'svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  if (!win.document) {
    win.document = globalThis.document;
  }
});

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
// #904: the real module with only `navigateTo` replaced, so the helpers
// `openSessionInChat` shares with it are real.
vi.mock('$lib/services/navigation', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  navigateTo: vi.fn().mockResolvedValue(undefined),
}));

const changeBell = {
  id: 'notif-consent-1',
  type: 'connection_consent',
  title: 'Morning brief needs your OK',
  body: 'Allow background actions on Linear',
  source: 'system',
  read: 0,
  created_at: '2026-12-10 12:00:00',
  target_kind: 'session',
  target_id: 'sess-job-target',
};
const deleteBell = {
  ...changeBell,
  id: 'notif-consent-2',
  title: 'Morning brief needs your OK',
  body: 'Open the session to ask your agent for it',
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_notifications') return [changeBell, deleteBell];
    if (cmd === 'switch_session') return { id: 'sess-job-target', project_id: 'proj-x', title: 'Morning brief', origin: 'schedule' };
    return null;
  });
  activeChatThreadId.set('sess-was-here');
  jobSessionBackTarget.set(null);
  sessionStore.reset();
});

describe('NotificationPanel: the consent bell (#553 4d)', () => {
  it('shows both rows with their words and no Allow control', async () => {
    const { container } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await waitFor(() => expect(container.textContent).toContain('Morning brief needs your OK'));
    expect(container.textContent).toContain('Allow background actions on Linear');
    expect(container.textContent).not.toContain('wants to delete');
    expect(container.textContent).toContain('Open the session to ask your agent for it');
    const controls = Array.from(container.querySelectorAll('button, a'))
      .map((el) => (el.textContent ?? '') + ' ' + (el.getAttribute('title') ?? '') + ' ' + (el.getAttribute('aria-label') ?? ''))
      .join(' | ');
    // The rows themselves are role=button (the click target); the body line
    // "Allow background actions on Linear" is text, not a control. Real
    // controls are `button` and `a` elements.
    expect(controls).not.toMatch(/\ballow\b/i);
    const rows = Array.from(container.querySelectorAll('.nt-row'));
    expect(rows.length).toBe(2);
    for (const r of rows) {
      const labels = Array.from(r.querySelectorAll('button, a')).map((el) => el.getAttribute('aria-label'));
      expect(labels, 'a consent bell row has the Dismiss control and nothing else').toEqual(['Dismiss']);
    }
  });

  /// Mutation: route a `connection_consent` row anywhere but its target
  /// session, and this reddens.
  it('clicking a consent bell opens the job session', async () => {
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(changeBell);
    expect(invokeMock).toHaveBeenCalledWith('switch_session', { sessionId: 'sess-job-target' });
  });

  /// #938: the bell reads the session itself and opens it in the chat,
  /// which must not send `switch_session` again.
  it('sends switch_session once and opens the session it read in the chat', async () => {
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(changeBell);
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'switch_session')).toHaveLength(1);
    expect(get(activeChatThreadId)).toBe('sess-job-target');
    expect(get(activeSessionOrigin)).toBe('schedule');
    expect(invokeMock).toHaveBeenCalledWith('set_viewing_session', { sessionId: 'sess-job-target' });
  });
});

/** #1217 (Matt's ruling, Dec 22): a job's bell opens its session and shows the Jobs page. */
describe('NotificationPanel: a job bell shows the Jobs page (#1217)', () => {
  beforeEach(() => {
    vi.mocked(navigateTo).mockReset().mockResolvedValue(undefined as any);
    chatNoRoom.set(false);
    clearDeskNotice();
  });
  const open = () => render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() }).component as any;

  /// Mutation: drop a type from the list, or open the session before the Desk moves (the
  /// Desk's own chat change would then win), and this reddens.
  it.each(['job_done', 'connection_consent', 'job_failed'])('#1217 each job bell shows the Jobs page and opens its session: %s', async (type) => {
    let openWhenDeskMoved: string | null = null;
    vi.mocked(navigateTo).mockImplementation(async () => { openWhenDeskMoved = get(activeChatThreadId); return undefined as any; });
    await open().handleRowClick({ ...changeBell, type });
    expect(vi.mocked(navigateTo).mock.calls).toEqual([[{ view: 'jobs' }]]);
    expect(openWhenDeskMoved, 'the Desk moves first, then the chat').toBe('sess-was-here');
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'switch_session')).toEqual([['switch_session', { sessionId: 'sess-job-target' }]]);
    expect(get(activeChatThreadId)).toBe('sess-job-target');
    expect(get(jobSessionBackTarget), 'Back returns to the chat that was open').toBe('sess-was-here');
  });

  it('#1217 an agent_message bell opens its session and leaves the Desk alone', async () => {
    chatNoRoom.set(true);
    await open().handleRowClick({ ...changeBell, type: 'agent_message' });
    expect(get(activeChatThreadId)).toBe('sess-job-target');
    expect(navigateTo).not.toHaveBeenCalled();
    expect(get(deskNotice)).toBeNull();
  });

  it('#1217 the session opens without waiting for the Desk, and a Desk failure does not stop it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(navigateTo).mockRejectedValue(new Error('no Desk'));
    await open().handleRowClick(changeBell);
    expect(get(activeChatThreadId)).toBe('sess-job-target');
    expect(error.mock.calls.some((c) => String(c[0]).includes('Jobs page'))).toBe(true);
    vi.mocked(navigateTo).mockReturnValue(new Promise(() => {}));
    activeChatThreadId.set('sess-was-here');
    await open().handleRowClick(changeBell);
    expect(get(activeChatThreadId)).toBe('sess-job-target');
    error.mockRestore();
  });

  it('#1217 when switch_session fails, the Desk stays and the chat stays', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'switch_session') throw new Error('gone');
      return cmd === 'get_notifications' ? [] : null;
    });
    await open().handleRowClick(changeBell);
    expect(navigateTo).not.toHaveBeenCalled();
    expect(get(activeChatThreadId)).toBe('sess-was-here');
    error.mockRestore();
  });

  /// From Home there is no Desk, so "no room" is known only once the Desk has opened.
  it('#1217 with no room for the chat, the Jobs page says so, also when that is known only after the Desk opens', async () => {
    chatNoRoom.set(true);
    await open().handleRowClick(changeBell);
    expect(get(deskNotice)).toEqual({ message: NO_ROOM_MESSAGE, view: 'jobs' });
    clearDeskNotice();
    chatNoRoom.set(false);
    vi.mocked(navigateTo).mockImplementation(async () => { void tick().then(() => chatNoRoom.set(true)); return undefined as any; });
    await open().handleRowClick(changeBell);
    expect(get(deskNotice)).toEqual({ message: NO_ROOM_MESSAGE, view: 'jobs' });
  });
});
