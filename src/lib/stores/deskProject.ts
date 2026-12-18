/**
 * deskProject.ts: #1139 PR 1 (part of #799). The one answer to "which project
 * is on the Desk", used by Cmd+N and by DeskNote.
 *
 * A note on the Desk names its own project (the note may belong to a project
 * other than `$activeProject`: opening a note does not set it). The board names
 * the context's. Any other view names none.
 */
import type { CanvasState } from '$lib/stores/canvas';
import type { NoteContent } from '$lib/types';

export function deskProjectId(state: CanvasState, note: NoteContent | null): string | undefined {
  if (state.view === 'note_editor') {
    return note ? (note.meta?.project_id || undefined) : state.context.projectId;
  }
  if (state.view === 'kanban') return state.context.projectId;
  return undefined;
}
