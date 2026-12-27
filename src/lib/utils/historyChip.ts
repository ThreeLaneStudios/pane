/**
 * historyChip.ts: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
 *
 * What a history chip reads, says, and sends. The target comes from one place: the `opened` object
 * Pane saved on the reply's tool call, which is the view the done event carried. Nothing is read
 * from the reply, from what a tool returned, or from the arguments the model typed.
 *
 * An offer (#1215) is the button for a target a project's session was not shown: the same object, saved
 * on the call as `offered`.
 */
import { get } from 'svelte/store';
import * as api from '$lib/api';
import deskViews from '$lib/stores/deskViews.json';
import { helpTour } from '$lib/stores/helpTour';
import { ENTITY_CATEGORY, ENTITY_NOTE, ENTITY_SHEET, subscribeDataChanged } from '$lib/refreshEvent';
import { boardTabFolders, effectiveBoardFolder } from '$lib/utils/boardFolderFilter';
import { PAGE_TITLES } from '$lib/utils/deskPageTitles';
import { dueDateLabel, dueDatePill, dueTitle, isDueDate } from '$lib/utils/dueTodayGroups';
import { decideNavigationAction, type NavigateStreamPayload } from '$lib/utils/navigationDispatch';
import type { CategoryWithColor, Project } from '$lib/types';

/** The saved `opened` object: the navigate payload, and a created or opened note's title. */
export type OpenedPayload = NavigateStreamPayload & { note_title?: string };

export interface ChipTarget {
  view: string;
  projectId?: string;
  noteId?: string;
  folderId?: string;
  date?: string;
  saved: OpenedPayload;
}

/** The fields of a note (`get_note_ref`) a chip reads. */
export interface ChipNote {
  title?: string;
  project_id?: string;
  folder_id?: string | null;
  note_type?: string | null;
  deleted_at?: string | null;
}

export type ChipIcon = 'board' | 'note' | 'sheet' | 'due' | 'all-projects' | 'all-tasks' | 'trash' | 'jobs' | 'getting-started';

interface LabelInput {
  target: ChipTarget;
  projects: Project[];
  note: ChipNote | null;
  now: Date;
}

export type ChipRule =
  | 'none'
  | { icon: (note: ChipNote | null) => ChipIcon; label: (input: LabelInput) => string };

/** A project or folder's live name, else the name saved with the reply. */
function liveName(projects: Project[], id: string | undefined, saved: string | undefined): string {
  return projects.find((p) => p.id === id)?.name ?? saved ?? '';
}

/** The chip's folder, unless the loaded projects say the board has no such tab any more. */
export function folderStillThere(target: Pick<ChipTarget, 'projectId' | 'folderId'>, projects: Project[]): string | undefined {
  if (!target.folderId) return undefined;
  if (!projects.some((p) => p.id === target.projectId)) return target.folderId;
  return effectiveBoardFolder(target.folderId, boardTabFolders(projects, target.projectId)) ?? undefined;
}

const projectName = ({ target, projects }: LabelInput) =>
  liveName(projects, target.projectId, target.saved.project_name);

const page = (view: string, icon: ChipIcon): ChipRule => ({ icon: () => icon, label: () => PAGE_TITLES[view] });

/**
 * The one list of what a chip says for each view. A view in `deskViews.json`, or a page title,
 * with no entry here fails `historyChip.test.ts`.
 */
export const CHIP_RULES: Record<string, ChipRule> = {
  kanban: {
    icon: () => 'board',
    label: (input) => {
      const folderId = folderStillThere(input.target, input.projects);
      const name = projectName(input);
      return folderId ? `${name} › ${liveName(input.projects, folderId, input.target.saved.folder_name)}` : name;
    },
  },
  note_editor: {
    icon: (note) => (note?.note_type === 'sheet' ? 'sheet' : 'note'),
    label: ({ target, note }) => note?.title || target.saved.note_title || 'Untitled',
  },
  project_config: { icon: () => 'board', label: (input) => `${projectName(input)} › Project settings` },
  due_today: {
    icon: () => 'due',
    label: ({ target, now }) => `${dueTitle(target.date ?? '', now)} › ${dueDateLabel(target.date)}`,
  },
  project_list: page('project_list', 'all-projects'),
  all_tasks: page('all_tasks', 'all-tasks'),
  trash: page('trash', 'trash'),
  jobs: page('jobs', 'jobs'),
  // #1303: the title is the lesson file's, so it is read from the tour, never typed here.
  getting_started: { icon: () => 'getting-started', label: () => get(helpTour).tour?.list_title ?? '' },
  search_results: 'none',
  home: 'none',
  settings: 'none',
};

