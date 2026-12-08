/**
 * connectionChangeSignal.test.ts (#740 PR 3b)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const listenMock = vi.fn();
vi.mock('@tauri-apps/api/event', () => ({ listen: (...a: any[]) => listenMock(...a) }));

import {
  subscribeConnectionChanges,
  createLatestOnly,
  CONNECTIONS_CHANGED_EVENT,
} from './connectionChangeSignal';

function setupListen() {
  const unlisten = vi.fn();
  let cb: (e: { payload: { runtime_type: string } }) => void = () => {};
  let resolve!: (fn: () => void) => void;
  listenMock.mockImplementation((_name: string, handler: any) => {
    cb = handler;
    return new Promise(r => (resolve = r));
  });
  return { unlisten, fire: (rt: string) => cb({ payload: { runtime_type: rt } }), resolve: () => resolve(unlisten) };
}

beforeEach(() => {
  listenMock.mockReset();
});

describe('subscribeConnectionChanges', () => {
  it('listens on the connections event and passes the payload runtime_type', async () => {
    const s = setupListen();
    const handler = vi.fn();
    subscribeConnectionChanges(handler);
    expect(listenMock.mock.calls[0][0]).toBe(CONNECTIONS_CHANGED_EVENT);
    expect(CONNECTIONS_CHANGED_EVENT).toBe('pane-connections-changed');
    s.resolve();
    await Promise.resolve();
    s.fire('openrouter');
    expect(handler).toHaveBeenCalledWith('openrouter');
  });

  it('unsubscribe after listen resolved unlistens once and stops further calls', async () => {
    const s = setupListen();
    const handler = vi.fn();
    const stop = subscribeConnectionChanges(handler);
    s.resolve();
    await Promise.resolve();
    await Promise.resolve();
    stop();
    stop();
    expect(s.unlisten).toHaveBeenCalledTimes(1);
    s.fire('openrouter');
    expect(handler).not.toHaveBeenCalled();
  });

  it('unsubscribe before listen resolved unlistens as soon as it resolves', async () => {
    const s = setupListen();
    const handler = vi.fn();
    const stop = subscribeConnectionChanges(handler);
    stop();
    expect(s.unlisten).not.toHaveBeenCalled();
    s.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.unlisten).toHaveBeenCalledTimes(1);
    s.fire('openrouter');
    expect(handler).not.toHaveBeenCalled();
  });

  it('a listen failure is logged, not thrown, and unsubscribe is still safe', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    listenMock.mockRejectedValue(new Error('no bridge'));
    const stop = subscribeConnectionChanges(vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(err).toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
    err.mockRestore();
  });
});

describe('createLatestOnly', () => {
  it('marks an older token stale once a newer one is issued', () => {
    const l = createLatestOnly();
    const a = l.next();
    expect(l.isCurrent(a)).toBe(true);
    const b = l.next();
    expect(l.isCurrent(a)).toBe(false);
    expect(l.isCurrent(b)).toBe(true);
  });

  it('invalidate makes every issued token stale', () => {
    const l = createLatestOnly();
    const a = l.next();
    l.invalidate();
    expect(l.isCurrent(a)).toBe(false);
  });
});
