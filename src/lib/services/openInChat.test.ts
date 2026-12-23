/**
 * openInChat.test.ts: #904 (part of #799), spec `docs/spec/home-views.md`
 * §42.12 (ADR-0072).
 *
 * Opening a job's session switches the chat and leaves the Desk as it is.
 * From Settings, Settings closes and Home shows. A folded chat unfolds.
 *
 * The entry-point tests drive the real callers (the Jobs row, the bell, the
 * receipt, and the back action) with the real `navigateTo`, the real stores,
 * and the real `$lib/api` over a mocked `invoke`, so every backend command
 * (including the bell's raw `invoke('switch_session')`) goes through one
 * router. `openSessionInChat` is imported inside the tests that call it
 * directly, so the entry-point tests also run, and fail on their own
 * assertions, against code where the function does not exist yet.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, screen } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { canvasState } from '$lib/stores/canvas';
import {
  projects,
  activeProject,
  activeChatThreadId,
  activeSessionOrigin,
  activeSessionProjectId,
  chatSidebarOpen,
  jobSessionBackTarget,
} from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';
import { receiptAnchor } from '$lib/jobReceipt';
import { goToJobSessionBackTarget } from './jobSessionBack';
import NotificationPanel from '$lib/components/NotificationPanel.svelte';
import JobReceipt from '$lib/components/JobReceipt.svelte';
import ScheduledPanel from '$lib/components/ScheduledPanel.svelte';
import ChatSidebar from '$lib/components/ChatSidebar.svelte';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/services/streamManager', () => ({
  streamManager: {
    init: vi.fn().mockResolvedValue(undefined),
    consumePendingResult: vi.fn().mockReturnValue(false),
    getBuffer: vi.fn().mockReturnValue(''),
    isStreamingThread: vi.fn().mockReturnValue(false),
    reattachCallbacks: vi.fn(),
    getCapturedContext: vi.fn().mockReturnValue(null),
    setPendingResult: vi.fn(),
    startStream: vi.fn(),
  },
}));

// vitest-setup.ts stubs `window.dispatchEvent` as a no-op. The open hands
// its messages to ChatSidebar through `window.dispatchEvent`
// ('pane-navigation-complete'), so forward it to the real target the
// listeners are on. Without this no listener would ever see the event.
let originalDispatch: ((event: Event) => boolean) | undefined;
beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as any;
  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
  originalDispatch = win.dispatchEvent;
  win.dispatchEvent = (event: Event) => globalThis.dispatchEvent(event);
});
afterAll(() => {
  (globalThis.window as any).dispatchEvent = originalDispatch;
});

// Imported at run time (not statically) so the entry-point tests above the
// direct ones still run against code where this module does not exist.
const OPEN_IN_CHAT = resolve(__dirname, 'openInChat.ts');
async function importOpenInChat(): Promise<typeof import('./openInChat')> {
  return import(/* @vite-ignore */ OPEN_IN_CHAT);
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PROJ_P = { id: 'proj-p', name: 'Pinecone', parent_id: null, created_at: '', updated_at: '' } as any;
const PROJ_Q = { id: 'proj-q', name: 'Quartz', parent_id: null, created_at: '', updated_at: '' } as any;

function mkSession(id: string, project_id: string, origin: string, title = 'S') {
  return { id, project_id, title, origin, created_at: '', last_active_at: '', hidden_at: null, is_active: origin === 'user', agent_id: null } as any;
}

const JOB_P = mkSession('sess-job-p', PROJ_P.id, 'schedule', 'Morning brief');
const JOB_HOME = mkSession('sess-job-home', 'workspace', 'spawn', 'Home job');
const PREV = mkSession('sess-prev', 'workspace', 'user', 'Earlier chat');
const IN_P = mkSession('sess-in-p', PROJ_P.id, 'user', 'Pinecone chat');
const SESSIONS: Record<string, any> = { [JOB_P.id]: JOB_P, [JOB_HOME.id]: JOB_HOME, [PREV.id]: PREV, [IN_P.id]: IN_P };

function jobRow(session: any) {
  return {
    id: `job-${session.id}`,
    title: session.title,
    kind: 'recurring',
    agent: 'Agent',
    project: session.project_id === 'workspace' ? 'Home' : PROJ_P.name,
    project_id: session.project_id,
    next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: session.id,
    needs_ok: false,
  };
}

function bell(sessionId: string) {
  return {
    id: `notif-${sessionId}`,
    type: 'job_finished',
    title: 'Morning brief finished',
    body: 'done',
    source: 'system',
    read: 0,
    created_at: '2026-12-15 09:00:00',
    target_kind: 'session',
    target_id: sessionId,
  };
}

