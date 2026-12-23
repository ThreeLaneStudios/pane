/**
 * ChatSidebar.replyPerSession.test.ts: #1215 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.8.
 *
 * Each session keeps its own reply, reconnect, and error state. The real ChatSidebar, stream manager,
 * stores, and open path run over one small backend; the backend's stream events are sent by hand.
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
  h.invoke.mockImplementation(be.invoke);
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
const emit = (payload: Record<string, unknown>) => h.stream.forEach((cb) => cb({ payload }));
const streams = () => be.calls.filter((c) => c.cmd === 'ai_chat_stream');
async function send(text: string): Promise<string> {
  const before = streams().length;
  const box = screen.getByPlaceholderText('Message your agents…');
  await fireEvent.input(box, { target: { value: text } });
  await fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(streams().length).toBe(before + 1));
  await waitFor(() => expect(streamManager.isStreamingThread(get(activeChatThreadId)!)).toBe(true));
  return be.streamIds.at(-1)!;
}
const sendButton = () => screen.queryByLabelText('Send message');
const stopButton = () => screen.queryByLabelText('Stop this turn');
const texts = () => Array.from(document.querySelectorAll('[data-message-id]')).map((e) => e.textContent ?? '');

describe('each session keeps its own reply state', () => {
  it('#1215 a reply in A: B shows Send, B can send, and A\'s reply is there on return', async () => {
    const inA = await send('question for A');
    expect(stopButton(), 'A is replying').not.toBeNull();

    await open(B);
    await waitFor(() => expect(sendButton(), 'B is not replying').not.toBeNull());
    expect(stopButton()).toBeNull();

    const inB = await send('question for B');
    expect(streams().map((c) => c.args.sessionId)).toEqual([A.id, B.id]);
    emit({ id: inA, done: true, fullText: 'answer for A' });
    await waitFor(() => expect(be.messages[A.id].at(-1)!.content).toBe('answer for A'));
    expect(stopButton(), 'A ending does not end B').not.toBeNull();
    emit({ id: inB, done: true, fullText: 'answer for B' });
    await waitFor(() => expect(sendButton()).not.toBeNull());
    expect(be.messages[B.id].at(-1)!.content).toBe('answer for B');

    await open(A);
    await waitFor(() => expect(texts().join('|')).toContain('answer for A'));
    expect(texts().join('|')).not.toContain('answer for B');
  });

  it('coming back while A is still replying shows Stop and the reply last, after the older messages', async () => {
    const inA = await send('question for A');
    await open(B);
    await open(A);
    emit({ id: inA, text: 'half an ans' });
    await waitFor(() => expect(texts().at(-1)).toContain('half an ans'));
    expect(texts()[0]).toContain('earlier in A');
    expect(stopButton()).not.toBeNull();
    emit({ id: inA, done: true, fullText: 'answer for A' });
    await waitFor(() => expect(sendButton()).not.toBeNull());
  });

  it('#1215 an empty reply in A is never retried in B, and an error in A does not show in B', async () => {
    const inA = await send('question for A');
    await open(B);
    emit({ id: inA, done: true, fullText: '' });
    await waitFor(() => expect(streams().length).toBe(2));
    const retry = streams()[1].args;
    expect(retry.sessionId, 'the retry goes to the session it came from').toBe(A.id);
    expect(retry.messages.at(-1).content).toBe('question for A');
    expect(JSON.stringify(retry.messages)).not.toContain('earlier in B');
    expect(retry.context.projectId).toBe('proj-a');
    expect(stopButton(), 'B is not replying').toBeNull();

    await waitFor(() => expect(streamManager.isStreamingThread(A.id)).toBe(true));
    emit({ id: be.streamIds.at(-1), done: true, error: 'gateway down' });
    await open(A);
    await waitFor(() => expect(document.querySelector('.chat-panel')!.textContent).toContain('Check your connection'));
    await open(B);
    await waitFor(() => expect(document.querySelector('.chat-panel')!.textContent).not.toContain('Check your connection'));
  });

  it('a message sent from A stays in A when the chat moves before the send has started', async () => {
    const release = be.hold('save_chat_message');
    const box = screen.getByPlaceholderText('Message your agents…');
    await fireEvent.input(box, { target: { value: 'question for A' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await open(B);
    release();
    await waitFor(() => expect(streams().length).toBe(1));
    expect(streams()[0].args.sessionId).toBe(A.id);
    expect(streams()[0].args.messages.at(-1).content).toBe('question for A');
    expect(streams()[0].args.context.projectId).toBe('proj-a');
    expect(stopButton()).toBeNull();
  });

  it.each([
    ['at its own word count', 'please remember that my launch is on Friday', 1],
    ['and a short one is still skipped', 'thanks', 0],
  ])('#1215 a reply taken up again after the chat was away still counts the message it answers: %s', async (_name, text, jobs) => {
    const queued: string[] = [];
    h.invoke.mockImplementation(async (cmd: string, args: any) => (cmd === 'ai_enqueue_extraction' ? queued.push(args.threadId) : cmd === 'ai_status' ? { configured: true } : be.invoke(cmd, args)));
    const id = await send(text);
    // The chat goes away (Settings) and comes back while A is still replying.
    cleanup();
    render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    await open(A);
    await waitFor(() => expect(stopButton(), 'the reply was taken up again').not.toBeNull());
    emit({ id, done: true, fullText: 'Noted.' });
    await waitFor(() => expect(be.messages[A.id].at(-1)!.content).toBe('Noted.'));
    await waitFor(() => expect(sendButton()).not.toBeNull());
    await settle();
    expect(queued).toEqual(Array(jobs).fill(A.id));
  });
});
