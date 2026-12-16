/**
 * openSessionRecord.ts: #905 piece 905a (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The `Session` record of the session open in the chat. The chat reads the
 * lock banner and the bound agent's name from it on every page.
 *
 * It is taken from `sessionStore.activeSession` while that holds the open
 * thread (`openSessionInChat` and `navigateTo`'s launch write both in one
 * synchronous run), and kept until the thread changes. `sessionStore`'s
 * `activeSession` can later be overwritten by a `loadSessions` call for
 * another session (the project header reloads its list); the record is not.
 * A job session is in no list and has no read-by-id command, so this record
 * is the only place its `Session` is kept.
 */
import { get, writable } from 'svelte/store';
import type { Session } from '$lib/types';

export const openSessionRecord = writable<Session | null>(null);

/**
 * Keep the record in step with the open thread. Takes `active` when it is
 * the open thread (including a newer copy of the same session). Clears the
 * record when the thread is something else. Otherwise leaves it alone.
 */
export function syncOpenSessionRecord(threadId: string | null, active: Session | null): void {
  const current = get(openSessionRecord);
  if (threadId && active && active.id === threadId) {
    if (current !== active) openSessionRecord.set(active);
    return;
  }
  if (current && current.id !== threadId) {
    openSessionRecord.set(null);
  }
}
