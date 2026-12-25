/**
 * deskClaim.openers.test.ts: #1250 (part of #799), spec `docs/spec/home-views.md` §42.2. The openers that
 * wait before they write the Desk: a chat link, a chip, the player, a subtask notification, a board card,
 * and a finished reply. The components, `navigateTo`, the place rule, and Back are real.
 * `placeBackend.hold` keeps a slow answer back.
 *
 * PIN means the test passes on the old code too and holds an existing rule.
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
  emit: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeNote, activeProject, jobSessionBackTarget, projects } from '$lib/stores/app';
import { deskSteps, startDeskHistory } from '$lib/stores/deskHistory';
import { clearBoardReturn } from '$lib/stores/boardReturn';
import { setEditorSavePromise, trackEditorSave } from '$lib/stores/editorSave';
import { clearSubtaskHighlight, pendingSubtaskHighlight } from '$lib/stores/pendingSubtaskHighlight';
import { playerStatus, playerTrack } from '$lib/stores/player';
import { streamManager } from '$lib/services/streamManager';
import { navigateTo } from '$lib/services/navigation';
import { openSessionInChat } from '$lib/services/openInChat';
import { startPlaceRule } from '$lib/services/openPlace';
import ChatSidebar from '$lib/components/ChatSidebar.svelte';
import NavPlayer from '$lib/components/NavPlayer.svelte';
import NotificationPanel from '$lib/components/NotificationPanel.svelte';
import KanbanBoard from '$lib/components/KanbanBoard.svelte';
import { mountBand } from '$lib/components/_mountBand';

const [A, B] = ['proj-a', 'proj-b'];
const S = { home: mkSession('home-1', HOME), a: mkSession('a-1', A), b: mkSession('b-1', B) };
const NOTES: Record<string, string> = { 'note-a': A, 'note-b': B };
const NOW = '2026-12-18T00:00:00Z';
const card = (id: string, title: string) => ({
  id, title, content_preview: '', status: 'cabinet', priority: 'medium', due_date: null, project_id: A,
  folder_id: null, parent_id: null, note_type: null, sort_order: 0, tags: [], pinned: false, word_count: 0,
  created_at: NOW, updated_at: NOW,
});
const NOTE_CHIP = { view: 'note_editor', note_id: 'note-a', note_title: 'note-a', project_id: A, project_name: 'Alpha' };

let be: PlaceBackend;
let stops: Array<() => void>;

const thread = () => get(activeChatThreadId);
const desk = () => { const { view, context } = get(canvasState); return `${view}|${context.noteId ?? context.projectId ?? ''}`; };
const steps = () => get(deskSteps).map((s) => s.key);
const jobs = () => navigateTo({ view: 'jobs' });
const board = (projectId: string) => navigateTo({ view: 'kanban', projectId });
/** Holds only the first answer of `cmd` asked from now on. */
function holdFirst(cmd: string) {
  let asked = 0;
  return be.hold(cmd, () => ++asked === 1);
}

beforeAll(() => {
  forwardWindowEvents();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const win = globalThis.window as any;
  if (!win.DOMParser) win.DOMParser = DOMParser;
  if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
  if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
});
beforeEach(() => {
  localStorage.clear();
  be = makePlaceBackend();
  be.projects = [mkProject(A, 'Alpha'), mkProject(B, 'Beta')];
  be.sessions = Object.values(S);
  be.active = { [HOME]: S.home.id, [A]: S.a.id, [B]: S.b.id };
  be.notes = NOTES;
  h.invoke.mockImplementation(async (cmd: string, args: any) => {
    const out = await be.invoke(cmd, args);
    switch (cmd) {
      case 'get_note_ref': return { title: args.noteId, project_id: NOTES[args.noteId], folder_id: null, deleted_at: null };
      case 'get_project_notes_for_kanban': return [card('c1', 'Card one'), card('c2', 'Card two')];
      case 'get_sheet_card_summaries': return [];
      case 'create_note': return { id: 'new-note', title: 'Untitled', slug: 'new-note', project_id: A };
      case 'get_subtask_parent_note_id': return 'note-a';
      case 'get_notifications': return [];
      default: return out;
    }
  });
  projects.set(be.projects);
  activeProject.set(be.projects[0] as any);
  activeNote.set(null);
  jobSessionBackTarget.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} });
  setEditorSavePromise(Promise.resolve());
  clearBoardReturn();
  clearSubtaskHighlight();
  stops = [startPlaceRule(), startDeskHistory()];
});
afterEach(async () => {
  stops.forEach((s) => s());
  await settle(200);
  cleanup();
  document.querySelectorAll('[data-test-band-host]').forEach((el) => el.remove());
  streamManager.cancel();
  activeChatThreadId.set(null);
  playerTrack.set(null);
  setEditorSavePromise(Promise.resolve());
});

