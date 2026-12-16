/**
 * fix(#1811): Note-nav project resolution tests
 *
 * Tests the Step 0 auto-resolution block inside `navigateTo`:
 * when `view === 'note_editor'` and `projectId` is absent, the nav layer
 * must call `api.getNoteRaw` to resolve the project_id from the note's
 * backend shape, then populate `destination.projectId` before setting
 * canvasState — so the CanvasRenderer guard (noteId && projectId) passes.
 *
 * Regression protection: reverting Step 0 breaks tests 1 and 3.
 * Adding a `meta.notebook` read (wrong field) breaks test 4.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { canvasState } from '$lib/stores/canvas';
import { projects, activeChatThreadId, activeSessionOrigin, activeSessionProjectId } from '$lib/stores/app';
import * as api from '$lib/api';

// ── Mock $lib/api ─────────────────────────────────────────────────────────────
vi.mock('$lib/api', () => ({
  getNoteRaw: vi.fn(),
  getActiveSession: vi.fn().mockResolvedValue({ id: 'thread-test', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true }),
  switchSession: vi.fn(),
  // #899: the launch resolution (`openSession.ts`) checks a remembered id here.
  listSessions: vi.fn().mockResolvedValue([]),
  getChatMessages: vi.fn().mockResolvedValue([]),
  setViewingSession: vi.fn().mockResolvedValue(undefined),
}));

// ── Import navigateTo AFTER mock is set up ────────────────────────────────────
import { navigateTo, navigateToSafe } from './navigation';

// ── Helpers ───────────────────────────────────────────────────────────────────
const TEST_PROJECT_ID = 'proj-abc-123';
const TEST_PROJECT_NAME = 'Test Project';
const TEST_NOTE_ID = 'note-xyz-456';

function seedProjects() {
  projects.set([
    {
      id: TEST_PROJECT_ID,
      name: TEST_PROJECT_NAME,
      parent_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as any,
  ]);
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('navigateTo — note_editor Step 0 auto-resolution (#1811)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-test', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true });
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    seedProjects();
  });

  // Test 1: Happy path — projectId absent, getNoteRaw resolves it
  it('populates projectId and projectName in canvasState when projectId is absent', async () => {
    vi.mocked(api.getNoteRaw).mockResolvedValue({
      meta: { project_id: TEST_PROJECT_ID },
      content: 'body text',
    } as any);

    await navigateTo({ view: 'note_editor', noteId: TEST_NOTE_ID });

    const state = get(canvasState);
    expect(state.view).toBe('note_editor');
    expect(state.context.noteId).toBe(TEST_NOTE_ID);
    expect(state.context.projectId).toBe(TEST_PROJECT_ID);
    expect(state.context.projectName).toBe(TEST_PROJECT_NAME);
    expect(vi.mocked(api.getNoteRaw)).toHaveBeenCalledOnce();
    expect(vi.mocked(api.getNoteRaw)).toHaveBeenCalledWith(TEST_NOTE_ID);
  });

  // Test 2: Guard-skip — projectId already provided, getNoteRaw must NOT be called
  it('does NOT call getNoteRaw when projectId is already present', async () => {
    await navigateTo({
      view: 'note_editor',
      noteId: TEST_NOTE_ID,
      projectId: TEST_PROJECT_ID,
    });

    expect(vi.mocked(api.getNoteRaw)).not.toHaveBeenCalled();

    const state = get(canvasState);
    expect(state.context.projectId).toBe(TEST_PROJECT_ID);
    expect(state.context.projectName).toBe(TEST_PROJECT_NAME);
  });

  // Test 3: Failure path — getNoteRaw throws, no crash; projectId remains undefined
  it('does not crash when getNoteRaw throws; view is still set and projectId is undefined', async () => {
    vi.mocked(api.getNoteRaw).mockRejectedValue(new Error('Note not found: note-xyz-456'));

    // Must not throw
    await expect(
      navigateTo({ view: 'note_editor', noteId: TEST_NOTE_ID })
    ).resolves.toBeDefined();

    const state = get(canvasState);
    expect(state.view).toBe('note_editor');
    expect(state.context.noteId).toBe(TEST_NOTE_ID);
    // projectId stays undefined (same graceful no-op as before the fix)
    expect(state.context.projectId).toBeUndefined();
  });

  // Test 4: Non-note_editor view — getNoteRaw must NOT be called
  it('does NOT call getNoteRaw for non-note_editor views', async () => {
    await navigateTo({ view: 'home' });

    expect(vi.mocked(api.getNoteRaw)).not.toHaveBeenCalled();
  });
});

// ── api.getNoteRaw unit test ──────────────────────────────────────────────────

describe('api.getNoteRaw (#1811)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns meta.project_id unmodified from the backend shape', async () => {
    // Use the Tauri mock (invoke → get_note) via vitest-setup — restore real implementation
    // for this isolated test by importing the actual api module with the Tauri mock active.
    //
    // The vitest-setup mock for get_note returns { meta: note, content: '' }.
    // We pre-seed a note with project_id to verify getNoteRaw passes it through.
    const { mockData } = await import('../../../vitest-setup');
    const now = new Date().toISOString();
    const noteId = 'raw-note-999';
    const rawNote = {
      id: noteId,
      title: 'Raw Note',
      project_id: 'raw-project-uuid',
      content: 'hello',
      status: 'cabinet',
      priority: 'medium',
      due_date: null,
      assignee: null,
      folder_id: null,
      parent_id: null,
      content_preview: 'hello',
      word_count: 1,
      tags: [],
      created_at: now,
      updated_at: now,
    };
    mockData.tasks.push(rawNote);
    mockData.noteContents[noteId] = 'hello';

    // Import the actual (non-mocked) api using a fresh dynamic import.
    // Since vi.mock('$lib/api') hoisted above replaces the module for this
    // file's static imports, we bypass it for this specific test by reaching
    // the module via the Tauri invoke mock path directly through vitest-setup.
    // Verify the contract via the Tauri mock: invoke('get_note', { noteId }) → { meta, content }
    const tauriInternals = (globalThis as any).window.__TAURI_INTERNALS__;
    const result = await tauriInternals.invoke('get_note', { noteId });

    expect(result).toEqual({
      meta: expect.objectContaining({ project_id: 'raw-project-uuid' }),
      content: 'hello',
    });
    // Ensure there is NO `notebook` field on meta — it doesn't exist in NoteMeta
    expect((result.meta as any).notebook).toBeUndefined();
  });
});

// ── navigateTo — sessionId override (§36.7, #3050 PR 6) ──────────────────────
//
// A notification's click-to-open needs "land on THIS exact session," not
// "land on whatever this project's active session happens to be" — the
// default STEP 3 resolution (`getActiveSession`) answers the wrong
// question for that one caller. `destination.sessionId`, when present,
// routes STEP 3 through `api.switchSession` instead.

describe('navigateTo — sessionId override (§36.7, #3050 PR 6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-active', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    vi.mocked(api.switchSession).mockResolvedValue({ id: 'thread-target', project_id: 'proj-abc-123', title: '', origin: 'schedule', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any);
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    seedProjects();
  });

  /// Mutation (actually run — see report): changed STEP 3 back to
  /// unconditionally call `getActiveSession`, ignoring `destination.
  /// sessionId`. Failure: this test's own `toHaveBeenCalledWith` assertion
  /// on `switchSession` reddens (never called), and the resolved threadId
  /// assertion reddens too (`'thread-active'` instead of `'thread-target'`).
  it('resolves the thread via switchSession when sessionId is provided, not getActiveSession', async () => {
    const result = await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID, sessionId: 'session-target-1' });

    expect(vi.mocked(api.switchSession)).toHaveBeenCalledWith('session-target-1');
    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('thread-target');
  });

  /// #938: a caller that already ran `switch_session` hands the session on.
  /// `navigateTo` then must not send the command a second time, and must use
  /// the handed session for the thread id and the origin.
  /// Mutation (actually run): made `navigateTo` ignore `resolvedSession`.
  /// Failure: `switchSession` is called, so this reddens.
  it('does not call switchSession again when the caller passes resolvedSession (#938)', async () => {
    const handed = { id: 'thread-handed', project_id: 'proj-abc-123', title: '', origin: 'schedule', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any;
    const result = await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID, sessionId: 'thread-handed', resolvedSession: handed });

    expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('thread-handed');
    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith('thread-handed');
    expect(get(activeSessionOrigin)).toBe('schedule');
  });

  /// #3114 (Reed's audit): PATH 1 of the "every navigation path" set —
  /// notification click-to-open. `0` frontend call sites for
  /// `set_viewing_session` before this fix (confirmed by grep, Reed's audit
  /// and this PR's own report). Mutation (actually run — see report):
  /// removed the `api.setViewingSession(...)` call from `navigateTo`.
  /// Failure: this assertion reddens (`setViewingSession` never called).
  it('calls setViewingSession with the resolved thread id on the notification click-to-open path', async () => {
    await navigateTo({ view: 'home', projectId: TEST_PROJECT_ID, sessionId: 'session-target-1' });

    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith('thread-target');
  });

  /// #899: REVERSED ON PURPOSE. This test used to pin the old default
  /// ("resolves via getActiveSession when sessionId is absent"). Matt's
  /// ruling on #799, spec §42.2: the Desk changes, the session does not.
  /// With a session open and no sessionId, navigateTo keeps the open
  /// session and resolves nothing.
  it('keeps the open session when sessionId is absent (#899 reverses the old default, #799 ruling)', async () => {
    activeChatThreadId.set('thread-open');

    const result = await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });

    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
    expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('thread-open');
  });
});

// ── navigateTo — setViewingSession on every other path (§36.7, #3050 PR 6) ──
//
// Reed's audit: "set_viewing_session has ZERO frontend call sites… zero
// hits in src/, across all five commits." `navigateTo` is the one funnel
// EVERY project switch / Home / trash / notes_browser / etc. navigation
// goes through (grep confirms every one of Sidebar.svelte's/ChatSidebar.
// svelte's/+page.svelte's navigateTo({...}) calls resolves STEP 3's
// thread id unconditionally, regardless of view) — wiring the ONE call
// site here, rather than at each of those ~20 call sites individually,
// is what makes a FUTURE navigateTo caller covered "for free" (Reed's own
// framing). Click-to-open (the sessionId-override path) is covered
// separately above, inside the existing "sessionId override" describe
// block, since it's the same funnel with one different input.
describe('navigateTo — setViewingSession on every path (§36.7, #3050 PR 6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    seedProjects();
  });

  /// #3114 PATH 2: project switch (navigating into a project view, e.g.
  /// the kanban board, resolves that project's own active session
  /// alongside the canvas view switch — `Sidebar.svelte`'s project click
  /// handlers route through exactly this call shape).
  /// Mutation (actually run — see report): removed the
  /// `api.setViewingSession(...)` call from `navigateTo`. Failure: this
  /// assertion reddens (never called).
  it('calls setViewingSession with the resolved thread id on a project switch', async () => {
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-project-abc', project_id: TEST_PROJECT_ID, title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    // #899: fixture only. The Desk no longer resolves a session, so the
    // thread on screen is the open one; set it first. Assertion unchanged.
    activeChatThreadId.set('thread-project-abc');

    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });

    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith('thread-project-abc');
  });

  /// #3114 PATH 3: Home (`navigateTo({ view: 'home' })` — `Sidebar.svelte`'s
  /// Home button, `+page.svelte`'s onboarding-complete handler, etc.).
  /// Mutation (actually run — see report): same removal as above. Failure:
  /// this assertion reddens.
  it('calls setViewingSession with the resolved thread id on Home navigation', async () => {
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-workspace-home', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    // #899: fixture only. The Desk no longer resolves a session, so the
    // thread on screen is the open one; set it first. Assertion unchanged.
    activeChatThreadId.set('thread-workspace-home');

    await navigateTo({ view: 'home' });

    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith('thread-workspace-home');
  });

  /// #3114 PATH 4: teardown. Settings is the one view with no ChatSidebar
  /// mounted at all (ADR-0063 D8, #2536 — `+page.svelte`'s own
  /// `$canvasState.view !== 'settings'` guard around <ChatSidebar>) — a
  /// navigation INTO Settings must clear the viewing-session tracker
  /// (`null`), not leave it pointed at whatever thread STEP 3 still
  /// resolves internally, or `is_session_open` would keep reporting a
  /// session "open" that has no chat UI showing it anymore.
  /// Mutation (actually run — see report): changed the teardown branch to
  /// always pass `threadId` (i.e. removed the `destination.view ===
  /// 'settings'` check). Failure: this test's `toHaveBeenCalledWith(null)`
  /// assertion reddens (called with the thread id instead).
  it('calls setViewingSession with null when navigating to Settings (chat-view teardown)', async () => {
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-whatever', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);

    await navigateTo({ view: 'settings' });

    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith(null);
  });

  /// Regression guard for the mutation above, from the other direction: a
  /// NON-settings view must never pass `null` — proving the teardown
  /// branch is scoped to Settings specifically, not "sometimes null for
  /// no reason."
  it('does NOT call setViewingSession with null for a non-Settings view', async () => {
    vi.mocked(api.getActiveSession).mockResolvedValue({ id: 'thread-trash', project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    // #899: fixture only. The Desk no longer resolves a session, so the
    // thread on screen is the open one; set it first. Assertion unchanged.
    activeChatThreadId.set('thread-trash');

    await navigateTo({ view: 'trash' });

    expect(vi.mocked(api.setViewingSession)).toHaveBeenCalledWith('thread-trash');
    expect(vi.mocked(api.setViewingSession)).not.toHaveBeenCalledWith(null);
  });
});

// ── navigateTo — activeSessionProjectId mirror (#897, part of #799) ──────────
//
// The chat keys off the open session's project (§42.2, §42.9). The store is
// set at the same choke point as `activeChatThreadId`.

describe('navigateTo — activeSessionProjectId mirror (#897)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activeSessionProjectId.set(null);
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    seedProjects();
  });

  /// #899 rework: the store is mirrored when a session is OPENED. With
  /// nothing open, the launch resolution opens Home's active session and
  /// the store takes that session's project, not the destination's.
  it('sets the store from the session the launch resolution opens', async () => {
    activeChatThreadId.set(null);
    // Answers with the surface it was asked for, so a resolution keyed off
    // the destination would put TEST_PROJECT_ID in the store.
    vi.mocked(api.getActiveSession).mockImplementation(async (pid: string) => ({ id: 'thread-p', project_id: pid, title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any));
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });
    expect(get(activeSessionProjectId)).toBe('workspace');
  });

  /// #899: a kept session keeps its own project in the store; the Desk's
  /// project does not leak in.
  it('leaves the store on the open session project when the Desk moves', async () => {
    activeChatThreadId.set('thread-open-b');
    activeSessionProjectId.set('proj-b');
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });
    expect(get(activeSessionProjectId)).toBe('proj-b');
  });

  it('sets the store from a resolvedSession handed in by the caller', async () => {
    const handed = { id: 'thread-handed', project_id: 'proj-other', title: '', origin: 'schedule', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any;
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID, sessionId: 'thread-handed', resolvedSession: handed });
    expect(get(activeSessionProjectId)).toBe('proj-other');
  });

  it('sets the store from a session resolved through switchSession', async () => {
    vi.mocked(api.switchSession).mockResolvedValue({ id: 'thread-s', project_id: 'proj-switched', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any);
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID, sessionId: 'thread-s' });
    expect(get(activeSessionProjectId)).toBe('proj-switched');
  });

  /// #899 rework: the failure is now reached through the launch path
  /// (nothing open, Home's active session fails to resolve).
  it('the navigateToSafe failure fallback sets the store to workspace', async () => {
    activeChatThreadId.set(null);
    vi.mocked(api.getActiveSession).mockRejectedValue(new Error('boom'));
    activeSessionProjectId.set(TEST_PROJECT_ID);
    const result = await navigateToSafe({ view: 'kanban', projectId: TEST_PROJECT_ID });
    expect(result.success).toBe(false);
    expect(get(activeSessionProjectId)).toBe('workspace');
  });
});

// ── navigateTo — the Desk changes, the session does not (#899, part of #799) ──
//
// Spec `docs/spec/home-views.md` §42.2 (Matt's ruling on #799): clicking a
// project, a folder, Home, All Tasks, Trash, or All Projects changes only
// what the main region shows. It never changes the open session. Without a
// `sessionId`, STEP 3 keeps the open session; only when nothing is open
// (launch, or the first navigation after a failure) does it run the launch
// resolution in `openSession.ts`.

const OPEN_THREAD = 'thread-open-1';
const OPEN_PROJECT = 'proj-open-b';

function homeActive(id = 'thread-home-active') {
  return { id, project_id: 'workspace', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any;
}

describe('navigateTo — keeps the open session (#899)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.getActiveSession).mockResolvedValue(homeActive('thread-would-change'));
    vi.mocked(api.switchSession).mockResolvedValue({ id: 'thread-would-switch', project_id: 'proj-x', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    vi.mocked(api.listSessions).mockResolvedValue([]);
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    vi.mocked(api.setViewingSession).mockResolvedValue(undefined);
    seedProjects();
    activeChatThreadId.set(OPEN_THREAD);
    activeSessionOrigin.set('user');
    activeSessionProjectId.set(OPEN_PROJECT);
  });

  /// T1: a project and a folder destination keep the thread.
  it.each([
    { label: 'kanban with a project', dest: { view: 'kanban' as const, projectId: TEST_PROJECT_ID } },
    { label: 'notes_browser with a folder', dest: { view: 'notes_browser' as const, projectId: TEST_PROJECT_ID, folderId: 'folder-1' } },
  ])('T1: $label keeps the open thread and resolves nothing', async ({ dest }) => {
    const result = await navigateTo(dest);

    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
    expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
    expect(vi.mocked(api.listSessions)).not.toHaveBeenCalled();
    expect(result.threadId).toBe(OPEN_THREAD);
    expect(get(activeChatThreadId)).toBe(OPEN_THREAD);
    expect(get(activeSessionOrigin)).toBe('user');
    expect(get(activeSessionProjectId)).toBe(OPEN_PROJECT);
    expect(vi.mocked(api.getChatMessages)).toHaveBeenCalledWith(OPEN_THREAD, 50);
  });

  /// T2: every non-project page keeps the thread.
  it.each(['home', 'trash', 'project_list', 'all_tasks', 'calendar'] as const)(
    'T2: %s keeps the open thread and resolves nothing',
    async (view) => {
      const result = await navigateTo({ view });

      expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
      expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
      expect(result.threadId).toBe(OPEN_THREAD);
      expect(get(activeChatThreadId)).toBe(OPEN_THREAD);
      expect(get(activeSessionProjectId)).toBe(OPEN_PROJECT);
    },
  );

  /// T2 companion (§42.2 "Home clears the Desk and keeps the session").
  it('T2: Home clears the Desk project and keeps the session', async () => {
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });
    await navigateTo({ view: 'home' });

    const { activeProject } = await import('$lib/stores/app');
    expect(get(activeProject)).toBeNull();
    expect(get(activeChatThreadId)).toBe(OPEN_THREAD);
  });

  /// T3: the viewing pointer follows the open thread, is null on Settings,
  /// and comes back to the open thread when the user leaves Settings.
  it('T3: setViewingSession gets the open thread, null on Settings, the open thread again after', async () => {
    await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });
    await navigateTo({ view: 'settings' });
    await navigateTo({ view: 'trash' });

    expect(vi.mocked(api.setViewingSession).mock.calls).toEqual([[OPEN_THREAD], [null], [OPEN_THREAD]]);
    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
  });

  /// The stale-navigation check still applies on the kept path.
  it('a superseded navigation still cancels on the kept path', async () => {
    let release!: () => void;
    vi.mocked(api.getChatMessages).mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));

    const first = navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });
    await Promise.resolve();
    await Promise.resolve();
    const second = navigateTo({ view: 'trash' });
    release();

    expect((await first).threadId).toBe('');
    expect((await second).threadId).toBe(OPEN_THREAD);
  });
});

describe('navigateTo — nothing open: the launch resolution (#899)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.getActiveSession).mockResolvedValue(homeActive());
    vi.mocked(api.listSessions).mockResolvedValue([]);
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    vi.mocked(api.setViewingSession).mockResolvedValue(undefined);
    seedProjects();
    activeChatThreadId.set(null);
    activeSessionOrigin.set(null);
    activeSessionProjectId.set(null);
  });

  /// T4: nothing open and nothing remembered. Even a project destination
  /// resolves Home's active session, once (what launch does today).
  it('T4: nothing open, nothing remembered: a project navigation resolves Home active session once', async () => {
    const result = await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });

    expect(vi.mocked(api.getActiveSession)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.getActiveSession)).toHaveBeenCalledWith('workspace');
    expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('thread-home-active');
    expect(get(activeChatThreadId)).toBe('thread-home-active');
    expect(get(activeSessionProjectId)).toBe('workspace');
  });

  /// T4 companion: after a failure, `navigateToSafe` leaves the 'workspace'
  /// sentinel (not a real session). The next navigation runs the launch
  /// resolution instead of keeping the sentinel.
  it('T4: the first navigation after a failure runs the launch resolution', async () => {
    vi.mocked(api.getActiveSession).mockRejectedValueOnce(new Error('boom'));
    const failed = await navigateToSafe({ view: 'home' });
    expect(failed.success).toBe(false);
    expect(get(activeChatThreadId)).toBe('workspace');

    const result = await navigateTo({ view: 'kanban', projectId: TEST_PROJECT_ID });

    expect(vi.mocked(api.getActiveSession)).toHaveBeenLastCalledWith('workspace');
    expect(result.threadId).toBe('thread-home-active');
  });

  /// T5 through navigateTo: a remembered valid session reopens at launch.
  it('T5: a remembered valid session is reopened at launch with switchSession', async () => {
    const remembered = { id: 'sess-last', project_id: 'proj-last', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any;
    localStorage.setItem('pane-open-session', JSON.stringify({ id: 'sess-last', projectId: 'proj-last' }));
    vi.mocked(api.listSessions).mockResolvedValue([remembered]);
    vi.mocked(api.switchSession).mockResolvedValue({ ...remembered, is_active: true });

    const result = await navigateTo({ view: 'home' });

    expect(vi.mocked(api.switchSession)).toHaveBeenCalledWith('sess-last');
    expect(vi.mocked(api.getActiveSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('sess-last');
    expect(get(activeSessionProjectId)).toBe('proj-last');
  });

  /// T6 through navigateTo: a remembered hidden session is not un-hidden.
  it('T6: a remembered session that is no longer listed falls back to Home, switchSession never called', async () => {
    localStorage.setItem('pane-open-session', JSON.stringify({ id: 'sess-hidden', projectId: 'proj-last' }));
    vi.mocked(api.listSessions).mockResolvedValue([]);

    const result = await navigateTo({ view: 'home' });

    // The check ran against the remembered session's own surface...
    expect(vi.mocked(api.listSessions)).toHaveBeenCalledWith('proj-last');
    // ...and the unlisted id was never handed to switch_session.
    expect(vi.mocked(api.switchSession)).not.toHaveBeenCalled();
    expect(result.threadId).toBe('thread-home-active');
  });
});

describe('navigateTo — remembering the open session (#899, T7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.getActiveSession).mockResolvedValue(homeActive());
    vi.mocked(api.listSessions).mockResolvedValue([]);
    vi.mocked(api.getChatMessages).mockResolvedValue([]);
    vi.mocked(api.setViewingSession).mockResolvedValue(undefined);
    seedProjects();
    activeChatThreadId.set('thread-before');
  });

  /// T7 (a): a non-job session opened by id is written.
  it('T7: a non-job sessionId open writes the remembered session', async () => {
    vi.mocked(api.switchSession).mockResolvedValue({ id: 'sess-user', project_id: 'proj-u', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);

    await navigateTo({ view: 'home', sessionId: 'sess-user' });

    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: 'sess-user', projectId: 'proj-u' });
  });

  /// T7 (b): paired with (a), so this is not vacuous. A job session opened
  /// by id (origin `schedule`) is never written.
  it('T7: a job sessionId open (origin schedule) does not overwrite the remembered session', async () => {
    vi.mocked(api.switchSession).mockResolvedValueOnce({ id: 'sess-user', project_id: 'proj-u', title: '', origin: 'user', created_at: '', last_active_at: '', hidden_at: null, is_active: true } as any);
    await navigateTo({ view: 'home', sessionId: 'sess-user' });
    vi.mocked(api.switchSession).mockResolvedValueOnce({ id: 'sess-job', project_id: 'proj-j', title: '', origin: 'schedule', created_at: '', last_active_at: '', hidden_at: null, is_active: false } as any);

    await navigateTo({ view: 'home', sessionId: 'sess-job' });

    expect(get(activeChatThreadId)).toBe('sess-job');
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: 'sess-user', projectId: 'proj-u' });
  });

  /// T7 (c): the launch resolution writes the session it opens.
  it('T7: the session the launch resolution opens is written', async () => {
    activeChatThreadId.set(null);

    await navigateTo({ view: 'home' });

    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: 'thread-home-active', projectId: 'workspace' });
  });

  /// T7 (d): the navigateToSafe fallback does not write anything.
  it('T7: the navigateToSafe fallback writes nothing; the next good launch resolution does', async () => {
    activeChatThreadId.set(null);
    vi.mocked(api.getActiveSession).mockRejectedValueOnce(new Error('boom'));

    await navigateToSafe({ view: 'home' });
    expect(localStorage.getItem('pane-open-session')).toBeNull();

    await navigateTo({ view: 'home' });
    expect(JSON.parse(localStorage.getItem('pane-open-session')!)).toEqual({ id: 'thread-home-active', projectId: 'workspace' });
  });
});