const receiptFields = (sessionId: string) => ({
  message_id: 'm1', job_run_id: 'run-1', job_run_outcome: 'finished', job_id: 'job-1', job_exists: true,
  job_name: 'Morning brief', job_session_id: sessionId, anchor_message_id: 'own-1', anchor_exists: true, needs_ok: false,
}) as any;

/** One stored row per session, in the DB's DESC order; the second is a hidden synthetic row. */
function storedRows(sessionId: string) {
  return [
    { id: `syn-${sessionId}`, thread_id: sessionId, role: 'user', content: 'job brief', synthetic: 1, created_at: '2026-12-15T09:00:02Z' },
    { id: `msg-${sessionId}`, thread_id: sessionId, role: 'assistant', content: `transcript of ${sessionId}`, created_at: '2026-12-15T09:00:01Z' },
  ];
}

let loadDelay: Record<string, Promise<void>> = {};

function routeInvoke(cmd: string, args: any = {}): any {
  switch (cmd) {
    case 'switch_session': {
      const s = SESSIONS[args.sessionId];
      if (!s) throw new Error(`no session ${args.sessionId}`);
      return { ...s };
    }
    case 'load_chat_messages': {
      const rows = storedRows(args.sessionId);
      const wait = loadDelay[args.sessionId];
      return wait ? wait.then(() => rows) : rows;
    }
    case 'get_active_session':
      return { ...PREV };
    case 'get_notifications':
      return [];
    case 'list_scheduled_jobs':
      return [jobRow(JOB_P), jobRow(JOB_HOME)];
    case 'get_agents':
    case 'list_sessions':
    case 'list_all_sessions':
    case 'get_projects':
      return [];
    default:
      return null;
  }
}

function viewingCalls(): Array<string | null> {
  return invokeMock.mock.calls.filter((c) => c[0] === 'set_viewing_session').map((c) => c[1]?.sessionId);
}

function setDesk(view: string, projectId?: string) {
  const project = projectId ? [PROJ_P, PROJ_Q].find((p) => p.id === projectId) : undefined;
  canvasState.set({
    view: view as any,
    data: {},
    context: { projectId, projectName: project?.name } as any,
  });
  activeProject.set(project ?? null);
}

function snapshotDesk() {
  return { canvas: structuredClone(get(canvasState)), project: get(activeProject) };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: any) => routeInvoke(cmd, args));
  loadDelay = {};
  localStorage.clear();
  projects.set([PROJ_P, PROJ_Q]);
  setDesk('kanban', PROJ_Q.id);
  activeChatThreadId.set(PREV.id);
  activeSessionOrigin.set('user');
  activeSessionProjectId.set('workspace');
  chatSidebarOpen.set(true);
  jobSessionBackTarget.set(null);
  receiptAnchor.set(null);
  sessionStore.reset();
});

afterEach(() => {
  document.body.innerHTML = '';
});

// ── #1215: a project's session never sits beside another project's item ──────

describe('#1215 the other direction: the session changes, and the Desk follows only when it must', () => {
  const deskNow = () => { const { view, context } = get(canvasState); return [view, context.projectId]; };

  it('#1215 Back to a project\'s session beside another project\'s item opens its own board', async () => {
    setDesk('note_editor', PROJ_Q.id);
    activeChatThreadId.set(JOB_HOME.id);
    invokeMock.mockImplementation(async (cmd: string, args: any) => (cmd === 'get_projects' ? [PROJ_P, PROJ_Q] : routeInvoke(cmd, args)));
    jobSessionBackTarget.set(IN_P.id);
    const events: any[] = [];
    const seen = (e: Event) => events.push((e as CustomEvent).detail);
    globalThis.addEventListener('pane-navigation-complete', seen);
    await goToJobSessionBackTarget();
    globalThis.removeEventListener('pane-navigation-complete', seen);
    expect(get(activeChatThreadId)).toBe(IN_P.id);
    expect(deskNow()).toEqual(['kanban', PROJ_P.id]);
    expect(events.map((e) => e.threadId), 'its messages are loaded once').toEqual([IN_P.id]);
  });

  it('its own item, and a page with no project, stay on the Desk', async () => {
    const { openSessionInChat } = await importOpenInChat();
    for (const [view, project] of [['project_config', PROJ_P.id], ['jobs', undefined], ['home', undefined]] as const) {
      setDesk(view, project);
      await openSessionInChat(IN_P);
      expect(deskNow()).toEqual([view, project]);
    }
  });

  it('Home\'s session sits beside anything', async () => {
    const { openSessionInChat } = await importOpenInChat();
    await openSessionInChat(PREV);
    expect(deskNow()).toEqual(['kanban', PROJ_Q.id]);
  });
});

