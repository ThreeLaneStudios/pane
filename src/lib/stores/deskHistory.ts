/**
 * deskHistory.ts: #1222 (part of #799), spec `docs/spec/home-views.md` §42.4 and §42.12, and ADR-0072.
 *
 * What the Desk showed before, for Back at the left of its header, and the one rule for Cmd+[. The page
 * starts it once (`startDeskHistory`). It watches the Desk, so nothing that moves it can be missed, and it
 * is in memory only.
 *
 * - A step is a place: a board, a note or sheet, a project's settings, or a page. A folder tab, a title, or a
 *   reload is the same place. Home and the new-project form are not steps, and Home empties the history.
 * - Neither Back records: not this one, and not a job visit's when it moves the Desk.
 * - Back calls `navigateTo` and nothing else. The place rule (`openPlace.ts`) moves the chat.
 */
import { derived, get, writable, type Readable } from 'svelte/store';
import { canvasState, type CanvasState, type CanvasViewType } from '$lib/stores/canvas';
import { handOverAllTasksReturn } from '$lib/stores/allTasksReturn';
import { activeChatThreadId, activeNote, activeSessionOrigin, jobSessionBackTarget, projects } from '$lib/stores/app';
import { peekBoardReturn, returnToBoard } from '$lib/stores/boardReturn';
import { showDeskNotice } from '$lib/stores/deskNotice';
import { whenEditorSaved } from '$lib/stores/editorSave';
import { navigateTo, type NavigateDestination, type NavigateOptions } from '$lib/services/navigation';
import { goToJobSessionBackTarget, shouldShowJobSessionBackButton } from '$lib/services/jobSessionBack';
import { claimDesk } from '$lib/services/deskClaim';
import { cancelPendingSelection } from '$lib/services/noteService';
import { moveUnderWay } from '$lib/services/openPlace';
import { projectGone } from '$lib/services/openSession';
import { chipNeedsProject, folderStillThere, lookupNote, placeWords, type DeskPlace } from '$lib/utils/historyChip';
import { ENTITY_PROJECT, REASON_DELETED, subscribeDataChanged } from '$lib/refreshEvent';

export const DESK_HISTORY_MAX = 20;

export interface DeskStep extends DeskPlace {
  view: CanvasViewType;
  key: string;
  /** When it was left, on the counter job visits are stamped with too. */
  at: number;
}

const steps = writable<DeskStep[]>([]);
export const deskSteps: Readable<DeskStep[]> = { subscribe: steps.subscribe };
/** Where Back goes, or null when there is nowhere. */
export const deskBack: Readable<DeskStep | null> = derived(steps, (list) => list.at(-1) ?? null);

/** One order for the Desk's steps and the job visits. A counter, not a clock. */
let order = 0;
const visitAt = writable(0);

/** Which Back Cmd+[ presses: the newest move's. */
export const backKeyTarget: Readable<'job' | 'desk' | null> = derived(
  [deskBack, visitAt, jobSessionBackTarget, activeSessionOrigin],
  ([step, visit, target, origin]) => {
    if (shouldShowJobSessionBackButton(target, origin) && visit > (step?.at ?? 0)) return 'job';
    return step ? 'desk' : null;
  },
);

/** The place the Desk shows, or null for one Back never goes to. */
function placeOf({ view, context: c }: CanvasState): Omit<DeskStep, 'at'> | null {
  if (view === 'home') return null;
  if (view === 'note_editor') {
    // A note is itself wherever it is: moved to another project, it is the same place.
    if (!c.noteId) return null;
    return { view, key: `${view}|${c.noteId}`, noteId: c.noteId, noteTitle: c.noteTitle, projectId: c.projectId, folderId: c.folderId };
  }
  if (chipNeedsProject(view)) {
    if (!c.projectId) return null;
    return { view, key: `${view}|${c.projectId}`, projectId: c.projectId, projectName: c.projectName, folderId: c.folderId };
  }
  return { view, key: `${view}|${c.date ?? ''}|${c.searchQuery ?? ''}`, date: c.date, searchQuery: c.searchQuery };
}

// ── Recording ────────────────────────────────────────────────────────────────

/** True while a Back writes the Desk. */
let goingBack = false;
/** The Desk's changes of place so far, so a press can tell that one came while it was checking. */
let moves = 0;
/** The open note, once it is trashed: the Desk is about to leave it, and it is not a step. */
let trashed: string | null = null;

/** Sets the steps, less any on top that is what the Desk shows. */
function setSteps(list: DeskStep[]): void {
  const showing = placeOf(get(canvasState))?.key;
  let end = list.length;
  while (end > 0 && list[end - 1].key === showing) end--;
  steps.set(list.slice(0, end).slice(-DESK_HISTORY_MAX));
}
/** `at` is the step's own number: its object is replaced when its name changes. */
const has = (step: DeskStep) => get(steps).some((s) => s.at === step.at);
const drop = (step: DeskStep) => setSteps(get(steps).filter((s) => s.at !== step.at));

/** Is the step's note or project still there? The backend is asked, and a failed check is no proof it is not. */
async function check(step: DeskStep): Promise<DeskStep | 'gone'> {
  let now = step;
  if (step.noteId) {
    const found = await lookupNote(step.noteId, true);
    if (found.state === 'gone') return 'gone';
    if (found.state === 'found') {
      const { title, project_id, folder_id } = found.note;
      now = { ...step, noteTitle: title, projectId: project_id, folderId: folder_id ?? undefined };
    }
  }
  return now.projectId && (await projectGone(now.projectId)) ? 'gone' : now;
}

