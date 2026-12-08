/**
 * connectionChangeSignal.ts (#740 PR 3b). STUB: filled in by the fix commit.
 */

export const CONNECTIONS_CHANGED_EVENT = 'pane-connections-changed';

export function subscribeConnectionChanges(_handler: (runtimeType: string) => void): () => void {
  return () => {};
}

export interface LatestOnly {
  next(): number;
  isCurrent(token: number): boolean;
  invalidate(): void;
}

export function createLatestOnly(): LatestOnly {
  return { next: () => 0, isCurrent: () => true, invalidate: () => {} };
}