// ── Red tests 1 to 6: the Desk does not move ────────────────────────────────

describe('#904: every job-open path leaves the Desk as it is', () => {
  /// Red 1. Today the row click moves the Desk to project P's board.
  it('1: the Jobs row click switches the chat and leaves canvasState deep-equal', async () => {
    const before = snapshotDesk();
    const { container } = render(ScheduledPanel, {});
    const rowEl = await waitFor(() => {
      const el = container.querySelector(`[data-testid="scheduled-row"][data-job-id="job-${JOB_P.id}"]`);
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await fireEvent.click(rowEl);
    await waitFor(() => expect(get(jobSessionBackTarget)).toBe(PREV.id));

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(canvasState)).toEqual(before.canvas);
    expect(get(activeProject)).toEqual(before.project);
  });

  /// Red 2. Today the bell moves the Desk to project P's board.
  it('2: the bell click switches the chat and leaves canvasState deep-equal', async () => {
    const before = snapshotDesk();
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_P.id));

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(jobSessionBackTarget)).toBe(PREV.id);
    expect(get(canvasState)).toEqual(before.canvas);
    expect(get(activeProject)).toEqual(before.project);
  });

  /// Red 3. Today the receipt moves the Desk to project P's board.
  it('3: the receipt Open session switches the chat and leaves canvasState deep-equal', async () => {
    const before = snapshotDesk();
    const { getByRole } = render(JobReceipt, { fields: receiptFields(JOB_P.id), content: 'done', timeText: '9:00 AM' });
    await fireEvent.click(getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(get(jobSessionBackTarget)).toBe(PREV.id));

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(receiptAnchor)).toEqual({ sessionId: JOB_P.id, messageId: 'own-1' });
    expect(get(canvasState)).toEqual(before.canvas);
    expect(get(activeProject)).toEqual(before.project);
  });

  /// Red 4. Today going back moves the Desk to the previous session's surface (Home).
  it('4: Back returns the chat to the previous session and leaves canvasState deep-equal', async () => {
    activeChatThreadId.set(JOB_P.id);
    activeSessionOrigin.set('schedule');
    activeSessionProjectId.set(PROJ_P.id);
    jobSessionBackTarget.set(PREV.id);
    const before = snapshotDesk();

    await goToJobSessionBackTarget();

    expect(get(activeChatThreadId)).toBe(PREV.id);
    expect(get(activeSessionOrigin)).toBe('user');
    expect(get(jobSessionBackTarget)).toBeNull();
    expect(get(sessionStore).activeSession?.id).toBe(PREV.id);
    expect(get(canvasState)).toEqual(before.canvas);
    expect(get(activeProject)).toEqual(before.project);
  });

  /// Red 5. Today the Desk leaves Home for project P's board.
  it('5: with the Desk on Home, a job of project P leaves the Desk on Home', async () => {
    setDesk('home');
    const before = snapshotDesk();
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_P.id));

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(canvasState).view).toBe('home');
    expect(get(canvasState)).toEqual(before.canvas);
  });

  /// Red 6. Today the chat stays folded and the Desk moves.
  it('6: a folded chat unfolds and the Desk stays put', async () => {
    chatSidebarOpen.set(false);
    const before = snapshotDesk();
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_P.id));

    expect(get(chatSidebarOpen)).toBe(true);
    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(canvasState)).toEqual(before.canvas);
  });

  /// PIN (passes on main by design): a failed switch_session changes nothing.
  it('PIN: a failed switch_session leaves the Desk, the thread, and the back target unchanged', async () => {
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'switch_session') throw new Error('session gone');
      return routeInvoke(cmd, args);
    });
    const before = snapshotDesk();
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_P.id));

    expect(get(activeChatThreadId)).toBe(PREV.id);
    expect(get(jobSessionBackTarget)).toBeNull();
    expect(get(canvasState)).toEqual(before.canvas);
    expect(viewingCalls()).toEqual([]);
  });
});

// ── Red tests 7 and 8: from Settings ────────────────────────────────────────

