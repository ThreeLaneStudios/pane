/**
 * pendingSubtaskHighlight.ts: #919 (part of #799), spec `docs/spec/home-views.md`
 * §42.5 (subtask bullet) and `docs/spec/note-components.md` §31.2.2.
 *
 * STUB (#919): neutral bodies, replaced in the build commit.
 */
import { writable } from 'svelte/store';

export interface SubtaskHighlightRequest {
  noteId: string;
  subtaskId: string;
}

export const pendingSubtaskHighlight = writable<SubtaskHighlightRequest | null>(null);

export function requestSubtaskHighlight(_noteId: string, _subtaskId: string): void {}

export function clearSubtaskHighlight(): void {}
