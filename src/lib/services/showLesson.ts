/**
 * showLesson.ts: #1330, spec `docs/spec/onboarding.md` §6.8.
 *
 * Puts a lesson of the Pane Help tour on screen in the chat. The Desk and the tour are left as they
 * are. `ChatPanel` does the scroll, from the anchor set here.
 */
import { get } from 'svelte/store';
import * as api from '$lib/api';
import { receiptAnchor } from '$lib/jobReceipt';
import { openSessionInChat } from '$lib/services/openInChat';
import { activeChatThreadId, chatSidebarOpen } from '$lib/stores/app';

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