describe('#904: opening a job from Settings closes Settings and shows Home', () => {
  /// Red 7. Today the view becomes project P's board.
  it('7: Settings open, job of project P: the view becomes home, the thread is the job, the viewing slot is the job', async () => {
    setDesk('settings');
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_P.id));

    expect(get(canvasState).view).toBe('home');
    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(viewingCalls()).toContain(JOB_P.id);
    expect(viewingCalls()).not.toContain(null);
  });

  /// Red 8. Today the view becomes home but a folded chat stays folded.
  it('8: Settings open, Home job, chat folded: the view becomes home and the chat unfolds', async () => {
    chatSidebarOpen.set(false);
    setDesk('settings');
    const { component } = render(NotificationPanel, { panelOpen: true, onRefreshBadge: vi.fn() });
    await (component as any).handleRowClick(bell(JOB_HOME.id));

    expect(get(canvasState).view).toBe('home');
    expect(get(activeChatThreadId)).toBe(JOB_HOME.id);
    expect(get(chatSidebarOpen)).toBe(true);
    expect(viewingCalls()).toEqual([JOB_HOME.id]);
  });
});

// ── The function itself ─────────────────────────────────────────────────────

describe('#904: openSessionInChat', () => {
  async function load() {
    return (await importOpenInChat()).openSessionInChat;
  }

  it('sets the thread, origin, and project stores and the header session from the session', async () => {
    const openSessionInChat = await load();
    await openSessionInChat(JOB_P);

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(get(activeSessionOrigin)).toBe('schedule');
    expect(get(activeSessionProjectId)).toBe(PROJ_P.id);
    expect(get(sessionStore).activeSession?.id).toBe(JOB_P.id);
    // #938, moved from navigation.test.ts: the caller already sent
    // switch_session; the open never sends it a second time.
    expect(invokeMock.mock.calls.filter((c) => c[0] === 'switch_session')).toEqual([]);
  });

  it.each(['kanban', 'home', 'trash', 'all_tasks'])(
    'never writes canvasState when the Desk is %s',
    async (view) => {
      const openSessionInChat = await load();
      setDesk(view, view === 'kanban' ? PROJ_Q.id : undefined);
      const before = snapshotDesk();
      const writes: unknown[] = [];
      const unsub = canvasState.subscribe((v) => writes.push(v));
      writes.length = 0;

      await openSessionInChat(JOB_P);
      unsub();

      expect(writes).toEqual([]);
      expect(get(canvasState)).toEqual(before.canvas);
    },
  );

  /// The finished-bell gate: the viewing slot is the opened session, never null.
  it('tells the backend the opened session is being viewed, never null', async () => {
    const openSessionInChat = await load();
    await openSessionInChat(JOB_P);

    expect(viewingCalls()).toEqual([JOB_P.id]);
  });

  it('a failed setViewingSession is logged and the open still completes', async () => {
    const openSessionInChat = await load();
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'set_viewing_session') throw new Error('backend down');
      return routeInvoke(cmd, args);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events: any[] = [];
    const onNav = (e: Event) => events.push((e as CustomEvent).detail);
    globalThis.addEventListener('pane-navigation-complete', onNav);

    await openSessionInChat(JOB_P);
    globalThis.removeEventListener('pane-navigation-complete', onNav);

    expect(warn.mock.calls.some((c) => String(c[0]).includes('setViewingSession'))).toBe(true);
    warn.mockRestore();
    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(events.map((d) => d.threadId)).toEqual([JOB_P.id]);
  });

  it('dispatches pane-navigation-complete with the session messages in display order, hidden rows filtered', async () => {
    const openSessionInChat = await load();
    const events: any[] = [];
    const onNav = (e: Event) => events.push((e as CustomEvent).detail);
    globalThis.addEventListener('pane-navigation-complete', onNav);

    await openSessionInChat(JOB_P);
    globalThis.removeEventListener('pane-navigation-complete', onNav);

    expect(events).toHaveLength(1);
    expect(events[0].threadId).toBe(JOB_P.id);
    expect(events[0].shouldLoadMessages).toBe(true);
    expect(events[0].shouldClearMessages).toBe(true);
    expect(events[0].messages.map((m: any) => m.id)).toEqual([`msg-${JOB_P.id}`]);
    expect(invokeMock).toHaveBeenCalledWith('load_chat_messages', expect.objectContaining({ sessionId: JOB_P.id, limit: 50 }));
  });

  it('unfolds a folded chat', async () => {
    const openSessionInChat = await load();
    chatSidebarOpen.set(false);
    await openSessionInChat(JOB_P);
    expect(get(chatSidebarOpen)).toBe(true);
  });

  it('never clears the back target on the way in', async () => {
    const openSessionInChat = await load();
    jobSessionBackTarget.set('sess-somewhere');
    await openSessionInChat(JOB_P);
    expect(get(jobSessionBackTarget)).toBe('sess-somewhere');
  });

  /// Moved from navigation.test.ts T7 (a) and (b), paired so (b) is not vacuous.
  it('T7: a non-job session is remembered for the next launch', async () => {
    const openSessionInChat = await load();
    await openSessionInChat(PREV);
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: PREV.id, projectId: 'workspace' });
  });

  it('T7: a job session is never written to pane-open-session', async () => {
    const openSessionInChat = await load();
    await openSessionInChat(PREV);
    await openSessionInChat(JOB_P);
    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: PREV.id, projectId: 'workspace' });
  });

  /// Red 9. Two overlapping opens: the slower first one does not overwrite the last.
  it('9: of two overlapping opens, the last wins', async () => {
    const openSessionInChat = await load();
    let release!: () => void;
    loadDelay[JOB_P.id] = new Promise<void>((r) => { release = r; });
    const events: any[] = [];
    const onNav = (e: Event) => events.push((e as CustomEvent).detail);
    globalThis.addEventListener('pane-navigation-complete', onNav);

    const first = openSessionInChat(JOB_P);
    const second = openSessionInChat(JOB_HOME);
    await second;
    release();
    await first;
    globalThis.removeEventListener('pane-navigation-complete', onNav);

    expect(get(activeChatThreadId)).toBe(JOB_HOME.id);
    expect(get(sessionStore).activeSession?.id).toBe(JOB_HOME.id);
    expect(events.map((d) => d.threadId)).toEqual([JOB_HOME.id]);
  });

  /// An open also supersedes a Desk navigation still in flight, so a late
  /// launch resolution cannot put its own session back in the chat.
  it('a launch navigation still resolving does not overwrite a job opened meanwhile', async () => {
    const openSessionInChat = await load();
    const { navigateTo } = await import('./navigation');
    activeChatThreadId.set(null);
    let releaseLaunch!: () => void;
    const launchGate = new Promise<void>((r) => { releaseLaunch = r; });
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'get_active_session') { await launchGate; return { ...PREV }; }
      return routeInvoke(cmd, args);
    });

    const launch = navigateTo({ view: 'home' });
    await openSessionInChat(JOB_P);
    releaseLaunch();
    await launch;

    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(viewingCalls().at(-1)).toBe(JOB_P.id);
  });

  it('from Settings, shows Home and keeps the opened session', async () => {
    const openSessionInChat = await load();
    setDesk('settings');
    await openSessionInChat(JOB_P);
    expect(get(canvasState).view).toBe('home');
    expect(get(activeChatThreadId)).toBe(JOB_P.id);
    expect(viewingCalls()).toEqual([JOB_P.id]);
  });
});

