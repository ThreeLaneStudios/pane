/**
 * settingsDeepLink.ts — §41.9, build PR 4c-2 (#553).
 *
 * The consent card's "Settings › Connections" link opens Settings on the
 * Connections tab, at the screen of the request's own connection. Settings
 * keeps its tab, and ConnectionsPanel its selected connection, as local
 * state, so the link hands them both a one-shot request through this store:
 *
 *   - `Settings.svelte` switches to the requested tab whenever a request is
 *     set (on mount, or while it is already open).
 *   - `ConnectionsPanel.svelte` opens the named connection once its list has
 *     loaded (or the list itself, when the connection is gone) and then
 *     clears the request.
 *
 * In-memory UI state only: no command, no write. The connection id comes
 * from the request row Pane wrote, never from message text.
 */
import { writable } from 'svelte/store';

export interface SettingsDeepLink {
  tab: 'connections';
  /** The connection whose screen to open; `null` opens the list. */
  connectionId: string | null;
}

export const settingsDeepLink = writable<SettingsDeepLink | null>(null);

/** Ask Settings to open a connection's screen. The caller then navigates to Settings. */
export function requestConnectionScreen(connectionId: string | null): void {
  settingsDeepLink.set({ tab: 'connections', connectionId });
}
