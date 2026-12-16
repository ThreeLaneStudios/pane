/**
 * openSessionRecord.test.ts: #905 piece 905a (part of #799).
 *
 * The open session's record is taken from `sessionStore.activeSession` only
 * while that is the open thread, and kept until the thread changes. A later
 * write of another session to `activeSession` (the header's `loadSessions`)
 * does not touch it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { openSessionRecord, syncOpenSessionRecord } from './openSessionRecord';

const s = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true, agent_id: 'agent-1', ...over }) as any;

beforeEach(() => openSessionRecord.set(null));

describe('syncOpenSessionRecord', () => {
  it('takes the record when the store holds the open thread', () => {
    const a = s('sess-a');
    syncOpenSessionRecord('sess-a', a);
    expect(get(openSessionRecord)).toBe(a);
  });

  it('keeps the record when the store then holds another session for the same thread', () => {
    const a = s('sess-a');
    syncOpenSessionRecord('sess-a', a);
    syncOpenSessionRecord('sess-a', s('sess-other'));
    expect(get(openSessionRecord)).toBe(a);
  });

  it('takes a newer copy of the same session', () => {
    syncOpenSessionRecord('sess-a', s('sess-a', { agent_id: null }));
    const fresh = s('sess-a', { agent_id: 'agent-2' });
    syncOpenSessionRecord('sess-a', fresh);
    expect(get(openSessionRecord)).toBe(fresh);
  });

  it('clears the record when the thread changes to a session the store does not hold', () => {
    syncOpenSessionRecord('sess-a', s('sess-a'));
    syncOpenSessionRecord('sess-b', s('sess-a'));
    expect(get(openSessionRecord)).toBeNull();
  });

  it('clears the record when nothing is open', () => {
    syncOpenSessionRecord('sess-a', s('sess-a'));
    syncOpenSessionRecord(null, s('sess-a'));
    expect(get(openSessionRecord)).toBeNull();
  });

  it('takes nothing when the store is empty', () => {
    syncOpenSessionRecord('sess-a', null);
    expect(get(openSessionRecord)).toBeNull();
  });
});
