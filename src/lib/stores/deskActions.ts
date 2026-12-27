/**
 * deskActions.ts: #1139 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.3.
 *
 * The Desk's header band draws Board, New Sheet, New Note, and Project settings
 * for every project page, but it owns none of what they do. The page on the Desk
 * (the board or a note) registers the handlers it already has, and the band
 * calls them. Nothing moves out of the board, so no create handler is copied.
 *
 * `unregisterDeskActions` only clears the registration when the caller is still
 * the registered owner, so an old page's destroy cannot wipe the registration of
 * the page that replaced it when the Desk swaps one page for another in a tick.
 */
import { get, writable } from 'svelte/store';

export interface DeskActions {
  /** Board: leave the note for its project's board. Registered by the note view only. */
  board?: () => void;
  /** New Note, in the folder the page is looking at. */
  newNote?: () => void | Promise<void>;
  /** New Sheet, in the folder the page is looking at. */
  newSheet?: () => void | Promise<void>;
  /**
   * True while the page is making a sheet. The board has always disabled New
   * Sheet for that time; the band keeps doing so. It is a getter on the
   * registered object, so the band reads the page's own live flag. It is not a
   * new guard: the handler's own check is what stops a second create (#1116).
   */
  readonly newSheetBusy?: boolean;
  /** Project settings. */
  openSettings?: () => void | Promise<void>;
  /**
   * What the Board button reads. A note's way out is "Board". The project
   * settings page names its own: "Board" when it was opened from a board, else
   * "All Projects". A getter on the registered object, so the band reads the
   * page's live value (#1139 PR 3).
   */
  readonly boardLabel?: string;
  /**
   * The one action a page with no project brings to the band (New Project on
   * All Projects, Empty Trash on Trash). The page owns the handler and the
   * words; the band draws the button in its place at the right. A getter on the
   * registered object lets a page offer it only while it applies (#1139 PR 3).
   */
  readonly pageAction?: PageAction;
  /**
   * The title of a page with no project, when only the page knows it (#1203:
   * the due list's reads "Due today" or "Due"). A getter on the registered
   * object, so the band reads the page's live value.
   */
  readonly pageTitle?: string;
  /**
   * A few words the band draws at the right of a page with no project (#1303: "Lesson 3 of 12").
   * A getter on the registered object, so the band reads the page's live value.
   */
  readonly pageNote?: string;
}

export interface PageAction {
  label: string;
  run: () => void | Promise<void>;
  /** `primary` is the filled button, `danger` the red outline, `outline` the accent outline with a plus. Default `primary`. */
  kind?: 'primary' | 'danger' | 'outline';
}

interface Registration {
  owner: object;
  handlers: DeskActions;
}

export const deskActions = writable<Registration | null>(null);

/** The page on the Desk hands the band its handlers. A later registration replaces an earlier one. */
export function registerDeskActions(owner: object, handlers: DeskActions): void {
  deskActions.set({ owner, handlers });
}

/** Clears the registration only if `owner` still holds it. */
export function unregisterDeskActions(owner: object): void {
  if (get(deskActions)?.owner === owner) deskActions.set(null);
}