// ── The event reaches ChatSidebar ───────────────────────────────────────────

describe('#904: ChatSidebar shows the opened session', () => {
  it('the navigation-complete handler runs and the job transcript is on screen, with the Desk unchanged', async () => {
    const { openSessionInChat } = await importOpenInChat();
    render(ChatSidebar, { layoutMode: 'centered', alwaysOpen: true });
    const before = snapshotDesk();
    const seen: string[] = [];
    const onNav = (e: Event) => seen.push((e as CustomEvent).detail.threadId);
    globalThis.addEventListener('pane-navigation-complete', onNav);

    await openSessionInChat(JOB_P);
    globalThis.removeEventListener('pane-navigation-complete', onNav);

    expect(seen).toEqual([JOB_P.id]);
    expect(await screen.findByText(`transcript of ${JOB_P.id}`)).toBeTruthy();
    expect(get(canvasState)).toEqual(before.canvas);
  });
});

// ── Red 10: nothing passes a session to navigateTo ──────────────────────────

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** The argument text of every `navigateTo(` call, parens balanced. */
function navigateToArgs(src: string): string[] {
  const out: string[] = [];
  const re = /\bnavigateTo\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') depth--;
      i++;
    }
    out.push(src.slice(start, i - 1));
  }
  return out;
}

describe('#904: navigateTo takes no session', () => {
  const SRC = resolve(__dirname, '..', '..');

  it('10: no non-test file under src/ passes sessionId or resolvedSession to navigateTo', () => {
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const code = stripComments(readFileSync(file, 'utf8'));
      for (const args of navigateToArgs(code)) {
        if (/\b(sessionId|resolvedSession)\b/.test(args)) hits.push(`${relative(SRC, file)}: ${args.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('10: NavigateDestination declares neither sessionId nor resolvedSession', () => {
    const code = stripComments(readFileSync(resolve(__dirname, 'navigation.ts'), 'utf8'));
    const iface = code.match(/export interface NavigateDestination\s*\{[^}]*\}/)?.[0] ?? '';
    expect(iface).toContain('view: CanvasViewType');
    expect(iface).not.toMatch(/\bsessionId\??:/);
    expect(iface).not.toMatch(/\bresolvedSession\??:/);
  });
});
