/**
 * createSessionInGroup.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The one function that makes a new session in a group and opens it. #906
 * changes only where its `projectId` comes from.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import type { Session } from '$lib/types';

const order: string[] = [];

vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  createSession: vi.fn(),
  createSessionWithCrew: vi.fn(),
  listSessions: vi.fn(async () => []),
  listAllSessions: vi.fn(async () => []),
}));
vi.mock('$lib/services/openInChat', () => ({
  openSessionInChat: vi.fn(async (s: Session) => { order.push(`open:${s.id}`); }),
}));

import * as api from '$lib/api';
import { jobSessionBackTarget } from '$lib/stores/app';
import { openSessionInChat } from '$lib/services/openInChat';
import { createSessionInGroup } from './createSessionInGroup';

function sess(o: Partial<Session> = {}): Session {
  return {
    id: 'new-1', project_id: 'workspace', title: '', origin: 'user',
    created_at: '2026-12-16T10:00:00Z', last_active_at: '2026-12-16T10:00:00Z',
    hidden_at: null, is_active: true, agent_id: 'a1', crew_agent_ids: null, ...o,
  } as Session;
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  jobSessionBackTarget.set(null);
});

describe('createSessionInGroup', () => {
  it('creates with a crew in the named group and opens the result', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(sess({ id: 'n1', project_id: 'p1' }));
    const s = await createSessionInGroup('p1', 'a1', ['a2']);
    expect(api.createSessionWithCrew).toHaveBeenCalledWith('p1', 'a1', ['a2']);
    expect(s.id).toBe('n1');
    expect(openSessionInChat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openSessionInChat).mock.calls[0][0].id).toBe('n1');
  });

  it('passes a title through to the create call (#906)', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(sess({ id: 'n3', project_id: 'p1', title: 'Launch' }));
    await createSessionInGroup('p1', 'a1', ['a2'], 'Launch');
    expect(api.createSessionWithCrew).toHaveBeenCalledWith('p1', 'a1', ['a2'], 'Launch');
  });

  it('an empty title is not passed on (#906)', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(sess({ id: 'n4', project_id: 'p1' }));
    await createSessionInGroup('p1', 'a1', ['a2'], '');
    expect(api.createSessionWithCrew).toHaveBeenCalledWith('p1', 'a1', ['a2']);
  });

  it('with no crew argument uses the plain create call', async () => {
    vi.mocked(api.createSession).mockResolvedValue(sess({ id: 'n2' }));
    await createSessionInGroup('workspace', 'a1');
    expect(api.createSession).toHaveBeenCalledWith('workspace', 'a1');
    expect(api.createSessionWithCrew).not.toHaveBeenCalled();
  });

  it('clears the job back target before the new session opens', async () => {
    jobSessionBackTarget.set('some-session');
    vi.mocked(api.createSession).mockResolvedValue(sess({ id: 'n3' }));
    vi.mocked(openSessionInChat).mockImplementationOnce(async () => {
      order.push(`open;back=${get(jobSessionBackTarget)}`);
    });
    await createSessionInGroup('workspace', 'a1');
    expect(order).toEqual(['open;back=null']);
  });

  it('a failed create opens nothing, leaves the back target, and rejects with the error', async () => {
    jobSessionBackTarget.set('some-session');
    vi.mocked(api.createSession).mockRejectedValue(new Error('create failed'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createSessionInGroup('workspace', 'a1')).rejects.toThrow('create failed');
    expect(openSessionInChat).not.toHaveBeenCalled();
    expect(get(jobSessionBackTarget)).toBe('some-session');
    err.mockRestore();
  });

  it('rejects an empty project id or agent id without calling the backend', async () => {
    await expect(createSessionInGroup('', 'a1')).rejects.toThrow();
    await expect(createSessionInGroup('workspace', '')).rejects.toThrow();
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.createSessionWithCrew).not.toHaveBeenCalled();
  });
});
