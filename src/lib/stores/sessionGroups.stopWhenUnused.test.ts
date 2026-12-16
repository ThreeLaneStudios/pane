/**
 * sessionGroups.stopWhenUnused.test.ts: #905 piece 905b (part of #799),
 * from #1069's audit. The group store stops watching and fetching when the
 * last subscriber leaves, and starts again on the next subscriber.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/api', () => ({
  createSession: vi.fn(),
  createSessionWithCrew: vi.fn(),
  listSessions: vi.fn(),
  switchSession: vi.fn(),
  hideSession: vi.fn(),
  unhideSession: vi.fn(),
  renameSession: vi.fn(),
  getActiveSession: vi.fn(),
  updateSessionCrew: vi.fn(),
  listAllSessions: vi.fn(),
}));

import * as api from '$lib/api';
import { projects, activeChatThreadId } from '$lib/stores/app';
import { sessionGroups, refreshSessionGroups, resetSessionGroups } from './sessionGroups';
import type { Project } from '$lib/types';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const proj = (id: string, name = id) => ({ id, name, sort_order: 0, created_at: '', updated_at: '' }) as Project;

beforeEach(() => {
  resetSessionGroups();
  projects.set([]);
  activeChatThreadId.set(null);
  vi.clearAllMocks();
  vi.mocked(api.listAllSessions).mockResolvedValue([]);
});

describe('session group store with no subscribers', () => {
  it('stops re-fetching on thread and project changes once the last subscriber leaves', async () => {
    const unsub = sessionGroups.subscribe(() => {});
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
    unsub();

    activeChatThreadId.set('thread-x');
    projects.set([proj('p1')]);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
  });

  it('refreshSessionGroups makes no backend call once nobody subscribes, and resolves true', async () => {
    const unsub = sessionGroups.subscribe(() => {});
    await tick();
    unsub();
    expect(await refreshSessionGroups()).toBe(true);
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
  });

  it('keeps watching while another subscriber remains', async () => {
    const a = sessionGroups.subscribe(() => {});
    const b = sessionGroups.subscribe(() => {});
    await tick();
    a();
    activeChatThreadId.set('thread-y');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    b();
  });

  it('starts again, with one fetch, when a new subscriber arrives', async () => {
    const first = sessionGroups.subscribe(() => {});
    await tick();
    first();
    const second = sessionGroups.subscribe(() => {});
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    activeChatThreadId.set('thread-z');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(3);
    second();
  });

  it('calling an unsubscribe function twice does not stop a store another subscriber still uses', async () => {
    const a = sessionGroups.subscribe(() => {});
    const b = sessionGroups.subscribe(() => {});
    await tick();
    a();
    a();
    activeChatThreadId.set('thread-w');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    b();
  });
});