/** The real chat, in `session`, beside the page `startDesk` shows. */
async function chatIn(session: typeof S.a, startDesk: () => Promise<unknown> = async () => {}) {
  const { component } = render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
  await waitFor(() => expect(h.stream.length).toBeGreaterThan(0));
  await openSessionInChat(session);
  await startDesk();
  await settle(200);
  return component as any;
}

/** A reply in the open session has ended; the returned function sends its `navigate` payload. */
async function replying(): Promise<(navigate: Record<string, unknown>) => void> {
  const box = screen.getByPlaceholderText('Message your agents…');
  await fireEvent.input(box, { target: { value: 'open it for me' } });
  await fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(streamManager.isStreamingThread(thread()!)).toBe(true));
  const id = be.streamIds.at(-1)!;
  return (navigate) => h.stream.forEach((cb) => cb({ payload: { id, done: true, fullText: 'Here it is.', navigate } }));
}

async function noteChip(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector('.history-chip') as HTMLElement | null;
    expect(el).not.toBeNull();
    return el!;
  });
}
function giveChip(session: typeof S.a) {
  be.messages[session.id] = [{ id: 'm1', thread_id: session.id, role: 'assistant', content: 'I opened it', created_at: '', tool_calls: JSON.stringify([{ name: 'show_view', opened: NOTE_CHIP }]) } as any];
}

/** The newer click won: Jobs stays, with no Back step, no chat move, and no note. */
async function expectNewerKept(before: string[], session: typeof S.a) {
  await settle(200);
  expect(desk()).toBe('jobs|');
  expect(steps(), 'no new Back step').toEqual(before);
  expect(thread(), 'the chat stays').toBe(session.id);
  expect(get(activeNote)).toBeNull();
}

describe('#1250 a chat link or chip that answers late', () => {
  describe.each([['a Home session', S.home], ['a project session', S.b]])('from %s', (_name, session) => {
    it.each(['get_note', 'get_projects'])('note link, %s slow: the newer place wins', async (slow) => {
      const chat = await chatIn(session);
      const release = holdFirst(slow);
      const late = chat.navigateToNoteById('note-a');
      await settle();
      await jobs();
      const before = steps();
      release();
      await late;
      await expectNewerKept(before, session);
    });

    it('chip: the newer place wins', async () => {
      giveChip(session);
      await chatIn(session);
      const chip = await noteChip();
      await settle(200);
      const release = holdFirst('get_projects');
      const asked = be.count('get_projects');
      await fireEvent.click(chip);
      await waitFor(() => expect(be.count('get_projects')).toBe(asked + 1));
      await jobs();
      const before = steps();
      release();
      await expectNewerKept(before, session);
    });
  });

  it('note link, then another session is picked: nothing opens and the session stays', async () => {
    const chat = await chatIn(S.home, jobs);
    const release = holdFirst('get_note');
    const late = chat.navigateToNoteById('note-a');
    await openSessionInChat(S.b);
    const before = steps();
    release();
    await late;
    await expectNewerKept(before, S.b);
  });

  it('chip, then another session is picked: nothing opens and the session stays', async () => {
    giveChip(S.home);
    await chatIn(S.home, jobs);
    const chip = await noteChip();
    await settle(200);
    const release = holdFirst('get_projects');
    const asked = be.count('get_projects');
    await fireEvent.click(chip);
    await waitFor(() => expect(be.count('get_projects')).toBe(asked + 1));
    await openSessionInChat(S.b);
    const before = steps();
    release();
    await expectNewerKept(before, S.b);
  });

  it('chip, its own lookup slow: the newer place wins', async () => {
    giveChip(S.home);
    await chatIn(S.home, () => board(B));
    const chip = await noteChip();
    await settle(200);
    const release = holdFirst('get_note_ref');
    const asked = be.count('get_note_ref');
    await fireEvent.click(chip);
    await waitFor(() => expect(be.count('get_note_ref')).toBe(asked + 1));
    await jobs();
    const before = steps();
    release();
    await expectNewerKept(before, S.home);
  });

  it('chip, its own lookup slow, then another session is picked: nothing opens', async () => {
    giveChip(S.home);
    await chatIn(S.home, jobs);
    const chip = await noteChip();
    await settle(200);
    const release = holdFirst('get_note_ref');
    const asked = be.count('get_note_ref');
    await fireEvent.click(chip);
    await waitFor(() => expect(be.count('get_note_ref')).toBe(asked + 1));
    await openSessionInChat(S.b);
    const before = steps();
    release();
    await expectNewerKept(before, S.b);
  });

  it.each(['get_note', 'get_projects'])('a superseded note link whose %s fails shows no error line', async (slow) => {
    const chat = await chatIn(S.home);
    const release = holdFirst(slow);
    const late = chat.navigateToNoteById('note-a');
    await settle();
    await jobs();
    be.failing.add(slow);
    release();
    await late;
    await settle(200);
    expect(screen.queryByText(/Could not open note/)).toBeNull();
  });

  it('PIN: with nothing newer, a note link opens', async () => {
    const chat = await chatIn(S.home, jobs);
    await chat.navigateToNoteById('note-a');
    await waitFor(() => expect(desk()).toBe('note_editor|note-a'));
  });

  it('PIN: with nothing newer, a chip opens', async () => {
    giveChip(S.home);
    await chatIn(S.home, jobs);
    await fireEvent.click(await noteChip());
    await waitFor(() => expect(desk()).toBe('note_editor|note-a'));
  });
});

