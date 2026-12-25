/**
 * deskClaim.ts: #1237 (part of #799), spec `docs/spec/home-views.md` §42.2. The newest click owns the Desk.
 *
 * Anything that writes the Desk after a wait claims it first and asks, after the wait, whether the claim
 * still holds. A newer claim ends it, and so does a change of the Desk's item by any writer, so leaving and
 * coming back still ends it. What is not a click runs `withoutClaim`, and ends nothing. This file imports
 * only the canvas store, so every writer can use it.
 */
import { canvasState, type CanvasState } from '$lib/stores/canvas';

/** What is on the Desk, as one string: the view, its project, and its note. A folder tab is not in it. */
export function deskItemKey({ view, context }: CanvasState): string {
  return [view, context.projectId ?? '', context.noteId ?? ''].join('|');
}

/** Claims and changes of item share one counter. */
let newest = 0;
let item: string | null = null;
let claimless = false;

function watchDesk(): void {
  // From the first claim on; nothing before it has a claim to end.
  if (item !== null) return;
  canvasState.subscribe((state) => {
    const key = deskItemKey(state);
    if (key === item) return;
    item = key;
    if (!claimless) newest++;
  });
}

/** Claims the Desk. The returned check is true until something newer has happened to it. */
export function claimDesk(): () => boolean {
  if (claimless) return deskUntouched();
  watchDesk();
  const mine = ++newest;
  return () => mine === newest;
}

/**
 * A check that takes no claim (#1250), for what is not a click, such as a finished reply: it cancels
 * nothing, and it is true until something newer than this moment has happened to the Desk.
 */
export function deskUntouched(): () => boolean {
  watchDesk();
  const mine = newest;
  return () => mine === newest;
}

/**
 * #1250: runs a Desk change that is not a click, so it ends no click still loading. Only what `run` does
 * before it first waits is covered: claims take no new number, and a change of item is not counted.
 */
export function withoutClaim<T>(run: () => T): T {
  claimless = true;
  try {
    return run();
  } finally {
    claimless = false;
  }
}
