/**
 * openInChat.ts: #904 (part of #799), spec `docs/spec/home-views.md` §42.12
 * (ADR-0072).
 *
 * Opening a job's session switches the chat to it and leaves the Desk as it
 * is. This is the one way to put a given session in the chat: the Jobs row
 * (`scheduledPanel.ts`), the bell (`NotificationPanel.svelte`), the job
 * receipt (`JobReceipt.svelte`), the back action (`jobSessionBack.ts`), and
 * "Just Start Chatting" (`AgentCreateOverlay.svelte`) all call it.
 *
 * The caller sends `switch_session` first (so it can read the previous
 * session for the back target) and hands over the `Session` it got back.
 * This function never sends `switch_session` again, never writes
 * `canvasState` (except to leave Settings, below), and never clears
 * `jobSessionBackTarget`.
 *
 * Settings is the one view with no ChatSidebar mounted (`+page.svelte`), so
 * from there it closes Settings and shows Home through `navigateTo`, which
 * keeps the session this function has just put in the stores.
 */
import { get } from 'svelte/store';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, chatSidebarOpen } from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';
import * as api from '$lib/api';
import type { Session } from '$lib/types';
import { rememberOpenSession } from '$lib/services/openSession';
import { navigateTo, beginChatChange, isLatestChatChange, loadVisibleMessages } from '$lib/services/navigation';

export async function openSessionInChat(session: Session): Promise<void> {
  console.log('[OPEN-IN-CHAT] Opening session in the chat:', session.id, 'origin:', session.origin ?? null);
  // Taken first: a Desk navigation or an earlier open still in flight stops
  // before it touches the chat.
  const gen = beginChatChange();

  // The same three stores `navigateTo` mirrors for a session it opens.
  activeChatThreadId.set(session.id);
  activeSessionOrigin.set(session.origin ?? null);
  activeSessionProjectId.set(session.project_id ?? null);
  // #899: job sessions are skipped, so launch never reopens one.
  rememberOpenSession(session);
  // #3166 C58: the header's session, from the session already in hand.
  sessionStore.setActiveSessionFromSwitch(session);
  // A folded chat unfolds (Matt's ruling on #904). No-op on Home.
  chatSidebarOpen.set(true);

  if (get(canvasState).view === 'settings') {
    console.log('[OPEN-IN-CHAT] Leaving Settings for Home with session:', session.id);
    await navigateTo({ view: 'home' });
    return;
  }

  // The finished-bell gate (§36.7): the backend must know this session is
  // on screen, or it rings for a session the user is watching.
  try {
    await api.setViewingSession(session.id);
  } catch (e) {
    console.warn('[OPEN-IN-CHAT] setViewingSession failed (non-fatal — notification gating may be stale):', e);
  }
  if (!isLatestChatChange(gen)) {
    console.log('[OPEN-IN-CHAT] Superseded before loading messages:', session.id);
    return;
  }

  const messages = await loadVisibleMessages(session.id);
  if (!isLatestChatChange(gen)) {
    console.log('[OPEN-IN-CHAT] Superseded after loading messages:', session.id);
    return;
  }

  // ChatSidebar is mounted on every view but Settings (folded or not), and
  // takes the messages from the same event `navigateTo` sends.
  window.dispatchEvent(new CustomEvent('pane-navigation-complete', {
    detail: {
      threadId: session.id,
      messages,
      shouldClearMessages: true,
      shouldLoadMessages: true,
    },
  }));
  console.log('[OPEN-IN-CHAT] Session open in the chat:', session.id, 'messages:', messages.length);
}
