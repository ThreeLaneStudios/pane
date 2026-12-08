/**
 * #740 PR 2: "Pane could not tell" is not a lock. `status_unknown` is checked
 * BEFORE `connected`; a definite disconnect still locks. Also pins the bounded,
 * stale-safe re-check controller that Home (and later the connection-changed
 * listener) calls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('$lib/api', () => ({
  getAgents: vi.fn(),
  listRuntimeConnections: vi.fn(),
}));

import * as api from '$lib/api';
import {
  checkSessionReadOnly,
  computeBindingUnavailableReason,
  createLockRecheck,
  LOCK_RECHECK_MAX_TRIES,
  LOCK_RECHECK_DELAY_MS,
} from './sessionReadOnlyCheck';

function agent(over: Partial<any> = {}): any {
  return { id: 'a1', name: 'Lumen', is_active: true, runtime_type: 'openrouter', runtime_ref: null, ...over };
}
function conn(over: Partial<any> = {}): any {
  return { runtime_type: 'openrouter', connected: false, masked_credential: null, endpoint: null, error: 'No OpenRouter API key configured', configured_this_install: false, agents: [], ...over };
}
const session: any = { id: 's1', agent_id: 'a1' };

beforeEach(() => {
  vi.mocked(api.getAgents).mockResolvedValue([agent()]);
});

describe('computeBindingUnavailableReason / checkSessionReadOnly (#740)', () => {
  it('status_unknown with connected:false is not a lock', async () => {
    vi.mocked(api.listRuntimeConnections).mockResolvedValue([conn({ status_unknown: true })]);
    expect(computeBindingUnavailableReason(agent(), [conn({ status_unknown: true })])).toBeNull();
    expect(await checkSessionReadOnly(session)).toBeNull();
  });

  it('a definite disconnect (status_unknown:false) still locks as provider', async () => {
    vi.mocked(api.listRuntimeConnections).mockResolvedValue([conn({ status_unknown: false })]);
    expect((await checkSessionReadOnly(session))?.reason).toBe('provider');
  });

  it('a missing status_unknown is treated as false and still locks', () => {
    expect(computeBindingUnavailableReason(agent(), [conn()])).toBe('provider');
  });
});

describe('createLockRecheck (#740)', () => {
  type R = { state: any; unknown: boolean };
  const UNKNOWN: R = { state: null, unknown: true };
  const LOCKED: R = { state: { reason: 'provider', agent: agent() }, unknown: false };
  const OK: R = { state: null, unknown: false };
  let thread: string | null;

  beforeEach(() => {
    vi.useFakeTimers();
    thread = 's1';
  });
  afterEach(() => vi.useRealTimers());

  function make(results: Array<R | Promise<R>>) {
    const check = vi.fn(async () => {
      const next = results.shift();
      return next as R;
    });
    const apply = vi.fn();
    const rc = createLockRecheck({ check, apply, getThreadId: () => thread });
    return { check, apply, rc };
  }

  it('unknown, unknown, definite: locks only after the definite answer, then stops', async () => {
    const { check, apply, rc } = make([UNKNOWN, UNKNOWN, LOCKED]);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS);
    expect(apply).toHaveBeenLastCalledWith(null);
    expect(apply.mock.calls.every(c => c[0] === null)).toBe(true);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS);
    expect(apply).toHaveBeenLastCalledWith(LOCKED.state);
    expect(check).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS * 10);
    expect(check).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is bounded: always unknown stops after LOCK_RECHECK_MAX_TRIES checks', async () => {
    const { check, rc } = make([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS * 20);
    expect(check).toHaveBeenCalledTimes(LOCK_RECHECK_MAX_TRIES);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops retrying as soon as the answer is known and connected', async () => {
    const { check, apply, rc } = make([UNKNOWN, OK]);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS * 5);
    expect(check).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith(null);
  });

  it('ignores a result that lands after the thread changed', async () => {
    let resolveA!: (r: R) => void;
    const { apply, rc } = make([new Promise<R>(r => (resolveA = r))]);
    rc.run(session);
    thread = 's2';
    resolveA(LOCKED);
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counter token: an older result on the SAME thread, arriving after a newer check, is ignored', async () => {
    let resolveOld!: (r: R) => void;
    const { apply, rc } = make([new Promise<R>(r => (resolveOld = r)), OK]);
    rc.run(session); // older, in flight
    rc.run(session); // newer, same thread
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith(null);
    resolveOld(LOCKED);
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a new run clears the pending retry: exactly one timer, no double fire', async () => {
    const { check, rc } = make([UNKNOWN, UNKNOWN, OK, OK]);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS * 5);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('cancel() clears the timer and drops an in-flight result', async () => {
    let resolveA!: (r: R) => void;
    const { apply, check, rc } = make([UNKNOWN, new Promise<R>(r => (resolveA = r))]);
    rc.run(session);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS);
    expect(check).toHaveBeenCalledTimes(2);
    const calls = apply.mock.calls.length;
    rc.cancel();
    resolveA(LOCKED);
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_DELAY_MS * 5);
    expect(apply.mock.calls.length).toBe(calls);
    expect(check).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