export function missingChipRules(views: string[]): string[] {
  return views.filter((view) => !Object.hasOwn(CHIP_RULES, view));
}

/** True when the view shows something from a project (`deskViews.json`'s `project` flag). */
export function chipNeedsProject(view: string): boolean {
  return deskViews.views.some((v) => v.view === view && v.project);
}

function ruleFor(view: string): Exclude<ChipRule, 'none'> | null {
  const rule = Object.hasOwn(CHIP_RULES, view) ? CHIP_RULES[view] : 'none';
  return rule === 'none' ? null : rule;
}

function targetOf(saved: OpenedPayload): ChipTarget | null {
  const decision = decideNavigationAction(saved);
  let target: ChipTarget;
  switch (decision.kind) {
    case 'open_note':
      target = { view: 'note_editor', projectId: decision.projectId, noteId: decision.noteId, folderId: decision.folderId, saved };
      break;
    case 'open_project':
      target = { view: decision.view, projectId: decision.projectId, folderId: decision.folderId, saved };
      break;
    case 'open_view':
      target = { view: decision.view, date: decision.date, saved };
      break;
    default:
      return null;
  }
  if (!ruleFor(target.view)) return null;
  return chipNeedsProject(target.view) && !target.projectId ? null : target;
}

/** The targets saved under `key` on a reply's `tool_calls`, in order. */
function savedTargets(toolCalls: string | null | undefined, key: 'opened' | 'offered'): OpenedPayload[] {
  if (!toolCalls) return [];
  let calls: unknown;
  try {
    calls = JSON.parse(toolCalls);
  } catch (e) {
    console.warn('[HISTORY-CHIP] Saved tool calls are not JSON:', e);
    return [];
  }
  if (!Array.isArray(calls)) return [];
  return calls.map((c) => c?.[key]).filter((saved) => saved && typeof saved === 'object');
}

/** The chip for a reply's saved `tool_calls`, or null for a reply that opened nothing. */
export function readOpened(toolCalls: string | null | undefined): ChipTarget | null {
  const saved = savedTargets(toolCalls, 'opened').at(-1);
  return saved ? targetOf(saved) : null;
}

/** The places a reply offers to go to: one for each project (or Home), with what was asked for first in it. */
export function readOffers(toolCalls: string | null | undefined): ChipTarget[] {
  const offers = new Map<string, ChipTarget>();
  for (const saved of savedTargets(toolCalls, 'offered')) {
    const target = saved.view === 'home' ? { view: 'home', saved } : targetOf(saved);
    const place = target?.projectId ?? target?.view;
    if (!target || !place || !(target.projectId || target.view === 'home')) continue;
    if (!offers.has(place)) offers.set(place, target);
  }
  return [...offers.values()];
}

/** An offer's words: they name the place, not the item. */
export function offerLabel(target: ChipTarget, projects: Project[], note: ChipNote | null): string {
  if (target.view === 'home') return 'Go to Home';
  return `Open ${liveName(projects, note?.project_id ?? target.projectId, target.saved.project_name)}`;
}

export function chipLabel(target: ChipTarget, projects: Project[], note: ChipNote | null, now: Date): string {
  return ruleFor(target.view)?.label({ target, projects, note, now }) ?? '';
}

/** Something the Desk showed, for its Back button (#1222). The names are the ones it had then. */
export interface DeskPlace {
  view: string;
  projectId?: string;
  projectName?: string;
  noteId?: string;
  noteTitle?: string;
  folderId?: string;
  date?: string;
  searchQuery?: string;
}

/** The words on the Desk's Back: the chip's, but a board is its project's name alone, and the due list is short. */
export function placeWords(place: DeskPlace, projects: Project[], now: Date): string {
  const { view, projectId, date } = place;
  if (view === 'kanban') return liveName(projects, projectId, place.projectName);
  if (view === 'due_today') {
    const title = dueTitle(date ?? '', now);
    return title === 'Due' && isDueDate(date) ? `${title} ${dueDatePill(date)}` : title;
  }
  const target = { ...place, saved: { project_name: place.projectName, note_title: place.noteTitle } };
  return PAGE_TITLES[view] ?? chipLabel(target, projects, null, now);
}

export function chipIcon(target: ChipTarget, note: ChipNote | null): ChipIcon {
  return ruleFor(target.view)!.icon(note);
}

