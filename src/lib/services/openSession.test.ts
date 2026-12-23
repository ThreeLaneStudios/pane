/**
 * openSession.test.ts: #899 (part of #799), spec `docs/spec/home-views.md`
 * §42.2, "The open session is remembered. At launch Pane opens the last open
 * session. It never reopens a job session."
 *
 * T5 and T6 of Kitteh's scope on #899: the launch resolution. A remembered id
 * is never handed to `switchSession` unless `listSessions` (which leaves out
 * hidden and job sessions) first shows it is present, because
 * `switch_session` sets `hidden_at = NULL` and would un-hide a hidden one.
 * T7's pair (a non-job session is written, a job session is not) is here too
 * at the unit level, and again through `navigateTo` in navigation.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as api from '$lib/api';

vi.mock('$lib/api', () => ({
  listSessions: vi.fn(),
  listProjects: vi.fn(),
  switchSession: vi.fn(),
  getActiveSession: vi.fn(),
}));

import {
  OPEN_SESSION_STORAGE_KEY,
  rememberOpenSession,
  readRememberedSession,
  resolveLaunchSession,
} from './openSession';

function mkSession(overrides: Record<string, any> = {}) {
  return {
    id: 'sess-remembered',
    project_id: 'proj-b',
    title: 'Remembered',
    origin: 'user',
    created_at: '',
    last_active_at: '',
    hidden_at: null,
    is_active: false,
    ...overrides,
  } as any;
}

const HOME_ACTIVE = mkSession({ id: 'sess-home-active', project_id: 'workspace', is_active: true });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(api.getActiveSession).mockResolvedValue(HOME_ACTIVE);
  vi.mocked(api.switchSession).mockImplementation(async (id: string) => mkSession({ id, is_active: true }));
  vi.mocked(api.listSessions).mockResolvedValue([]);
  vi.mocked(api.listProjects).mockResolvedValue([{ id: 'proj-b' }] as any);
});

describe('rememberOpenSession (#899, T7 unit pair)', () => {
  it('writes a non-job session id and its project', () => {
    rememberOpenSession(mkSession({ origin: 'user' }));
    expect(readRememberedSession()).toEqual({ id: 'sess-remembered', projectId: 'proj-b' });
  });

  it.each(['spawn', 'schedule'])('does not write a job session (origin %s) and keeps the earlier one', (origin) => {
    rememberOpenSession(mkSession({ id: 'sess-user', origin: 'user' }));
    rememberOpenSession(mkSession({ id: 'sess-job', origin }));
    expect(readRememberedSession()).toEqual({ id: 'sess-user', projectId: 'proj-b' });
  });

  it('ignores a garbled stored value instead of throwing', () => {
    localStorage.setItem(OPEN_SESSION_STORAGE_KEY, '{not json');
    expect(readRememberedSession()).toBeNull();
    localStorage.setItem(OPEN_SESSION_STORAGE_KEY, JSON.stringify({ id: 42 }));
    expect(readRememberedSession()).toBeNull();
  });
});

describe('resolveLaunchSession (#899)', () => {
  /// T5: a remembered, present, visible, non-job session is opened with
  /// switchSession, and Home's active session is not resolved.
  it('T5: opens a remembered valid session with switchSession, not getActiveSession', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockResolvedValue([mkSession()]);

    const session = await resolveLaunchSession();

    expect(api.listSessions).toHaveBeenCalledWith('proj-b');
    expect(api.switchSession).toHaveBeenCalledWith('sess-remembered');
    expect(api.getActiveSession).not.toHaveBeenCalled();
    expect(session.id).toBe('sess-remembered');
  });

  /// #1215: `list_sessions` does not check that the project exists, so launch does.
  it('#1215 launch opens the project\'s board with its session; a deleted project opens Home', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockResolvedValue([mkSession()]);
    expect((await resolveLaunchSession()).project_id, 'the project the board is opened for').toBe('proj-b');
    vi.mocked(api.listProjects).mockResolvedValue([{ id: 'proj-other' }] as any);
    vi.mocked(api.switchSession).mockClear();
    expect((await resolveLaunchSession()).id).toBe('sess-home-active');
    expect(api.switchSession).not.toHaveBeenCalled();
  });

  /// #1215: Home is not a project, so nothing is checked for it.
  it('a remembered Home session needs no project check', async () => {
    rememberOpenSession(mkSession({ project_id: 'workspace' }));
    vi.mocked(api.listSessions).mockResolvedValue([mkSession({ project_id: 'workspace' })]);
    expect((await resolveLaunchSession()).id).toBe('sess-remembered');
    expect(api.listProjects).not.toHaveBeenCalled();
  });

  /// T6: nothing saved. Same as launch today: Home's active session.
  it('T6: nothing remembered falls back to Home active session', async () => {
    const session = await resolveLaunchSession();

    expect(api.getActiveSession).toHaveBeenCalledWith('workspace');
    expect(api.switchSession).not.toHaveBeenCalled();
    expect(session.id).toBe('sess-home-active');
  });

  /// T6: deleted or hidden. `listSessions` leaves both out, so the id is not
  /// in the list, and switchSession must never see it (it would un-hide).
  it('T6: a remembered session missing from the visible list falls back, switchSession never called', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockResolvedValue([mkSession({ id: 'sess-other' })]);

    const session = await resolveLaunchSession();

    expect(api.switchSession).not.toHaveBeenCalled();
    expect(api.getActiveSession).toHaveBeenCalledWith('workspace');
    expect(session.id).toBe('sess-home-active');
  });

  /// T6: a hidden row that a list somehow returns is still refused.
  it('T6: a remembered session that is hidden falls back, switchSession never called', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockResolvedValue([mkSession({ hidden_at: '2026-12-01T00:00:00Z' })]);

    const session = await resolveLaunchSession();

    expect(api.switchSession).not.toHaveBeenCalled();
    expect(session.id).toBe('sess-home-active');
  });

  /// T6: a job session id in storage (written by an older build, or by hand)
  /// is never opened at launch.
  it.each(['spawn', 'schedule'])('T6: a remembered job session (origin %s) falls back, switchSession never called', async (origin) => {
    localStorage.setItem(OPEN_SESSION_STORAGE_KEY, JSON.stringify({ id: 'sess-job', projectId: 'proj-b' }));
    vi.mocked(api.listSessions).mockResolvedValue([mkSession({ id: 'sess-job', origin })]);

    const session = await resolveLaunchSession();

    expect(api.switchSession).not.toHaveBeenCalled();
    expect(session.id).toBe('sess-home-active');
  });

  /// Error path: the check itself fails. Fall back, never open unchecked.
  it('T6: listSessions failing falls back to Home and never calls switchSession', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockRejectedValue(new Error('db locked'));

    const session = await resolveLaunchSession();

    expect(api.switchSession).not.toHaveBeenCalled();
    expect(session.id).toBe('sess-home-active');
  });

  /// Error path: the switch itself fails after a good check. Fall back.
  it('T6: switchSession failing after a good check falls back to Home', async () => {
    rememberOpenSession(mkSession());
    vi.mocked(api.listSessions).mockResolvedValue([mkSession()]);
    vi.mocked(api.switchSession).mockRejectedValue(new Error('gone'));

    const session = await resolveLaunchSession();

    expect(api.getActiveSession).toHaveBeenCalledWith('workspace');
    expect(session.id).toBe('sess-home-active');
  });

  /// Error path: Home's own fallback failing is not swallowed. The caller
  /// (navigateTo, then navigateToSafe) reports it, as it does today.
  it('rejects when the Home fallback itself fails', async () => {
    vi.mocked(api.getActiveSession).mockRejectedValue(new Error('boom'));
    await expect(resolveLaunchSession()).rejects.toThrow('boom');
  });
});
