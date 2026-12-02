/**
 * #577 — start-then-listen race self-test for `runCompaction`.
 *
 * `runCompaction` (and the shared `streamOnce` primitive it's built on,
 * #577) must not lose a compaction summary that completes with zero added
 * delay, the same way `seedGeneration.ts`'s `streamAndCollect` could before
 * this fix. See docs/spec/ai-integration.md §4A.2.6 for the full invariant
 * this locks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: listenMock,
}));

import { runCompaction } from './chat-memory';

// 25 user/assistant messages: `runCompaction` only summarizes when
// `allMessages.length - KEEP_LAST (20) >= 5`.
function manyMessages(): Array<{ role: string; content: string }> {
  const msgs: Array<{ role: string; content: string }> = [];
  for (let i = 0; i < 25; i++) {
    msgs.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `message ${i}` });
  }
  return msgs;
}

const VALID_SUMMARY = 'A synthesized conversation summary long enough to pass the fifty-character safety guard.';

describe('#577 — runCompaction: an immediate reply is not lost', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it(
    'resolves with the full summary when ai_chat_stream\'s reply completes with zero added delay',
    async () => {
      // Same race shape as seedGeneration.test.ts's #577 self-test: the
      // `done` event is delivered to whichever `ai-stream-chunk`
      // subscribers are ALREADY registered the instant the backend call
      // would have finished — reproducing chat.rs's spawn-then-return
      // (never awaited) racing against a zero-delay mock reply. Pre-fix
      // (invoke-then-listen), nobody is registered yet and the event is
      // lost; post-fix (`streamOnce`, listen-then-invoke), it's caught.
      let liveHandlers: Array<(event: any) => void> = [];
      listenMock.mockImplementation(async (_eventName: string, cb: (event: any) => void) => {
        liveHandlers.push(cb);
        return () => {
          liveHandlers = liveHandlers.filter((h) => h !== cb);
        };
      });
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'ai_chat_stream') {
          const streamId = 'compaction-race-stream-1';
          for (const h of liveHandlers) {
            h({ payload: { id: streamId, done: true, fullText: VALID_SUMMARY } });
          }
          return streamId;
        }
        // save_chat_memory / delete_old_chat_messages / get_chat_message_count
        return undefined;
      });

      const result = await runCompaction('thread-1', 'proj-1', manyMessages());
      expect(result).toBe(VALID_SUMMARY);

      // Side effects ran: the summary was persisted and old messages pruned.
      expect(invokeMock).toHaveBeenCalledWith('save_chat_memory', expect.objectContaining({
        content: VALID_SUMMARY,
      }));
      expect(invokeMock).toHaveBeenCalledWith('delete_old_chat_messages', expect.anything());
    },
    2000,
  );

  it('returns null (not a hang) when ai_chat_stream invoke itself fails', async () => {
    listenMock.mockImplementation(async () => () => {});
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'ai_chat_stream') throw new Error('backend exploded');
      return undefined;
    });

    const result = await runCompaction('thread-1', 'proj-1', manyMessages());
    expect(result).toBeNull();
  });

  it('returns null without summarizing when there are fewer than 5 old messages', async () => {
    const result = await runCompaction('thread-1', 'proj-1', manyMessages().slice(0, 21));
    expect(result).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
