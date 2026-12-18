// #918: the quick switcher opens a picked note straight on the Desk, with one navigation.
//
// The old handler mounted the folder view, waited 500 ms, then sent a
// `pane-select-note` event. Nothing here waits: `navigateTo` finds the note's
// project itself (the search hits carry only a project name, no id), and a note
// that cannot be loaded shows the Desk's own load-failed message.
//
// Extracted so the test calls the real function, not a copy. It calls
// `navigateTo` by name so the user-reachable-views scan sees this site.
import type { NoteMeta } from '$lib/types';
import { navigateTo } from '$lib/services/navigation';

export async function openNoteFromSwitcher(note: NoteMeta): Promise<void> {
  const noteId = note.id || note.slug;
  console.log('[QUICK-SWITCHER] Open note on the Desk:', noteId);
  try {
    await navigateTo({
      view: 'note_editor',
      noteId,
      ...(note.project_id ? { projectId: note.project_id } : {})
    });
  } catch (e) {
    console.error('[QUICK-SWITCHER] Failed to open note:', noteId, e);
  }
}
