/**
 * sessionReadOnlyCheck.ts — shared read-only/lock computation for a session's
 * bound agent (D22, #2649 family).
 *
 * Extracted from SessionDropdownHeader.svelte:191-234 (the `boundAgent` /
 * `bindingUnavailableReason` derivation) so surfaces that don't mount
 * SessionDropdownHeader — namely Home (`ChatSidebar.svelte`, `$activeProject
 * === null`) — can still compute the same lock state and render
 * `ReadOnlySessionNotice` + disable the composer.
 *
 * ADR-0063 D6 rule this mirrors exactly: read-only fires ONLY when the bound
 * agent is inactive, OR its runtime is genuinely disconnected. Both
 * `SessionDropdownHeader` and `ChatSidebar` MUST call this same function so
 * the two surfaces can never disagree on whether a session is locked.
 *
 * Do not duplicate this logic inline anywhere else — call this function.
 */

import { getAgents, listRuntimeConnections } from '$lib/api';
import type { RuntimeConnectionInfo } from '$lib/api';
import type { Agent, Session } from '$lib/types';

export interface SessionReadOnlyState {
  reason: 'agent' | 'provider';
  agent: Agent;
}

/**
 * Resolves the given session's bound agent from an already-fetched agent
 * list. Mirrors `SessionDropdownHeader.svelte`'s `boundAgent` derivation
 * (`activeSession.agent_id` → `allAgents.find(...)`) exactly — pass the full,
 * UNFILTERED agent list (i.e. `getAgents()`'s raw result, which includes
 * inactive agents) or this will silently fail to find deactivated bindings.
 */
export function resolveBoundAgent(session: Session | null, allAgents: Agent[]): Agent | null {
  if (!session?.agent_id) return null;
  return allAgents.find(a => a.id === session.agent_id) ?? null;
}

/**
 * Mirrors `SessionDropdownHeader.svelte`'s `bindingUnavailableReason`
 * derivation exactly (ADR-0063 D6):
 *   - No bound agent → not read-only (null).
 *   - Bound agent inactive (`is_active === false`) → 'agent'.
 *   - Bound agent active but its own runtime is genuinely disconnected → 'provider'.
 *   - Unpinned legacy agent (no runtime_type/runtime_ref) → not read-only yet (D4.3).
 */
/**
 * The runtime a bound agent talks through: 'openclaw' for a paired OC agent
 * (`runtime_ref` set), else its `runtime_type`. Null for an unpinned legacy
 * agent. Used to match a connection-changed event to a session (#740).
 */
export function agentRuntimeType(agent: Agent | null): string | null {
  if (!agent) return null;
  return agent.runtime_ref != null ? 'openclaw' : (agent.runtime_type ?? null);
}

export function computeBindingUnavailableReason(
  boundAgent: Agent | null,
  runtimeConnections: RuntimeConnectionInfo[]
): 'agent' | 'provider' | null {
  if (!boundAgent) return null;
  if (!boundAgent.is_active) return 'agent';
  const runtimeType = boundAgent.runtime_ref != null ? 'openclaw' : boundAgent.runtime_type;
  if (!runtimeType) return null; // unpinned legacy agent — no runtime to check yet (D4.3)
  const connection = runtimeConnections.find(c => c.runtime_type === runtimeType);
  // #740: "Pane could not tell" (key-store read error, timeout, panic) is NOT a
  // disconnect. Check status_unknown BEFORE connected; missing means false.
  if (connection?.status_unknown) return null;
  if (connection && !connection.connected) return 'provider';
  return null;
}

/**
 * #740: true when the bound agent's runtime row says Pane could not tell
 * whether credentials exist (`status_unknown`). Callers re-check on true.
 */
export function isBindingStatusUnknown(
  boundAgent: Agent | null,
  runtimeConnections: RuntimeConnectionInfo[]
): boolean {
  if (!boundAgent || !boundAgent.is_active) return false;
  const runtimeType = boundAgent.runtime_ref != null ? 'openclaw' : boundAgent.runtime_type;
  if (!runtimeType) return false;
  return runtimeConnections.find(c => c.runtime_type === runtimeType)?.status_unknown === true;
}

