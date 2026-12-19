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
