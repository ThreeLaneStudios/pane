/**
 * deskNotice.ts: #916 (part of #799), spec `docs/spec/home-views.md` §42.5.
 *
 * One short message shown at the top of the Desk, such as "Moved to Trash"
 * after the open note is trashed. It stays until the user closes it or the
 * Desk's view changes. There is no timer.
 */
import { writable } from 'svelte/store';
import type { CanvasViewType } from '$lib/stores/canvas';

export interface DeskNotice {
  message: string;
  /** The Desk view the message belongs to. Any other view clears it. */
  view: CanvasViewType;
}

export const deskNotice = writable<DeskNotice | null>(null);

export function showDeskNotice(_message: string, _view: CanvasViewType): void {}

export function clearDeskNotice(): void {}

/** Clears the message when the Desk now shows a view other than its own. */
export function keepDeskNoticeOnlyOn(_view: CanvasViewType): void {}