export interface SessionLockCheckResult {
  state: SessionReadOnlyState | null;
  /** True when the answer was "could not tell"; the caller should re-check. */
  unknown: boolean;
}

/**
 * Full end-to-end check: fetches agents + runtime connections, resolves the
 * session's bound agent, and returns the lock state plus whether the answer was
 * "unknown" (#740). `state` is null when the session is not locked, including
 * when the status is unknown.
 */
export async function checkSessionLock(session: Session | null): Promise<SessionLockCheckResult> {
  if (!session?.agent_id) return { state: null, unknown: false };
  try {
    const [allAgents, runtimeConnections] = await Promise.all([getAgents(), listRuntimeConnections()]);
    const boundAgent = resolveBoundAgent(session, allAgents);
    const reason = computeBindingUnavailableReason(boundAgent, runtimeConnections);
    if (reason && boundAgent) {
      return { state: { reason, agent: boundAgent }, unknown: false };
    }
    return { state: null, unknown: isBindingStatusUnknown(boundAgent, runtimeConnections) };
  } catch (e) {
    console.error('[sessionReadOnlyCheck] failed to compute read-only state:', e);
    return { state: null, unknown: false };
  }
}

/**
 * Single entry point returning only the lock state (or `null` if not locked).
 * `SessionDropdownHeader` and `ChatSidebar` (Home) share the same computation.
 */
export async function checkSessionReadOnly(session: Session | null): Promise<SessionReadOnlyState | null> {
  return (await checkSessionLock(session)).state;
}

/** #740: total checks in one chain (the first plus the retries), then stop. */
export const LOCK_RECHECK_MAX_TRIES = 3;
/** #740: gap between a check that came back unknown and the next one. */
export const LOCK_RECHECK_DELAY_MS = 3000;

export interface LockRecheckOptions {
  /** Defaults to `checkSessionLock`; injectable for tests. */
  check?: (session: Session) => Promise<SessionLockCheckResult>;
  /** Receives the lock state to show (null = not locked). Called only for current results. */
  apply: (state: SessionReadOnlyState | null) => void;
  /** The thread the host is showing now; a result for another thread is dropped. */
  getThreadId: () => string | null;
}

export interface LockRecheck {
  /**
   * Start a fresh chain for `session` (attempt 0, full budget). Cancels any
   * pending retry and supersedes any in-flight check. Safe to call from a
   * thread change, a retry, or (PR 3b) a connection-changed event.
   */
  run(session: Session): void;
  /** Clear the timer and drop any in-flight result (unmount, session cleared). */
  cancel(): void;
}

/**
 * Bounded, stale-safe lock re-check (#740). Guard = monotonically increasing
 * counter token PLUS the thread check, so two checks on the same thread (a
 * retry and a later event) cannot race. One timer handle at most. No
 * open-ended polling: a chain makes at most LOCK_RECHECK_MAX_TRIES checks.
 * It never touches the agent roster or the speaker label (#2604).
 */
export function createLockRecheck(opts: LockRecheckOptions): LockRecheck {
  const check = opts.check ?? checkSessionLock;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  async function attempt(session: Session, tries: number, token: number) {
    const threadId = opts.getThreadId();
    const result = await check(session);
    if (token !== seq || opts.getThreadId() !== threadId || session.id !== threadId) return;
    opts.apply(result.state);
    if (result.unknown && tries + 1 < LOCK_RECHECK_MAX_TRIES) {
      timer = setTimeout(() => {
        timer = null;
        if (token !== seq) return;
        void attempt(session, tries + 1, token);
      }, LOCK_RECHECK_DELAY_MS);
    }
  }

  return {
    run(session) {
      clearTimer();
      void attempt(session, 0, ++seq);
    },
    cancel() {
      seq++;
      clearTimer();
    },
  };
}