/** True while the Desk shows exactly what the chip would open. */
export function isShowing(
  target: ChipTarget,
  desk: { view: string; context: { projectId?: string; noteId?: string; folderId?: string; date?: string } },
  projects: Project[],
): boolean {
  if (desk.view !== target.view) return false;
  if (target.noteId) return desk.context.noteId === target.noteId;
  if (target.date) return desk.context.date === target.date;
  if (!chipNeedsProject(target.view)) return true;
  if (desk.context.projectId !== target.projectId) return false;
  if (target.view !== 'kanban') return true;
  return (desk.context.folderId || undefined) === folderStillThere(target, projects);
}

/** The `navigate` payload a click sends down the agent's own path, with live names and places. */
export function chipNavigation(target: ChipTarget, projects: Project[], note: ChipNote | null): OpenedPayload {
  if (target.noteId) {
    const projectId = note?.project_id ?? target.projectId;
    const folderId = note ? note.folder_id || undefined : target.folderId;
    const moved = projectId !== target.projectId;
    return {
      note_id: target.noteId,
      project_id: projectId,
      project_name: liveName(projects, projectId, moved ? undefined : target.saved.project_name),
      ...(folderId ? { folder_id: folderId, folder_name: liveName(projects, folderId, target.saved.folder_name) } : {}),
      note_title: note?.title || target.saved.note_title,
    };
  }
  if (target.projectId) {
    const folderId = folderStillThere(target, projects);
    return {
      view: target.view,
      project_id: target.projectId,
      project_name: liveName(projects, target.projectId, target.saved.project_name),
      ...(folderId ? { folder_id: folderId, folder_name: liveName(projects, folderId, target.saved.folder_name) } : {}),
    };
  }
  return { view: target.view, ...(target.date ? { date: target.date } : {}) };
}

// === The note and category reads, shared by every chip ===

/** What `get_note_ref` says when the note's row is gone, the same words as `get_note_meta` (pinned by a test). */
export const NOTE_NOT_FOUND = 'Note not found';

export type NoteLookup = { state: 'found'; note: ChipNote } | { state: 'gone' } | { state: 'unknown' };

const noteLookups = new Map<string, Promise<NoteLookup>>();
let categoryRead: Promise<CategoryWithColor[] | null> | null = null;
let listening = false;

/**
 * Drops a cached answer when a data change names it. A chip calls this before it subscribes, so the
 * answer is dropped before the chip's own handler asks again.
 */
export function forgetOnDataChange(): void {
  if (listening) return;
  listening = true;
  subscribeDataChanged((payload) => {
    if (payload.entity_type === ENTITY_CATEGORY) categoryRead = null;
    if (payload.entity_type === ENTITY_NOTE || payload.entity_type === ENTITY_SHEET) noteLookups.delete(payload.entity_id);
  }).catch((e) => console.warn('[HISTORY-CHIP] Could not listen for data changes:', e));
}

async function readNote(noteId: string): Promise<NoteLookup> {
  try {
    const note: ChipNote = await api.getNoteRef(noteId);
    return note.deleted_at ? { state: 'gone' } : { state: 'found', note };
  } catch (e) {
    if ((e instanceof Error ? e.message : String(e)) === NOTE_NOT_FOUND) return { state: 'gone' };
    console.warn('[HISTORY-CHIP] Could not check the note:', noteId, e);
    return { state: 'unknown' };
  }
}

/** One lookup per note until it changes; `fresh` asks again (every click does). */
export function lookupNote(noteId: string, fresh = false): Promise<NoteLookup> {
  forgetOnDataChange();
  const cached = noteLookups.get(noteId);
  if (cached && !fresh) return cached;
  const read = readNote(noteId);
  noteLookups.set(noteId, read);
  // A failure is not an answer: the next ask reads again.
  read.then((result) => {
    if (result.state === 'unknown' && noteLookups.get(noteId) === read) noteLookups.delete(noteId);
  });
  return read;
}

/** The left menu's category colors. Null when they could not be read. */
export function readCategories(): Promise<CategoryWithColor[] | null> {
  forgetOnDataChange();
  categoryRead ??= api.listCategories().catch((e) => {
    console.warn('[HISTORY-CHIP] Could not load categories for the dot:', e);
    categoryRead = null;
    return null;
  });
  return categoryRead;
}

/** The latest click wins: an earlier chip's slower check must not move the Desk after it. */
let latestClick = 0;
export const nextChipClick = () => ++latestClick;
export const isLatestChipClick = (click: number) => click === latestClick;

/** Test-only: forget every cached read and the one listener. */
export function _resetHistoryChipCachesForTest(): void {
  noteLookups.clear();
  categoryRead = null;
  listening = false;
}
