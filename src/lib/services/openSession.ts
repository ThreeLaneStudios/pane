/**
 * #899 (part of #799), spec `docs/spec/home-views.md` §42.2: "The open
 * session is remembered. At launch Pane opens the last open session. It
 * never reopens a job session."
 *
 * The open session is remembered in `localStorage` (the app's existing
 * per-device UI memory, like `pane-chat-width`). It is checked on launch
 * before it is opened: `switch_session` clears `hidden_at`, so handing it an
 * unchecked id would un-hide a session the user hid. `list_sessions` leaves
 * out hidden and job sessions, so "present in that list" is the check. It does
 * not check that the project still exists, so that is checked first (#1215).
 * Anything that fails falls back to Home's active session, which is what
 * launch did before this change.
 */
import * as api from '$lib/api';
import type { Session } from '$lib/types';
import { HOME_PROJECT_ID, placeOf } from '$lib/stores/sessionGroups';

export const OPEN_SESSION_STORAGE_KEY = 'pane-open-session';

export interface RememberedSession {
  id: string;
  projectId: string;
}

type SessionLike = { id: string; origin?: Session['origin'] | null; project_id?: string };

/** A job's own dedicated session (§36.11): never remembered, never reopened. */
export function isJobSessionOrigin(origin: string | null | undefined): boolean {
  return origin === 'spawn' || origin === 'schedule';
}

/** Remember the open session. A job session is skipped and the earlier one kept. */
export function rememberOpenSession(session: SessionLike): void {
  if (isJobSessionOrigin(session.origin)) return;
  if (!session.id || !session.project_id) {
    console.warn('[OPEN-SESSION] Not remembered (no id or project):', session.id);
    return;
  }
  try {
    const value: RememberedSession = { id: session.id, projectId: session.project_id };
    localStorage.setItem(OPEN_SESSION_STORAGE_KEY, JSON.stringify(value));
  } catch (e) {
    console.warn('[OPEN-SESSION] Could not remember the open session:', e);
  }
}

/** The remembered session, or null when nothing usable is stored. */
export function readRememberedSession(): RememberedSession | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(OPEN_SESSION_STORAGE_KEY);
  } catch (e) {
    console.warn('[OPEN-SESSION] Could not read the remembered session:', e);
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.id === 'string' && parsed.id && typeof parsed.projectId === 'string' && parsed.projectId) {
      return { id: parsed.id, projectId: parsed.projectId };
    }
  } catch {
    // Falls through to the warning below.
  }
  console.warn('[OPEN-SESSION] Ignoring an unreadable remembered session');
  return null;
}

/**
 * #1215: true when a session's project was deleted. Home never is. The backend is asked, because the
 * page's own list can be behind; a list that cannot be read is no proof, so it is logged and false.
 */
export async function projectGone(projectId: string): Promise<boolean> {
  const place = placeOf(projectId);
  if (place === HOME_PROJECT_ID) return false;
  try {
    return !(await api.listProjects()).some((p) => p.id === place);
  } catch (e) {
    console.error('[OPEN-SESSION] Could not check for a deleted project:', place, e);
    return false;
  }
}

/**
 * The session to open when nothing is open: the remembered one if it is
 * still present, visible, and not a job session; otherwise Home's active
 * session. Rejects only when Home's own fallback fails.
 */
export async function resolveLaunchSession(): Promise<Session> {
  const remembered = readRememberedSession();
  if (remembered) {
    try {
      const visible = (await projectGone(remembered.projectId)) ? [] : await api.listSessions(remembered.projectId);
      const match = visible.find((s) => s.id === remembered.id);
      if (match && match.hidden_at === null && !isJobSessionOrigin(match.origin)) {
        const session = await api.switchSession(match.id);
        console.log('[OPEN-SESSION] Reopened remembered session:', session.id);
        return session;
      }
      console.log('[OPEN-SESSION] Remembered session not available, opening Home:', remembered.id);
    } catch (e) {
      console.warn('[OPEN-SESSION] Could not reopen the remembered session, opening Home:', e);
    }
  }
  return api.getActiveSession('workspace');
}
