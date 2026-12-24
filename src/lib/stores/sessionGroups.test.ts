/**
 * sessionGroups.test.ts — #903 (ADR-0072, §42.8): the grouped session list store.
 *
 * Pure `groupSessions` tests need no mocking. The store tests mock the api and
 * assert one `list_all_sessions` call per refresh trigger.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import type { Project, SessionListItem } from '$lib/types';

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
import { sessionStore } from '$lib/stores/sessionStore';
import { partitionScheduledJobs, type ScheduledJobRow } from '$lib/scheduledPanel';
import { groupSessions, groupsForPlace, splitJobSessions, placeOf, sessionGroups, sessionGroupsFailed, refreshSessionGroups, resetSessionGroups } from './sessionGroups';

let n = 0;
function item(o: Partial<SessionListItem> = {}): SessionListItem {
  n += 1;
  return {
    id: `s${n}`,
    project_id: 'workspace',
    title: `Session ${n}`,
    origin: 'user',
    created_at: '2026-12-01T10:00:00Z',
    last_active_at: '2026-12-01T10:00:00Z',
    hidden_at: null,
    is_active: false,
    agent_id: 'agent-1',
    crew_agent_ids: null,
    has_messages: true,
    ...o,
  } as SessionListItem;
}
function proj(id: string, name = id): Project {
  return { id, name, sort_order: 0, created_at: '', updated_at: '' } as Project;
}
const ids = (xs: SessionListItem[]) => xs.map((x) => x.id);
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('groupSessions', () => {
  it('groups Home first, then projects in the projects-store order', () => {
    const a = item({ id: 'a', project_id: 'p2' });
    const b = item({ id: 'b', project_id: 'p1' });
    const c = item({ id: 'c', project_id: 'workspace' });
    const g = groupSessions([a, b, c], [proj('p2'), proj('p1')], null);
    expect(g.map((x) => x.projectId)).toEqual(['workspace', 'p2', 'p1']);
    expect(ids(g[0].visible)).toEqual(['c']);
    expect(ids(g[1].visible)).toEqual(['a']);
    expect(ids(g[2].visible)).toEqual(['b']);
  });

  it('drops a session with no messages unless it is the open session', () => {
    const empty = item({ id: 'e', has_messages: false });
    const full = item({ id: 'f' });
    const g = groupSessions([empty, full], [], null);
    expect(ids(g[0].visible)).toEqual(['f']);
  });

  it('drops a greeting-only session (has_messages false) unless it is open', () => {
    const greet = item({ id: 'g', project_id: 'p1', has_messages: false });
    expect(groupSessions([greet], [proj('p1')], null)[1].visible).toEqual([]);
    expect(ids(groupSessions([greet], [proj('p1')], 'g')[1].visible)).toEqual(['g']);
  });

  it('keeps the open empty session in its group, hidden or not', () => {
    const open = item({ id: 'o', has_messages: false, hidden_at: '2026-12-02T00:00:00Z' });
    const g = groupSessions([open], [], 'o');
    expect(ids(g[0].hidden)).toEqual(['o']);
  });

  it('does not inspect ids or titles: a greeting-looking id with has_messages true is kept', () => {
    const odd = item({ id: 'greeting-xyz', title: 'Hello', has_messages: true });
    expect(ids(groupSessions([odd], [], null)[0].visible)).toEqual(['greeting-xyz']);
    const odd2 = item({ id: 'normal', title: '', has_messages: false });
    expect(groupSessions([odd2], [], null)[0].visible).toEqual([]);
  });

  it('splits visible and hidden by hidden_at, per group', () => {
    const v = item({ id: 'v', project_id: 'p1' });
    const h = item({ id: 'h', project_id: 'p1', hidden_at: '2026-12-02T00:00:00Z' });
    const hv = item({ id: 'hv' });
    const g = groupSessions([v, h, hv], [proj('p1')], null);
    expect(ids(g[0].visible)).toEqual(['hv']);
    expect(g[0].hidden).toEqual([]);
    expect(ids(g[1].visible)).toEqual(['v']);
    expect(ids(g[1].hidden)).toEqual(['h']);
  });

  it("maps __recovered__ into Home's hidden list, even when hidden_at is null", () => {
    const r = item({ id: 'r', project_id: '__recovered__', hidden_at: null });
    const g = groupSessions([r], [proj('p1')], null);
    expect(g.map((x) => x.projectId)).toEqual(['workspace', 'p1']);
    expect(ids(g[0].hidden)).toEqual(['r']);
    expect(g[0].visible).toEqual([]);
  });

  it('drops a session whose project is not in the projects store', () => {
    const orphan = item({ id: 'x', project_id: 'gone' });
    const g = groupSessions([orphan], [proj('p1')], 'x');
    expect(g.flatMap((x) => [...x.visible, ...x.hidden])).toEqual([]);
  });

  it('sorts each list by last_active_at DESC with the open session first', () => {
    const old = item({ id: 'old', last_active_at: '2026-12-01T00:00:00Z' });
    const mid = item({ id: 'mid', last_active_at: '2026-12-05T00:00:00Z' });
    const top = item({ id: 'top', last_active_at: '2026-12-09T00:00:00Z' });
    expect(ids(groupSessions([old, top, mid], [], null)[0].visible)).toEqual(['top', 'mid', 'old']);
    expect(ids(groupSessions([old, top, mid], [], 'old')[0].visible)).toEqual(['old', 'top', 'mid']);
  });

  it('keeps agent_id on each row and stores no agent or project name', () => {
    const a = item({ id: 'a', agent_id: 'agent-9' });
    const g = groupSessions([a], [proj('p1', 'Secret Name')], null);
    expect(g[0].visible[0].agent_id).toBe('agent-9');
    expect(JSON.stringify(g)).not.toContain('Secret Name');
  });

  it('#1215 a job\'s session is listed with the others, and is never in a Hidden list', () => {
    const job = item({ id: 'j', project_id: 'p1', origin: 'schedule', hidden_at: '2026-12-02T00:00:00Z' });
    const [, p1] = groupSessions([job, item({ id: 'a', project_id: 'p1' })], [proj('p1')], null);
    expect([ids(p1.visible).sort(), ids(p1.hidden)]).toEqual([['a', 'j'], []]);
  });

  it('#1215 groupsForPlace: the current place, then Home; on Home, only Home', () => {
    const all = groupSessions([], [proj('p1'), proj('p2')], null);
    const at = (place: string) => groupsForPlace(all, place).map((g) => g.projectId);
    expect(at('p2')).toEqual(['p2', 'workspace']);
    expect(at('workspace')).toEqual(['workspace']);
    expect(at('gone')).toEqual(['workspace']);
    expect(['workspace', '__recovered__', null, undefined, '', 'p1'].map(placeOf)).toEqual(['workspace', 'workspace', 'workspace', 'workspace', 'workspace', 'p1']);
  });

  it('#1255 groupsForPlace: on Home, a project beside it comes after Home; a project\'s own list does not change', () => {
    const all = groupSessions([], [proj('p1'), proj('p2')], null);
    const at = (place: string, beside: string | null) => groupsForPlace(all, place, beside).map((g) => g.projectId);
    expect(at('workspace', 'p2')).toEqual(['workspace', 'p2']);
    expect(at('workspace', null)).toEqual(['workspace']);
    expect(at('workspace', 'workspace')).toEqual(['workspace']);
    expect(at('workspace', 'gone'), 'an unknown project adds nothing').toEqual(['workspace']);
    expect(at('p1', 'p2')).toEqual(['p1', 'workspace']);
  });

  it('#1254 splitting keeps the Jobs page\'s partition', () => {
    const job = (id: string, o: Partial<SessionListItem> = {}) => item({ id, project_id: 'p1', origin: 'schedule', ...o });
    const all = groupSessions([
      item({ id: 'chat', project_id: 'p1' }),
      job('pending', { last_active_at: '2026-12-01T10:00:01Z' }),
      job('paused', { last_active_at: '2026-12-01T10:00:03Z' }),
      job('waiting', { last_active_at: '2026-12-01T10:00:02Z', origin: 'spawn' }),
      job('done'),
      // A wake job's session is its origin chat: an ordinary session stays where it is.
      item({ id: 'origin', project_id: 'p1' }),
    ], [proj('p1')], null);
    const rows = ([['pending', 'pending'], ['paused', 'paused'], ['waiting', 'done'], ['done', 'done'], ['origin', 'pending']] as const)
      .map(([session_id, status]) => ({ session_id, status, waiting_on_you: session_id === 'waiting' }) as ScheduledJobRow);
    const active = new Set(partitionScheduledJobs(rows).active.map((r) => r.session_id));
    const split = splitJobSessions(groupsForPlace(all, 'p1'), active, null);
    expect(ids(split.jobs), 'Active only, newest first').toEqual(['paused', 'waiting', 'pending']);
    expect(ids(split.groups[0].visible).sort(), 'no job is left in a chat group').toEqual(['chat', 'origin']);
    expect(ids(splitJobSessions(all, active, 'pending').jobs)[0], 'the open one leads').toBe('pending');
    expect(ids(all[1].visible), 'the list it was given is not touched').toContain('done');
  });

  it('does not mutate its inputs', () => {
    const list = [item({ id: 'a', last_active_at: '2026-12-01T00:00:00Z' }), item({ id: 'b', last_active_at: '2026-12-09T00:00:00Z' })];
    const copy = [...list];
    groupSessions(list, [], null);
    expect(list).toEqual(copy);
  });
});

describe('sessionGroups store', () => {
  beforeEach(() => {
    resetSessionGroups();
    projects.set([proj('p1', 'One')]);
    activeChatThreadId.set(null);
    vi.mocked(api.listAllSessions).mockReset();
    vi.mocked(api.listAllSessions).mockResolvedValue([item({ id: 'a', project_id: 'p1' })]);
    vi.mocked(api.createSession).mockResolvedValue({} as any);
    vi.mocked(api.switchSession).mockResolvedValue({} as any);
    vi.mocked(api.hideSession).mockResolvedValue(undefined as any);
    vi.mocked(api.unhideSession).mockResolvedValue(undefined as any);
    vi.mocked(api.renameSession).mockResolvedValue(undefined as any);
    vi.mocked(api.updateSessionCrew).mockResolvedValue({} as any);
    vi.mocked(api.listSessions).mockResolvedValue([]);
  });

  async function started() {
    const unsub = sessionGroups.subscribe(() => {});
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
    return unsub;
  }

  it('makes no backend call until first subscribed, and refresh is a no-op before that', async () => {
    await refreshSessionGroups();
    await tick();
    expect(api.listAllSessions).not.toHaveBeenCalled();
    const unsub = sessionGroups.subscribe(() => {});
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('exposes grouped rows after load', async () => {
    const unsub = await started();
    const g = get(sessionGroups);
    expect(g.map((x) => x.projectId)).toEqual(['workspace', 'p1']);
    expect(ids(g[1].visible)).toEqual(['a']);
    unsub();
  });

  it('keeps the last good list and logs when a refresh fails', async () => {
    const unsub = await started();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.listAllSessions).mockRejectedValueOnce(new Error('boom'));
    await refreshSessionGroups();
    await tick();
    expect(err).toHaveBeenCalled();
    expect(ids(get(sessionGroups)[1].visible)).toEqual(['a']);
    err.mockRestore();
    unsub();
  });

  it('sets the failed state and keeps the old list when a refresh fails, then clears it on the next success', async () => {
    const unsub = await started();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(get(sessionGroupsFailed)).toBe(false);
    vi.mocked(api.listAllSessions).mockRejectedValueOnce(new Error('secret-path /home/x boom'));
    const ok = await refreshSessionGroups();
    await tick();
    expect(ok).toBe(false);
    expect(get(sessionGroupsFailed)).toBe(true);
    expect(ids(get(sessionGroups)[1].visible)).toEqual(['a']);
    // The failed state is a plain flag: no error text rides in it.
    expect(get(sessionGroupsFailed)).toBe(true);
    vi.mocked(api.listAllSessions).mockResolvedValueOnce([item({ id: 'b', project_id: 'p1' })]);
    const ok2 = await refreshSessionGroups();
    await tick();
    expect(ok2).toBe(true);
    expect(get(sessionGroupsFailed)).toBe(false);
    expect(ids(get(sessionGroups)[1].visible)).toEqual(['b']);
    err.mockRestore();
    unsub();
  });

  it('reports success to a caller of refreshSessionGroups, and true before the store has started', async () => {
    expect(await refreshSessionGroups()).toBe(true);
    const unsub = await started();
    expect(await refreshSessionGroups()).toBe(true);
    unsub();
  });

  it('refreshes on create', async () => {
    const unsub = await started();
    await sessionStore.createSession('p1', 'agent-1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on create with a crew', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue({} as any);
    const unsub = await started();
    await sessionStore.createSession('p1', 'agent-1', []);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on rename', async () => {
    const unsub = await started();
    await sessionStore.renameSession('a', 'New', 'p1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on hide', async () => {
    const unsub = await started();
    await sessionStore.hideSession('a', 'p1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on unhide', async () => {
    const unsub = await started();
    await sessionStore.unhideSession('a', 'p1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on a crew change', async () => {
    const unsub = await started();
    await sessionStore.updateSessionCrew('a', [], 'p1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes when the open session switches', async () => {
    const unsub = await started();
    activeChatThreadId.set('a');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on sessionStore.switchSession', async () => {
    const unsub = await started();
    await sessionStore.switchSession('a', 'p1');
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on an explicit request', async () => {
    const unsub = await started();
    await refreshSessionGroups();
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('refreshes on project rename and drops a deleted project group at once', async () => {
    const unsub = await started();
    projects.set([proj('p1', 'Renamed')]);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    projects.set([]);
    // The group is gone with no backend round trip needed.
    expect(get(sessionGroups).map((x) => x.projectId)).toEqual(['workspace']);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(3);
    unsub();
  });

  it('does not refresh when a project update changes neither id nor name', async () => {
    const unsub = await started();
    projects.set([{ ...proj('p1', 'One'), color: 'red' } as Project]);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('coalesces several refreshes in one tick into one call', async () => {
    const unsub = await started();
    void refreshSessionGroups();
    void refreshSessionGroups();
    void refreshSessionGroups();
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('runs one more call when a refresh is requested while one is in flight', async () => {
    const unsub = await started();
    let release!: (v: SessionListItem[]) => void;
    vi.mocked(api.listAllSessions).mockImplementationOnce(() => new Promise((r) => { release = r; }));
    void refreshSessionGroups();
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    void refreshSessionGroups();
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(2);
    release([]);
    await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(3);
    unsub();
  });
});
