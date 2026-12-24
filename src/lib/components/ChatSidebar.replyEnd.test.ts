/**
 * ChatSidebar.replyEnd.test.ts: #1238 (part of #799), spec `docs/spec/memory-pipeline.md` §5.4 and
 * `docs/spec/home-views.md` §42.8.
 *
 * The end-of-reply steps belong to the reply, not to the session on screen. The real ChatSidebar, stream
 * manager, stores, and open path run over one small backend; the backend's stream events are sent by hand.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { HOME, forwardWindowEvents, makePlaceBackend, mkProject, mkSession, settle, type PlaceBackend } from '$lib/test-helpers/placeBackend';

const h = vi.hoisted(() => ({ invoke: vi.fn(), stream: [] as Array<(e: any) => void> }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: any) => void) => {
    if (name === 'ai-stream-chunk') h.stream.push(cb);
    return () => {};
  }),
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

import { activeChatThreadId, projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { streamManager } from '$lib/services/streamManager';
import { openSessionInChat } from '$lib/services/openInChat';
import ChatSidebar from './ChatSidebar.svelte';

const A = mkSession('sess-a', 'proj-a');
const B = mkSession('sess-b', HOME);
const ASKED = 'please remember that my launch is on Friday';
let be: PlaceBackend;

beforeAll(forwardWindowEvents);
beforeEach(async () => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject('proj-a', 'Alpha')];
  be.sessions = [A, B];
  be.messages = {
    [A.id]: [{ id: 'a1', thread_id: A.id, role: 'user', content: 'earlier in A', created_at: '' }],
    [B.id]: [{ id: 'b1', thread_id: B.id, role: 'user', content: 'earlier in B', created_at: '' }],
  };
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const answer = await be.invoke(cmd, args);
    if (cmd === 'ai_status') return { configured: true };
    // A waiting proposal, so a window that still reads one would have something to show.
    if (cmd === 'get_note_versions') return [{ id: 'v1', source: 'pending_ai_edit' }];
    if (cmd === 'get_note_version') return { content: 'proposed text' };
    return answer;
  });
  projects.set(be.projects);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  await waitFor(() => expect(h.stream.length).toBeGreaterThan(0));
  await open(A);
});
afterEach(() => {
  cleanup();
  streamManager.cancel();
  activeChatThreadId.set(null);
});

const open = async (s: typeof A) => {
  await openSessionInChat(s);
  await waitFor(() => expect(screen.getByText(s === A ? 'earlier in A' : 'earlier in B')).toBeTruthy());
};
/** The chat unmounts, as on a visit to Settings. */
const goToSettings = () => cleanup();
const emit = (payload: Record<string, unknown>) => h.stream.forEach((cb) => cb({ payload }));
const streams = () => be.calls.filter((c) => c.cmd === 'ai_chat_stream');
const jobs = () => be.calls.filter((c) => c.cmd === 'ai_enqueue_extraction').map((c) => c.args);
const rows = (role: string) => be.messages[A.id].filter((m) => m.role === role);
async function send(text: string): Promise<string> {
  const before = streams().length;
  const box = screen.getByPlaceholderText('Message your agents…');
  await fireEvent.input(box, { target: { value: text } });
  await fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(streams().length).toBe(before + 1));
  await waitFor(() => expect(streamManager.isStreamingThread(get(activeChatThreadId)!)).toBe(true));
  return be.streamIds.at(-1)!;
}
/** The reply ends, and everything that follows its saved row has had its turn. */
async function finish(id: string, over: Record<string, unknown> = {}) {
  emit({ id, done: true, fullText: 'Noted.', ...over });
  await waitFor(() => expect(rows('assistant').at(-1)?.content).toBe('Noted.'));
  await settle(200);
}
/** The one job a reply to `ASKED` queues: its own session, and the ids the two rows were saved under. */
const ownJob = () => ({
  threadId: A.id,
  messageId: rows('assistant').at(-1)!.id,
  userMessageId: be.messages[A.id].find((m) => m.content === ASKED)!.id,
});

describe('the end-of-reply steps run for the reply, on screen or not', () => {
  it('#1238 a reply that ends in a session you left is queued for memory, once, with its session and message id', async () => {
    const id = await send(ASKED);
    await open(B);
    await finish(id);
    expect(jobs()).toEqual([ownJob()]);
    await open(A);
    await settle(200);
    expect(jobs(), 'coming back does not queue it again').toHaveLength(1);
  });

  it('#1238 it is queued when you left the session and went to Settings', async () => {
    const id = await send(ASKED);
    await open(B);
    goToSettings();
    await finish(id);
    expect(jobs()).toEqual([ownJob()]);
  });

  it('#1238 the message id is the one the send saved, whatever else landed in the session since', async () => {
    const id = await send(ASKED);
    await open(B);
    be.messages[A.id].push({ id: 'later', thread_id: A.id, role: 'assistant', content: 'a job reported in', created_at: '' });
    await open(A);
    await waitFor(() => expect(screen.getByText('a job reported in')).toBeTruthy());
    await finish(id);
    expect(jobs()).toEqual([ownJob()]);
  });

  it('#1238 a project starred in a session you left is refreshed in the list', async () => {
    const id = await send('please star the Alpha project for me');
    await open(B);
    be.projects = [{ ...be.projects[0], name: 'Alpha, starred' }];
    await finish(id, { tool_results: ['\u2705 Starred project Alpha'] });
    expect(get(projects).map((p) => p.name)).toEqual(['Alpha, starred']);
  });

  it('#1238 a reply retried from a session you left is queued with the message it answers', async () => {
    const first = await send(ASKED);
    await open(B);
    emit({ id: first, done: true, fullText: '' });
    await waitFor(() => expect(streams().length).toBe(2));
    await waitFor(() => expect(streamManager.isStreamingThread(A.id)).toBe(true));
    await finish(be.streamIds.at(-1)!);
    expect(jobs()).toEqual([ownJob()]);
  });

  it('#1238 a protected-edit or delete result opens no window', async () => {
    const id = await send(ASKED);
    await finish(id, {
      tool_results: [
        '\u2705 PROTECTED_EDIT:note-1:soul:The AI wants to edit your soul note.',
        '\u2705 CONFIRM_DELETE:note-2:Old plan',
      ],
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(be.count('get_note_versions'), 'no waiting proposal is read').toBe(0);
  });
});

describe('controls: queued once, as before', () => {
  it('a reply that ends in the session you stayed in', async () => {
    await finish(await send(ASKED));
    expect(jobs()).toEqual([ownJob()]);
  });

  it('a reply that ends after you left and came back', async () => {
    const id = await send(ASKED);
    await open(B);
    await open(A);
    await finish(id);
    expect(jobs()).toEqual([ownJob()]);
  });

  it('a reply taken up again after Settings keeps the message id it answers', async () => {
    const id = await send(ASKED);
    goToSettings();
    render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    await open(A);
    await waitFor(() => expect(screen.queryByLabelText('Stop this turn')).not.toBeNull());
    await finish(id);
    expect(jobs()).toEqual([ownJob()]);
  });

});
