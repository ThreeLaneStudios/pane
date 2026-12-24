/**
 * createSessionInGroup.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8 (ADR-0072).
 *
 * The one function that makes a new session in a group (Home or a project)
 * and puts it in the chat. The switcher's "+ New session" and the read-only
 * notice's "Start new session" both call it. The switcher passes the group
 * picked in the New session window (#906); the read-only notice passes the
 * open session's own group.
 *
 * The backend's create makes the new session the group's active one, so no
 * `switch_session` is needed before it opens. The job back target is cleared
 * once the create has succeeded, and before the session opens, as every
 * other manual switch does (#3155 C49b).
 *
 * #1215 (§42.8): a session made in another place moves the user there, so the
 * Desk shows that place too. In the place the chat is in, the Desk stays.
 *
 * #1255 (Matt, Dec 24, "keep the note"): the one exception. A session made from
 * the Desk project's own row, in a Home chat beside that project's item, leaves
 * the item where it is, as picking one of that project's sessions does.
 */
import { get } from 'svelte/store';
import { sessionStore } from '$lib/stores/sessionStore';
import { canvasState } from '$lib/stores/canvas';
import { deskProjectForStamp } from '$lib/utils/deskStamp';
import { jobSessionBackTarget } from '$lib/stores/app';
import { openSessionInChat } from '$lib/services/openInChat';
import { currentPlace, moveToSession } from '$lib/services/openPlace';
import { HOME_PROJECT_ID, placeOf } from '$lib/stores/sessionGroups';
import type { Session } from '$lib/types';

/**
 * `projectId` is `'workspace'` for Home. `crew` is the exact crew selection
 * from the New session sheet (an array, possibly empty), or `undefined` for
 * the plain create. `title` is the sheet's optional Name, already trimmed;
 * blank or absent leaves the session named as Pane names it. Rejects with the backend error; nothing is opened then.
 * `keepDesk` says the request came from the Desk project's own row; it counts only while the chat is still
 * Home's and that project's item is still on the Desk.
 */
export async function createSessionInGroup(
  projectId: string,
  agentId: string,
  crew?: string[],
  title?: string,
  { keepDesk = false }: { keepDesk?: boolean } = {},
): Promise<Session> {
  if (!projectId) throw new Error('createSessionInGroup: a group (project id) is required');
  if (!agentId) throw new Error('createSessionInGroup: a captain (agent id) is required');
  console.log('[CREATE-SESSION] Creating in group:', projectId, 'crew:', crew?.length ?? 0);
  const session = await sessionStore.createSession(projectId, agentId, crew, title || undefined);
  jobSessionBackTarget.set(null);
  // Asked after the create: the user may have moved while it was under way.
  const stays = keepDesk && currentPlace() === HOME_PROJECT_ID && deskProjectForStamp(get(canvasState)) === placeOf(projectId);
  if (stays || placeOf(projectId) === currentPlace()) await openSessionInChat(session);
  else await moveToSession(session);
  console.log('[CREATE-SESSION] Created and opened:', session.id);
  return session;
}
