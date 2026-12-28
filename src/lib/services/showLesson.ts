/**
 * showLesson.ts: #1330, spec `docs/spec/onboarding.md` §6.8.
 *
 * Puts a lesson of the Pane Help tour on screen. `showLesson` scrolls the chat to its message and leaves
 * the Desk; `ChatPanel` does the scroll, from the anchor set here. `openLessonDesk` puts the current
 * lesson's screen on the Desk and leaves the chat. Neither moves the tour. The lesson file names the screen.
 */
import { get, writable } from 'svelte/store';
import * as api from '$lib/api';
import { receiptAnchor } from '$lib/jobReceipt';
import { claimDesk } from '$lib/services/deskClaim';
import { navigateTo, type NavigateDestination, type NavigateOptions } from '$lib/services/navigation';
import { cancelPendingSelection } from '$lib/services/noteService';
import { openSessionInChat } from '$lib/services/openInChat';
import { showOnDesk } from '$lib/services/openPlace';
import { activeChatThreadId, activeNote, chatSidebarOpen, projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { isOfferedProject } from '$lib/utils/sessionGroupOptions';

export async function showLesson(tour: api.HelpTourState, lessonId: string): Promise<void> {
  const sessionId = tour.session_id;
  if (!sessionId) throw new Error('The help tour has no session to open.');
  console.log('[HELP-TOUR] Showing a lesson in the chat:', lessonId);
  if (get(activeChatThreadId) !== sessionId) {
    await openSessionInChat(await api.switchSession(sessionId));
    // The user went elsewhere while the session was opening.
    if (get(activeChatThreadId) !== sessionId) return;
  }
  chatSidebarOpen.set(true);
  // The id `help_tour.rs` saves a lesson's message under.
  receiptAnchor.set({ sessionId, messageId: `help-${sessionId}-${lessonId}`, lesson: true });
}

/** Why the lesson's screen could not be opened, for the lesson bar. */
export const lessonDeskError = writable<string | null>(null);

/** The chat has its messages, so a move of the Desk leaves them and their paging as they are. */
const KEEP_CHAT: NavigateOptions = { skipMessageLoad: true, clearMessages: false };

/**
 * Opens the current lesson's screen, or the lesson list for a finished tour. Nothing moves unless the
 * tour's session is the open one. `listIfUnchanged` is for a Desk with nothing on it yet (a launch).
 * A failure is recorded in `lessonDeskError` and never thrown.
 */
export async function openLessonDesk(tour: api.HelpTourState, { listIfUnchanged = false } = {}): Promise<void> {
  lessonDeskError.set(null);
  const named = tour.status === 'done' ? 'lessons' : tour.lessons.find((lesson) => lesson.current)?.desk;
  const screen = named === 'unchanged' && listIfUnchanged ? 'lessons' : named;
  if (!screen || screen === 'unchanged' || get(activeChatThreadId) !== tour.session_id) return;
  console.log('[HELP-TOUR] Opening the lesson\'s screen:', screen);
  const isNewest = claimDesk();
  try {
    let board: string | null = null;
    if (screen === 'project_board' && tour.desk_project_id) {
      const id = tour.desk_project_id;
      // The board and the band name the project from the page's list, which may not hold it yet.
      if (!get(projects).some((project) => project.id === id)) projects.set(await api.listProjects());
      // The user clicked something else, or opened another session, while it loaded.
      if (!isNewest() || get(activeChatThreadId) !== tour.session_id) return;
      if (get(projects).some((project) => project.id === id && isOfferedProject(project))) board = id;
    }
    if (get(canvasState).view === 'note_editor') {
      cancelPendingSelection();
      activeNote.set(null);
    }
    if (board) {
      await showOnDesk(board, KEEP_CHAT);
      return;
    }
    const to: NavigateDestination = { view: screen === 'lessons' ? 'getting_started' : screen === 'jobs' ? 'jobs' : 'project_list' };
    await navigateTo(to, KEEP_CHAT);
  } catch (e) {
    console.error('[HELP-TOUR] Could not open the lesson\'s screen:', screen, e);
    lessonDeskError.set(e instanceof Error ? e.message : String(e));
  }
}
