/**
 * createSessionInGroup.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8 (ADR-0072).
 *
 * The one function that makes a new session in a group (Home or a project)
 * and puts it in the chat. The switcher's "+ New session" and the read-only
 * notice's "Start new session" both call it. Until #906 the switcher passes
 * the open session's group; #906 changes only where `projectId` comes from.
 *
 * The backend's create makes the new session the group's active one, so no
 * `switch_session` is needed before it opens. The job back target is cleared
 * once the create has succeeded, and before the session opens, as every
 * other manual switch does (#3155 C49b).
 */
import { sessionStore } from '$lib/stores/sessionStore';
import { jobSessionBackTarget } from '$lib/stores/app';
import { openSessionInChat } from '$lib/services/openInChat';
import type { Session } from '$lib/types';

/**
 * `projectId` is `'workspace'` for Home. `crew` is the exact crew selection
 * from the New session sheet (an array, possibly empty), or `undefined` for
 * the plain create. Rejects with the backend error; nothing is opened then.
 */
export async function createSessionInGroup(projectId: string, agentId: string, crew?: string[]): Promise<Session> {
  if (!projectId) throw new Error('createSessionInGroup: a group (project id) is required');
  if (!agentId) throw new Error('createSessionInGroup: a captain (agent id) is required');
  console.log('[CREATE-SESSION] Creating in group:', projectId, 'crew:', crew?.length ?? 0);
  const session = await sessionStore.createSession(projectId, agentId, crew);
  jobSessionBackTarget.set(null);
  await openSessionInChat(session);
  console.log('[CREATE-SESSION] Created and opened:', session.id);
  return session;
}
