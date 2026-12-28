/**
 * openHelpTour.ts: #1305, spec `docs/spec/onboarding.md` §6.5.
 *
 * Lands the user in the Pane Help session with "Getting started" beside the chat, or, mid tour, the
 * current lesson's screen (#1330). The session is
 * opened by its own id: at launch the page has already opened another Home session behind setup,
 * and a Desk navigation keeps whatever session is open.
 */
import * as api from '$lib/api';
import { navigateTo } from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { openLessonDesk } from '$lib/services/showLesson';
import { refreshHelpTour } from '$lib/stores/helpTour';

export async function openHelpTour(tour: api.HelpTourState): Promise<void> {
  if (!tour.session_id) throw new Error('The help tour has no session to open.');
  console.log('[HELP-TOUR] Opening the tour session:', tour.session_id);
  await openSessionInChat(await api.switchSession(tour.session_id));
  await navigateTo({ view: 'getting_started' });
  await refreshHelpTour();
  if (tour.status === 'active') await openLessonDesk(tour);
}