describe('#1250 the player\'s "Go to note" answering late', () => {
  async function goToNote() {
    render(NavPlayer);
    playerTrack.set({ attachmentId: 'att', src: 'x.mp3', title: 'Clip', noteId: 'note-a', breadcrumb: '' } as any);
    playerStatus.set('paused');
    const button = await waitFor(() => screen.getByTitle('Go to note'));
    await fireEvent.click(button);
  }

  it('the newer place wins, and the chat stays', async () => {
    await openSessionInChat(S.b);
    await board(B);
    const release = holdFirst('get_note');
    await goToNote();
    await jobs();
    const before = steps();
    release();
    await expectNewerKept(before, S.b);
  });

  it('a superseded lookup that fails shows no error', async () => {
    const release = holdFirst('get_note');
    await goToNote();
    await jobs();
    be.failing.add('get_note');
    release();
    await settle(200);
    expect(screen.queryByText('Could not open source note')).toBeNull();
  });

  it('PIN: with nothing newer, the note opens', async () => {
    await jobs();
    await goToNote();
    await waitFor(() => expect(desk()).toBe('note_editor|note-a'));
  });
});

describe('#1250 a subtask notification answering late', () => {
  const notif = {
    id: 'n-1', type: 'reminder', title: 'Due', body: 'b', source: 'system', read: 0,
    created_at: NOW, target_kind: 'subtask', target_id: 'sub-1',
  };
  function press() {
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    return (component as any).handleRowClick(notif) as Promise<void>;
  }

  it('the newer place wins, no highlight is asked for, and it is still marked read', async () => {
    await openSessionInChat(S.b);
    await board(B);
    const release = holdFirst('get_subtask_parent_note_id');
    const late = press();
    await jobs();
    const before = steps();
    release();
    await late;
    await expectNewerKept(before, S.b);
    expect(get(pendingSubtaskHighlight)).toBeNull();
    expect(be.count('mark_notification_read')).toBe(1);
  });

  it('PIN: with nothing newer, the parent note opens and the highlight is asked for', async () => {
    await jobs();
    await press();
    await waitFor(() => expect(desk()).toBe('note_editor|note-a'));
    expect(get(pendingSubtaskHighlight)).toEqual({ noteId: 'note-a', subtaskId: 'sub-1' });
  });
});

