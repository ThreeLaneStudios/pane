/** showLesson.test.ts: #1330. The errors and the race of putting a lesson on screen. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

const h = vi.hoisted(() => ({ switchSession: vi.fn(), openSessionInChat: vi.fn() }));
vi.mock('$lib/api', () => ({ switchSession: h.switchSession }));
vi.mock('$lib/services/openInChat', () => ({ openSessionInChat: h.openSessionInChat }));

import { showLesson } from './showLesson';
import { receiptAnchor } from '$lib/jobReceipt';
import { activeChatThreadId } from '$lib/stores/app';

const tour = (session_id: string | null) => ({ session_id }) as any;

beforeEach(() => {
  receiptAnchor.set(null);
  activeChatThreadId.set('elsewhere');
  h.switchSession.mockReset().mockResolvedValue({ id: 's-1' });
  h.openSessionInChat.mockReset().mockImplementation(async (s: any) => activeChatThreadId.set(s.id));
});

describe('showLesson', () => {
  it('opens the session and anchors the chat at the lesson message', async () => {
    await showLesson(tour('s-1'), 'l2');
    expect(h.switchSession).toHaveBeenCalledWith('s-1');
    expect(get(receiptAnchor)).toEqual({ sessionId: 's-1', messageId: 'help-s-1-l2', lesson: true });
  });

  it('fails for a tour with no session, and anchors nothing', async () => {
    await expect(showLesson(tour(null), 'l2')).rejects.toThrow('no session');
    expect(get(receiptAnchor)).toBeNull();
  });

  it('passes on a session that cannot be opened', async () => {
    h.switchSession.mockRejectedValue('gone');
    await expect(showLesson(tour('s-1'), 'l2')).rejects.toBe('gone');
    expect(get(receiptAnchor)).toBeNull();
  });

  it('anchors nothing when the user went elsewhere while the session opened', async () => {
    h.openSessionInChat.mockImplementation(async () => activeChatThreadId.set('third'));
    await showLesson(tour('s-1'), 'l2');
    expect(get(receiptAnchor)).toBeNull();
  });
});
