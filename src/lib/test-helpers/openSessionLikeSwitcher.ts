/**
 * Test helper (#905c): open a session in the chat the way the session
 * switcher does, in a test that mounts a real `ChatSidebar` with mocked
 * `$lib/api` and `sessionStore`.
 *
 * It mirrors `openSessionInChat` (`$lib/services/openInChat.ts`), the one open
 * path (#904): the same three stores, `rememberOpenSession`, the unfold, the
 * viewing-session call, the message load, and the `pane-navigation-complete`
 * event that `ChatSidebar` takes its messages from. `openSessionLikeSwitcher.test.ts`
 * runs this and the real function side by side and compares what each does.
 *
 * Why not call the real function: these tests mock `sessionStore` with objects
 * that have no `setActiveSessionFromSwitch`, and `vitest-setup.ts` replaces
 * `window` with a stub whose `dispatchEvent` does nothing, so the real event
 * never reaches the listener `ChatSidebar` registered. Two differences, both on
 * purpose:
 *  - `setActiveSessionFromSwitch` is called only when the (mocked) store has it.
 *  - The event is delivered with `globalThis.dispatchEvent`, to the listener
 *    registered through `window.addEventListener` (bound to `globalThis` in
 *    these tests' `beforeAll`).
 *
 * It does not clear `jobSessionBackTarget`: the switcher does that, before it
 * calls `openSessionInChat` (tested in `SessionSwitcher.test.ts`).
 */
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId, chatSidebarOpen } from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';
import * as api from '$lib/api';
import type { Session } from '$lib/types';
import { rememberOpenSession } from '$lib/services/openSession';
import { beginChatChange, isLatestChatChange, loadVisibleMessages } from '$lib/services/navigation';

export async function openSessionLikeSwitcher(session: Session | Record<string, unknown>): Promise<void> {
  const s = session as Session;
  const gen = beginChatChange();

  activeChatThreadId.set(s.id);
  activeSessionOrigin.set(s.origin ?? null);
  activeSessionProjectId.set(s.project_id ?? null);
  rememberOpenSession(s);
  const store = sessionStore as unknown as { setActiveSessionFromSwitch?: (x: Session) => void };
  store.setActiveSessionFromSwitch?.(s);
  chatSidebarOpen.set(true);

  try {
    await api.setViewingSession(s.id);
  } catch (e) {
    console.warn('[TEST-OPEN-SESSION] setViewingSession failed (non-fatal):', e);
  }
  if (!isLatestChatChange(gen)) return;

  const messages = await loadVisibleMessages(s.id);
  if (!isLatestChatChange(gen)) return;

  globalThis.dispatchEvent(new CustomEvent('pane-navigation-complete', {
    detail: { threadId: s.id, messages, shouldClearMessages: true, shouldLoadMessages: true },
  }));
}