describe('#1250 a board card that waits', () => {
  async function onBoard() {
    await board(A);
    const view = render(KanbanBoard, { props: {} });
    mountBand();
    await waitFor(() => expect(screen.getByText('Card one')).toBeTruthy());
    return view;
  }
  const press = (title: string) => fireEvent.click(screen.getByText(title).closest('.pane-card') as HTMLElement);
  function slowSave() {
    let done!: () => void;
    trackEditorSave(new Promise<void>((r) => { done = r; }));
    return done;
  }

  it('card 1, then card 2, during a save: card 2 opens', async () => {
    await onBoard();
    const saved = slowSave();
    await press('Card one');
    await press('Card two');
    saved();
    await settle(200);
    expect(desk()).toBe('note_editor|c2');
  });

  it('a card, leave, come back, then the save lands: the board stays', async () => {
    await onBoard();
    const saved = slowSave();
    await press('Card one');
    await jobs();
    await board(A);
    const before = steps();
    saved();
    await settle(200);
    expect(desk()).toBe(`kanban|${A}`);
    expect(steps()).toEqual(before);
  });

  it.each([
    ['New Note', 'create_note'],
    ['New Sheet', 'create_sheet'],
  ])('%s slow, leave and come back: the new item is made and does not open', async (button, command) => {
    h.invoke.mockImplementation(((inner) => async (cmd: string, args: any) => {
      const out = await inner(cmd, args);
      return cmd === 'create_sheet' ? { note_meta: { id: 'new-sheet', title: 'Untitled Sheet', project_id: A } } : out;
    })(h.invoke.getMockImplementation()!));
    await onBoard();
    const release = holdFirst(command);
    await fireEvent.click(screen.getByTitle(button));
    await jobs();
    await board(A);
    release();
    await settle(200);
    expect(desk()).toBe(`kanban|${A}`);
    expect(be.count(command)).toBe(1);
  });

  it('PIN: with nothing newer, a card opens', async () => {
    await onBoard();
    await press('Card one');
    await waitFor(() => expect(desk()).toBe('note_editor|c1'));
  });

  it('PIN: with nothing newer, New Note opens', async () => {
    await onBoard();
    await fireEvent.click(screen.getByTitle('New Note'));
    await waitFor(() => expect(desk()).toBe('note_editor|new-note'));
  });
});

describe('#1250 what a finished reply wanted to open', () => {
  const BOARD = { view: 'kanban', project_id: A, project_name: 'Alpha' };

  it('a newer place picked during the lookup stays', async () => {
    await chatIn(S.a, () => board(A));
    const finish = await replying();
    const release = holdFirst('get_projects');
    const asked = be.count('get_projects');
    finish(BOARD);
    await waitFor(() => expect(be.count('get_projects')).toBe(asked + 1));
    await jobs();
    const before = steps();
    release();
    await expectNewerKept(before, S.a);
  });

  it('a session switched to during the lookup: the Desk is not touched', async () => {
    await chatIn(S.a, jobs);
    const finish = await replying();
    const release = holdFirst('get_projects');
    const asked = be.count('get_projects');
    finish(BOARD);
    await waitFor(() => expect(be.count('get_projects')).toBe(asked + 1));
    await openSessionInChat(S.b);
    const before = steps();
    release();
    await expectNewerKept(before, S.b);
  });

  it('the user\'s slow link lands first: the link\'s note stays', async () => {
    const chat = await chatIn(S.a, jobs);
    const finish = await replying();
    const releaseLink = holdFirst('get_note');
    const link = chat.navigateToNoteById('note-a');
    const releaseAgent = holdFirst('get_projects');
    const asked = be.count('get_projects');
    finish(BOARD);
    await waitFor(() => expect(be.count('get_projects')).toBe(asked + 1));
    releaseLink();
    await link;
    await waitFor(() => expect(desk()).toBe('note_editor|note-a'));
    releaseAgent();
    await settle(200);
    expect(desk()).toBe('note_editor|note-a');
  });

  it.each(['get_note', 'get_projects'])('the reply opens while the user\'s link is still loading (%s slow): the link opens on top', async (slow) => {
    const chat = await chatIn(S.a, jobs);
    const finish = await replying();
    const release = holdFirst(slow);
    const link = chat.navigateToNoteById('note-a');
    await settle();
    finish(BOARD);
    await waitFor(() => expect(desk()).toBe(`kanban|${A}`));
    release();
    await link;
    await settle(200);
    expect(desk()).toBe('note_editor|note-a');
    expect(thread()).toBe(S.a.id);
  });

  it('PIN: with nothing newer, it opens, and the chat does not move', async () => {
    await chatIn(S.a, jobs);
    const finish = await replying();
    finish({ view: 'kanban', project_id: B, project_name: 'Beta' });
    await waitFor(() => expect(desk()).toBe(`kanban|${B}`));
    await settle(200);
    expect(thread()).toBe(S.a.id);
  });
});
