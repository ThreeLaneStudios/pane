/**
 * replyEnd.test.ts: #1238. The trigger rule and the steps of `runReplyEnd`, on their own.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

const h = vi.hoisted(() => ({ invoke: vi.fn(), listProjects: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('$lib/api', () => ({ listProjects: h.listProjects }));

import { projects } from '$lib/stores/app';
import { runReplyEnd, type FinishedReply } from './replyEnd';

const finished = (over: Partial<FinishedReply> = {}): FinishedReply => ({
  threadId: 'sess-a', asked: 'please remember my launch is Friday', reply: 'Noted.',
  assistantMessageId: 'assistant-1', userMessageId: 'row-1', toolCalls: [], toolResults: [], ...over,
});
const queued = () => h.invoke.mock.calls.filter(([cmd]) => cmd === 'ai_enqueue_extraction').map(([, args]) => args);

beforeEach(() => {
  localStorage.clear();
  h.invoke.mockReset();
  h.listProjects.mockReset();
  h.invoke.mockImplementation(async (cmd: string) => (cmd === 'ai_status' ? { configured: true } : null));
  projects.set([]);
});

describe('runReplyEnd: memory', () => {
  it('queues a message of five words or more under its session and ids', async () => {
    await runReplyEnd(finished());
    expect(queued()).toEqual([{ threadId: 'sess-a', messageId: 'assistant-1', userMessageId: 'row-1' }]);
  });

  it('queues a short message when a structural tool ran, with a null id when the send was not saved', async () => {
    await runReplyEnd(finished({ asked: 'do it', toolCalls: [{ name: 'create_note' }], userMessageId: undefined }));
    expect(queued()).toEqual([{ threadId: 'sess-a', messageId: 'assistant-1', userMessageId: null }]);
  });

  it.each<[string, Partial<FinishedReply>]>([
    ['a short message with no structural tool', { asked: 'thanks so much', toolCalls: [{ name: 'search_notes' }] }],
    ['a compaction summary reply', { reply: '## Session Summary\n### Key Decisions\nnone' }],
    ['a compaction summary message', { asked: '## Conversation Summary of what we did today ### Action Items' }],
  ])('skips %s', async (_name, over) => {
    await runReplyEnd(finished(over));
    expect(queued()).toEqual([]);
  });

  it('queues nothing when memory is off', async () => {
    localStorage.setItem('pane_memory_enabled', 'false');
    await runReplyEnd(finished());
    expect(queued()).toEqual([]);
  });

  it('queues nothing when no AI is set up', async () => {
    h.invoke.mockImplementation(async () => ({ configured: false }));
    await runReplyEnd(finished());
    expect(queued()).toEqual([]);
  });

  it('a failed queue is logged, and the project refresh still runs', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.invoke.mockRejectedValue(new Error('no database'));
    h.listProjects.mockResolvedValue([{ id: 'p1' }]);
    await runReplyEnd(finished({ toolResults: ['\u2705 Starred Alpha'] }));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[MEMORY]'), expect.any(Error));
    expect(get(projects)).toEqual([{ id: 'p1' }]);
    error.mockRestore();
  });
});

describe('runReplyEnd: starred projects', () => {
  it('reads the list only after a star change', async () => {
    await runReplyEnd(finished({ toolResults: ['\u2705 Note updated'] }));
    expect(h.listProjects).not.toHaveBeenCalled();
    h.listProjects.mockResolvedValue([{ id: 'p1' }]);
    await runReplyEnd(finished({ toolResults: ['\u2705 Unstarred Alpha'] }));
    expect(get(projects)).toEqual([{ id: 'p1' }]);
  });

  it('a failed read is logged and keeps the old list', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    projects.set([{ id: 'old' }] as any);
    h.listProjects.mockRejectedValue(new Error('no database'));
    await runReplyEnd(finished({ toolResults: ['\u2705 Starred Alpha'] }));
    expect(get(projects)).toEqual([{ id: 'old' }]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[REPLY-END]'), expect.any(Error));
    error.mockRestore();
  });
});
