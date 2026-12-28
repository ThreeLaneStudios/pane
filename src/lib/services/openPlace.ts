/**
 * openPlace.ts: #1215 (part of #799), spec `docs/spec/home-views.md` §42.2, and ADR-0072.
 *
 * Every session belongs to a place: Home, or one project. A project's session only ever sits beside its
 * own project's things, and Home can sit beside anything. This file is the only one that moves the chat
 * to a place, in two ways (the Pane Help tour's own session stays put on a project's name, #1330):
 *
 * - `openPlace(place)`: a place's name was clicked. The Desk shows the place, and the chat opens the last
 *   session used there.
 * - The rule (`startPlaceRule`, started once by the page): it watches the Desk. When a project's session
 *   is open and the user puts another project's item beside it, however they opened it, the chat moves to
 *   that project and the item stays. A page with no project, and what an agent opened, move nothing.
 *
 * "Where the chat is" includes a move under way, so a change of the Desk inside that place keeps the move,
 * and a newer place, or a session the user opens, ends it. `navigateTo` itself never switches a session.
 */
import { get, writable } from 'svelte/store';
import * as api from '$lib/api';
import type { Session } from '$lib/types';
import { canvasState, type CanvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, jobSessionBackTarget, projects } from '$lib/stores/app';
import { HOME_PROJECT_ID, placeOf } from '$lib/stores/sessionGroups';
import { deskItemKey, navigateTo, type NavigateOptions } from '$lib/services/navigation';
import { withoutClaim } from '$lib/services/deskClaim';
import { openSessionInChat } from '$lib/services/openInChat';
import { isJobSessionOrigin, projectGone } from '$lib/services/openSession';
import { deskProjectForStamp } from '$lib/utils/deskStamp';
import { isOfferedProject } from '$lib/utils/sessionGroupOptions';
import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
import { openLessonDesk } from '$lib/services/showLesson';

/** A line for the chat's banner: a place whose session could not be opened. Cleared by the next move. */
export const placeError = writable<string | null>(null);

/** A move under way. `from` is the session that must still be open for it to go on. */
interface Move { place: string; from: string | null }
let move: Move | null = null;

/** The move, unless the user has opened a session since it started. */
const liveMove = (): Move | null => (move && (move.from === null || move.from === get(activeChatThreadId)) ? move : null);
const sessionPlace = (): string => placeOf(get(activeSessionProjectId));

/** The place the chat is in, or is moving to. */
export const currentPlace = (): string => liveMove()?.place ?? sessionPlace();
export const moveUnderWay = (): boolean => liveMove() !== null;

/**
 * Opens the last session used in `place`. The project is looked up first: the backend makes a session for
 * any id it is asked for, even a deleted project's. `byName` is a click on the place's own name; an item's
 * missing project is said by the Desk, so only a name says it in the chat.
 */
async function moveChat(place: string, byName: boolean): Promise<void> {
  const mine: Move = (move = { place, from: get(activeChatThreadId) });
  placeError.set(null);
  console.log('[PLACE] Moving the chat to:', place);
  try {
    if (place !== HOME_PROJECT_ID) {
      const project = (await api.listProjects()).find((p) => p.id === place);
      if (liveMove() !== mine) return;
      if (!project || !isOfferedProject(project)) {
        if (byName) throw new Error(`no project ${place}`);
        console.warn('[PLACE] No such project, the chat stays:', place);
        return;
      }
    }
    const session = await api.getActiveSession(place);
    if (liveMove() !== mine) return;
    jobSessionBackTarget.set(null);
    mine.from = session.id;
    await openSessionInChat(session, { unfold: false });
  } catch (e) {
    console.error('[PLACE] Could not open the session of:', place, e);
    if (move === mine) placeError.set("That place's session could not be opened. The chat stays where it was.");
  } finally {
    if (move === mine) move = null;
  }
}

/** The Desk on a place: its board, or nothing for Home. */
export function showOnDesk(place: string, ...options: [] | [NavigateOptions]) {
  return place === HOME_PROJECT_ID
    ? navigateTo({ view: 'home' }, ...options)
    : navigateTo({ view: 'kanban', projectId: place }, ...options);
}

/** The Pane Help tour is on and the open session is the tour's own. */
function inTourSession(): boolean {
  const tour = get(helpTour).tour;
  return tour?.status === 'active' && !!tour.session_id && tour.session_id === get(activeChatThreadId);
}

