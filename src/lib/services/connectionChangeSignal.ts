/**
 * connectionChangeSignal.ts (#740 PR 3b)
 *
 * One shared subscription to the backend's `pane-connections-changed` event
 * (payload exactly `{ runtime_type }`), plus a small latest-wins token for
 * async loads. Chat screens use it to re-check their lock when a provider
 * connection changes. It is separate from `pane-data-changed` on purpose.
 */

import { listen } from '@tauri-apps/api/event';

export const CONNECTIONS_CHANGED_EVENT = 'pane-connections-changed';

/**
 * Subscribe to connection changes. `handler` gets the changed runtime type.
 * Returns an unsubscribe function. Tauri's `listen` is async, so an
 * unsubscribe that runs before it resolves unlistens as soon as it does:
 * no listener is ever left behind.
 */
export function subscribeConnectionChanges(handler: (runtimeType: string) => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | null = null;

  listen<{ runtime_type: string }>(CONNECTIONS_CHANGED_EVENT, event => {
    if (stopped) return;
    const runtimeType = event?.payload?.runtime_type;
    if (typeof runtimeType === 'string') handler(runtimeType);
  })
    .then(fn => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(e => {
      console.error('[connectionChangeSignal] failed to listen for connection changes:', e);
    });

  return () => {
    if (stopped) return;
    stopped = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

export interface LatestOnly {
  /** Start a load; returns its token and makes every older token stale. */
  next(): number;
  isCurrent(token: number): boolean;
  /** Make every issued token stale (unmount). */
  invalidate(): void;
}

/** Counter token so only the newest of several overlapping loads is applied. */
export function createLatestOnly(): LatestOnly {
  let seq = 0;
  return {
    next: () => ++seq,
    isCurrent: token => token === seq,
    invalidate: () => {
      seq++;
    },
  };
}
