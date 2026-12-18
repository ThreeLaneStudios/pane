/**
 * deskNotice.ts: #916 (part of #799), spec `docs/spec/home-views.md` §42.5.
 *
 * One short message shown in a small box in the bottom right corner of the Desk, with a close button, such as "Moved to Trash"
 * after the open note is trashed. It stays until the user closes it or the
 * Desk's view changes. There is no timer.
 */
import { get, writable } from 'svelte/store';
import type { CanvasViewType } from '$lib/stores/canvas';

export interface DeskNotice {
  message: string;
  /** The Desk view the message belongs to. Any other view clears it. */
  view: CanvasViewType;
}

export const deskNotice = writable<DeskNotice | null>(null);

export function showDeskNotice(message: string, view: CanvasViewType): void {
  console.log('[DESK-NOTICE] Show:', message, 'on', view);
  deskNotice.set({ message, view });
}

export function clearDeskNotice(): void {
  deskNotice.set(null);
}

/** Clears the message when the Desk now shows a view other than its own. */
export function keepDeskNoticeOnlyOn(view: CanvasViewType): void {
  const notice = get(deskNotice);
  if (notice && notice.view !== view) deskNotice.set(null);
}