/**
 * A place's name: the Desk moves at once, then the chat. Already there, only the Desk moves. In the tour's
 * own session a project's name moves only the Desk too, so the lessons stay on screen (#1330).
 */
export async function openPlace(place: string): Promise<void> {
  if (place !== HOME_PROJECT_ID && inTourSession()) {
    // This click is newer than a move still under way.
    move = null;
    placeError.set(null);
    // Settings has no chat, so coming from there its messages are loaded.
    await showOnDesk(place, get(canvasState).view === 'settings' ? {} : { skipMessageLoad: true, clearMessages: false });
    return;
  }
  const settled = liveMove() === null;
  const visiting = settled && isJobSessionOrigin(get(activeSessionOrigin));
  const stays = place === currentPlace() && !visiting;
  // The messages are on screen already, unless none are open yet or the chat was taken away (Settings).
  const loaded = stays && settled && get(activeChatThreadId) !== null && get(canvasState).view !== 'settings';
  // The move starts first, so the rule sees where the chat is going when the Desk changes.
  const chat = stays ? null : moveChat(place, true);
  await Promise.all([loaded ? showOnDesk(place, { skipMessageLoad: true }) : showOnDesk(place), chat]);
}

/** A session just made in another place: the Desk shows that place, and the chat opens the session. */
export async function moveToSession(session: Session): Promise<void> {
  const place = placeOf(session.project_id);
  const mine: Move = (move = { place, from: get(activeChatThreadId) });
  placeError.set(null);
  try {
    const desk = showOnDesk(place);
    mine.from = session.id;
    await Promise.all([openSessionInChat(session), desk]);
  } finally {
    if (move === mine) move = null;
  }
}

/** Launch: Home with the remembered session, then its project's board. */
export async function openLaunchPlace(): Promise<void> {
  await navigateTo({ view: 'home' });
  const place = sessionPlace();
  if (place === HOME_PROJECT_ID) return openLaunchLesson();
  // The board and the bands name the project from this list, which may not be loaded yet.
  if (!get(projects).some((p) => p.id === place)) projects.set(await api.listProjects());
  if (get(canvasState).view === 'home' && currentPlace() === place && !moveUnderWay()) await openPlace(place);
}

/** A launch into the tour's own session opens the current lesson's screen (#1330). */
async function openLaunchLesson(): Promise<void> {
  await refreshHelpTour();
  const tour = get(helpTour).tour;
  // Not once the user has put something on the Desk.
  if (tour && get(canvasState).view === 'home' && inTourSession()) await openLessonDesk(tour, { listIfUnchanged: true });
}

// ── The rule ─────────────────────────────────────────────────────────────────

let agentIsOpening = false;

/** Runs a Desk change an agent asked for. `navigateTo` writes the Desk before it first waits, inside `run`. */
export function openedByAgent<T>(run: () => T): T {
  agentIsOpening = true;
  try {
    return withoutClaim(run);
  } finally {
    agentIsOpening = false;
  }
}

function followDesk(state: CanvasState): void {
  const item = deskProjectForStamp(state);
  const here = currentPlace();
  if (!item || here === HOME_PROJECT_ID || item === here) return;
  if (item === sessionPlace()) {
    console.log('[PLACE] Back in the place the chat has not left, the move is dropped:', item);
    move = null;
    return;
  }
  void moveChat(item, false);
}

/** The open session's project is not in the page's list. That list can be behind, so the backend is asked. */
async function leaveIfDeleted(place: string): Promise<void> {
  if (!(await projectGone(place)) || currentPlace() !== place) return;
  console.log('[PLACE] The open session\'s project was deleted, moving to Home:', place);
  // A page with no project stays: Home sits beside anything.
  if (deskProjectForStamp(get(canvasState)) === place) await openPlace(HOME_PROJECT_ID);
  else await moveChat(HOME_PROJECT_ID, true);
}

/** Starts the rule. Returns the function that stops it. */
export function startPlaceRule(): () => void {
  let last = deskItemKey(get(canvasState));
  const stops = [
    canvasState.subscribe((state) => {
      // A folder tab and a refresh are the same item.
      const key = deskItemKey(state);
      if (key === last) return;
      last = key;
      if (!agentIsOpening) followDesk(state);
    }),
    projects.subscribe((list) => {
      const place = currentPlace();
      if (place !== HOME_PROJECT_ID && !list.some((p) => p.id === place)) void leaveIfDeleted(place);
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
