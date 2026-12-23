/**
 * ChatSidebar.placeRule.test.ts: #1215 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.2, §42.14.
 *
 * The backend does not show Project A's session a Project B item (rule 4). If one ever got past it, the chat
 * still stays, because only the user moves between places. The same item from a chip, or from the button
 * under a refusal, is opened by hand, and the chat goes there. The real rule, stores, stream manager, and
 * open path run over one small backend.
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
import { navigateTo } from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { openPlace, placeError, startPlaceRule } from '$lib/services/openPlace';
import ChatSidebar from './ChatSidebar.svelte';

const A = mkSession('sess-a', 'proj-a');
const B = mkSession('sess-b', 'proj-b');
const BOARD_B = { view: 'kanban', project_id: 'proj-b', project_name: 'Beta' };
let be: PlaceBackend;
let stopRule: () => void;

beforeAll(forwardWindowEvents);
beforeEach(async () => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject('proj-a', 'Alpha'), mkProject('proj-b', 'Beta')];
  be.sessions = [A, B, mkSession('home-1', HOME)];
  be.active = { 'proj-a': A.id, 'proj-b': B.id, [HOME]: 'home-1' };
  be.messages = {
    [A.id]: [{ id: 'a1', thread_id: A.id, role: 'assistant', content: 'earlier in A', created_at: '', tool_calls: JSON.stringify([{ name: 'show_view', opened: BOARD_B }]) } as any],
    [B.id]: [{ id: 'b1', thread_id: B.id, role: 'user', content: 'earlier in B', created_at: '' }],
  };
  h.invoke.mockImplementation(be.invoke);
  projects.set(be.projects);
  canvasState.set({ view: 'home', data: {}, context: {} });
  stopRule = startPlaceRule();
  render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  await waitFor(() => expect(h.stream.length).toBeGreaterThan(0));
  await openSessionInChat(A);
  await waitFor(() => expect(screen.getByText('earlier in A')).toBeTruthy());
});
afterEach(async () => {
  stopRule();
  await settle();
  cleanup();
  streamManager.cancel();
  placeError.set(null);
  activeChatThreadId.set(null);
});

async function ask(): Promise<string> {
  const box = screen.getByPlaceholderText('Message your agents…');
  await fireEvent.input(box, { target: { value: 'show me Beta' } });
  await fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(streamManager.isStreamingThread(A.id)).toBe(true));
  return be.streamIds.at(-1)!;
}
const finish = (id: string) => h.stream.forEach((cb) => cb({ payload: { id, done: true, fullText: 'Here it is.', navigate: BOARD_B } }));
const desk = () => [get(canvasState).view, get(canvasState).context.projectId];

describe('who opened it', () => {
  it('#1215 an agent opening another project\'s item does not move the chat; a chip for the same item does', async () => {
    finish(await ask());
    await waitFor(() => expect(desk()).toEqual(['kanban', 'proj-b']));
    await settle();
    expect(get(activeChatThreadId)).toBe(A.id);
    expect(be.count('get_active_session')).toBe(0);

    await navigateTo({ view: 'jobs' });
    const chip = await waitFor(() => {
      const el = document.querySelector('.history-chip') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    chip.focus();
    await fireEvent.click(chip);
    await waitFor(() => expect(get(activeChatThreadId)).toBe(B.id));
    expect(desk()).toEqual(['kanban', 'proj-b']);
    await waitFor(() => expect(screen.getByText('earlier in B')).toBeTruthy());
    // The chip left with the old session, so the message box has the focus.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText('Message your agents…')));
  });

  /** The open session's reply, with the call the backend did not show. */
  async function offerButton(offered: Record<string, unknown>): Promise<HTMLElement> {
    be.messages[A.id][0] = { ...be.messages[A.id][0], tool_calls: JSON.stringify([{ name: 'navigate', params: {}, offered }]) } as any;
    await openSessionInChat(B);
    await openSessionInChat(A);
    await navigateTo({ view: 'kanban', projectId: 'proj-a' });
    return waitFor(() => {
      const el = document.querySelector('.history-chip') as HTMLElement | null;
      expect(el?.getAttribute('aria-label')).toMatch(/^(Open Beta|Go to Home)$/);
      return el!;
    });
  }

  it('#1215 pressing it moves the chat and shows the item asked for', async () => {
    be.notes = { 'note-b': 'proj-b' };
    const button = await offerButton({ note_id: 'note-b', note_title: 'Plan', project_id: 'proj-b', project_name: 'Beta' });
    expect(desk()).toEqual(['kanban', 'proj-a']);
    expect(get(activeChatThreadId)).toBe(A.id);
    await fireEvent.click(button);
    await waitFor(() => expect(get(activeChatThreadId)).toBe(B.id));
    expect([...desk(), get(canvasState).context.noteId]).toEqual(['note_editor', 'proj-b', 'note-b']);
    await waitFor(() => expect(screen.getByText('earlier in B')).toBeTruthy());
  });

  it('#1215 "Go to Home" opens Home\'s last session', async () => {
    const button = await offerButton({ view: 'home' });
    await fireEvent.click(button);
    await waitFor(() => expect(get(activeChatThreadId)).toBe('home-1'));
    expect(get(canvasState).view).toBe('home');
  });

  it('what a reply wanted to open is dropped while the chat is moving away', async () => {
    const id = await ask();
    const release = be.hold('get_active_session');
    const move = openPlace(HOME);
    finish(id);
    await waitFor(() => expect(be.messages[A.id].at(-1)!.content).toBe('Here it is.'));
    await settle();
    expect(desk()).toEqual(['home', undefined]);
    release();
    await move;
    expect(get(activeChatThreadId)).toBe('home-1');
  });

  it('a place whose session cannot be opened says so in the chat, and the line can be closed', async () => {
    be.failing.add('get_active_session');
    await openPlace('proj-b');
    const line = await screen.findByText(/could not be opened/);
    await fireEvent.click(line.parentElement!.querySelector('button')!);
    await waitFor(() => expect(screen.queryByText(/could not be opened/)).toBeNull());
  });
});