/** Back names what is there now: a renamed note by its new title, and one that is gone never. */
async function checkTop(): Promise<void> {
  const top = get(steps).at(-1);
  if (!top || !(top.noteId || top.projectId)) return;
  const now = await check(top);
  if (now === 'gone') drop(top);
  else if (top.noteId) steps.update((list) => list.map((s) => (s.at === top.at ? { ...s, noteTitle: now.noteTitle } : s)));
}

/** Starts the history, empty. Returns the function that stops it. */
export function startDeskHistory(): () => void {
  let last = get(canvasState);
  let visit: string | null = null;
  /** The session a visit came from, once the visit is over, until the chat changes. */
  let cameFrom: string | null = null;
  let topKey: string | undefined;
  steps.set([]);
  const stops = [
    canvasState.subscribe((state) => {
      const left = placeOf(last);
      const now = placeOf(state);
      last = state;
      if (state.view !== 'home' && left?.key === now?.key) return;
      moves++;
      if (state.view === 'home') steps.set([]);
      else if (goingBack || !left || left.noteId === (trashed ?? '')) setSteps(get(steps));
      else setSteps([...get(steps), { ...left, at: ++order }]);
      trashed = null;
    }),
    jobSessionBackTarget.subscribe((target) => {
      if (target) visitAt.set(++order);
      cameFrom = target ? null : visit;
      visit = target;
    }),
    // A visit's Back opens the session it came from, which can take the Desk to that session's own board in
    // the same turn (`openInChat.ts`). That is Back too, so it is not recorded.
    activeChatThreadId.subscribe((id) => {
      if (id && id === cameFrom) {
        goingBack = true;
        queueMicrotask(() => { goingBack = false; });
      }
      cameFrom = null;
    }),
    steps.subscribe((list) => {
      const key = list.at(-1)?.key;
      if (key === topKey) return;
      topKey = key;
      void checkTop();
    }),
  ];
  const unlisten = subscribeDataChanged(({ entity_id: id, entity_type, reason }) => {
    if (reason === REASON_DELETED && id === get(canvasState).context.noteId) trashed = id;
    const top = get(steps).at(-1);
    if (top && (id === top.noteId || (entity_type === ENTITY_PROJECT && id === top.projectId))) void checkTop();
  });
  unlisten.catch((e) => console.warn('[DESK-BACK] Could not listen for data changes:', e));
  return () => {
    stops.forEach((stop) => stop());
    unlisten.then((stop) => stop()).catch(() => {});
  };
}

// ── Going back ───────────────────────────────────────────────────────────────

/** Back. The latest press, or a click made while it checks, wins. */
export async function goBackOnDesk(): Promise<void> {
  const isNewest = claimDesk();
  const before = moves;
  for (let step = get(steps).at(-1); step; step = get(steps).at(-1)) {
    const now = await check(step);
    // A note opens on what was saved, so a save still going on is waited for.
    if (step.noteId) await whenEditorSaved();
    if (!isNewest() || before !== moves) {
      console.log('[DESK-BACK] Overtaken while checking:', step.key);
      return;
    }
    if (now === 'gone') {
      console.log('[DESK-BACK] No longer there, skipped:', step.key);
      drop(step);
      continue;
    }
    await goTo(now, step);
    return;
  }
}

async function goTo(place: DeskStep, step: DeskStep): Promise<void> {
  console.log('[DESK-BACK] Back to:', place.key);
  try {
    // `navigateTo` would look the note up and write the Desk late, as a move of its own.
    if (place.noteId && !place.projectId) throw new Error('the note\'s project is not known');
    if (get(canvasState).view === 'note_editor') {
      cancelPendingSelection();
      activeNote.set(null);
    }
    drop(step);
    goingBack = true;
    let going: Promise<unknown>;
    try {
      going = open(place);
    } finally {
      goingBack = false;
    }
    await going;
  } catch (e) {
    console.error('[DESK-BACK] Could not go back to:', place.key, e);
    const { view } = get(canvasState);
    if (placeOf(get(canvasState))?.key === place.key) {
      showDeskNotice('The chat\'s messages could not be loaded.', view);
      return;
    }
    if (!has(step)) setSteps([...get(steps), step]);
    showDeskNotice(`"${placeWords(place, get(projects), new Date())}" could not be opened.`, view);
  }
}

/** Writes the Desk before it returns. */
function open(place: DeskStep): Promise<unknown> {
  // The chat has its messages, so it is left as it is. On Settings there is no chat, and one that is still
  // moving has not loaded them yet: then they are loaded, as for any move.
  const loaded = get(canvasState).view !== 'settings' && !moveUnderWay();
  const options: NavigateOptions = loaded ? { skipMessageLoad: true, clearMessages: false } : {};
  const { view, projectId, noteId, date, searchQuery } = place;
  const folderId = noteId ? place.folderId : folderStillThere(place, get(projects));
  // The board the user left comes back with its scroll, when its record is for this tab.
  if (view === 'kanban' && projectId && peekBoardReturn(projectId)?.folderId === (folderId ?? null) && returnToBoard(projectId, options)) {
    return Promise.resolve();
  }
  // #1282: All Tasks comes back as it was left.
  if (view === 'all_tasks') handOverAllTasksReturn();
  const to: NavigateDestination = { view, projectId, noteId, folderId, date, searchQuery };
  return navigateTo(to, options);
}

/** Cmd+[: one press, one Back. */
export async function pressBackKey(): Promise<void> {
  const target = get(backKeyTarget);
  if (target === 'job') return goToJobSessionBackTarget();
  if (target === 'desk') return goBackOnDesk();
}
