<script lang="ts">
  import { onMount, onDestroy, untrack, tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { activeTaskId, projects } from '$lib/stores/app';
  import type { Task, TaskStatus, CategoryWithColor } from '$lib/types';
  import * as api from '$lib/api';
  import { resolveDropIndex, normalizeInsertIndex, cardRectsFromElements, shouldShowIndicator } from '$lib/utils/dragReorderIndex';
  import Card from './Card.svelte';
  import { normalizeTask } from '$lib/utils/cardNormalizers';
  import { getStageColor } from '$lib/utils/stageColors';
  import TaskContextMenu from './TaskContextMenu.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import BoardFolderTabs from './BoardFolderTabs.svelte';
  import {
    boardTabFolders,
    filterCardsByFolder,
    folderTabCounts,
    effectiveBoardFolder,
    reorderIntoSlots,
    folderTabDomId,
  } from '$lib/utils/boardFolderFilter';

  import * as noteService from '$lib/services/noteService';
  import * as entityService from '$lib/services/entityService';
  import { get } from 'svelte/store';
  import { editorSavePromise, whenEditorSaved } from '$lib/stores/editorSave';
  import { canvasState } from '$lib/stores/canvas';
  import { navigateTo } from '$lib/services/navigation';
  import { rememberBoardReturn, clearBoardReturn, takeBoardScroll, type BoardScroll, type PendingBoardScroll } from '$lib/stores/boardReturn';
  import { applyMoveToTasks } from '$lib/utils/moveTargets';
  import { resolveHeaderButtonMode, type HeaderButtonMode } from '$lib/utils/newSheetButtonLayout';
  import { noteMetaToTask } from '$lib/utils/cardNormalizers';
  import {
    ENTITY_CATEGORY,
    ENTITY_NOTE,
    ENTITY_SHEET,
    REASON_DELETED,
    subscribeDataChanged,
    type DataChangedPayload,
  } from '$lib/refreshEvent';

  let tasks: Task[] = $state([]);

  // #910: the load effect keys off this derived id, not the whole `$canvasState`
  // store. Any store write (a tab click writes `context.folderId`) would re-run
  // an effect that reads the store, and loadTasks() swaps the columns for
  // "Loading tasks..." (the #2951 class of bug).
  const boardProjectId = $derived($canvasState.context.projectId);

  // #910: the folder tabs come from `$projects` (which Sidebar keeps current),
  // so a created, renamed, moved, or deleted folder updates the row with no
  // listener here. The selected tab is `context.folderId`; anything that is not
  // a tab is All cards.
  const tabFolders = $derived(boardTabFolders($projects, boardProjectId));
  // A cold start with an empty `$projects` must never clear a valid folder.
  const projectsLoaded = $derived(!!boardProjectId && $projects.some(p => p.id === boardProjectId));
  // #912: the row is always shown once the project is loaded, even for one
  // folder or none (All cards, the tabs, and the "+").
  const tabRowShown = $derived(projectsLoaded);
  const effectiveFolderId = $derived(
    tabRowShown ? effectiveBoardFolder($canvasState.context.folderId, tabFolders) : null,
  );
  const tabCounts = $derived(folderTabCounts(tasks, tabFolders));

  // #1121: the dot in the header. The category is the project's own (`$projects`
  // is patched by the `project/edited` events, so this follows a change with no
  // reload). The colour comes from `api.listCategories()`, the left menu's own
  // source, kept here as one list. The dot is drawn only once both have loaded.
  let categories: CategoryWithColor[] = $state([]);
  let categoriesLoaded = $state(false);
  const boardProject = $derived($projects.find(p => p.id === boardProjectId));
  const categoryName = $derived(boardProject?.category?.trim() || null);
  const categoryDotShown = $derived(projectsLoaded && categoriesLoaded);
  const categoryColor = $derived(
    categoryName ? categories.find(c => c.category === categoryName)?.color : undefined,
  );
  const categoryLabel = $derived(categoryName ?? 'Uncategorized');

  async function loadCategories() {
    try {
      categories = await api.listCategories();
      categoriesLoaded = true;
    } catch (e) {
      console.error('[KANBAN] Failed to load categories for the header dot:', e);
    }
  }

  // The one writer for a tab click: `folderId` and `folderName` in the context
  // and nothing else (no `view` key, no navigateTo), so nothing reloads.
  function selectFolder(folderId: string | null) {
    const folderName = folderId ? get(projects).find(p => p.id === folderId)?.name : undefined;
    canvasState.update(state => ({
      ...state,
      context: { ...state.context, folderId: folderId ?? undefined, folderName },
    }));
  }
  // #912: the card labels' folder names come from `$projects` (every direct
  // child of the board's project, system folders included), so a rename, which
  // emits no data-changed event, shows on the cards at once.
  const folderNameMap: Map<string, string> = $derived(
    new Map(
      boardProjectId
        ? $projects.filter(p => p.parent_id === boardProjectId).map((f): [string, string] => [f.id, f.name])
        : [],
    ),
  );
  // #2339 PR 15a: card-face summaries (col/row/formula counts + col types)
  // for whichever visible tasks are sheet notes, keyed by note id. Fetched
  // in one batched call per loadTasks() pass — see cardSummaryFor() below,
  // the single seam every <Card> call site in this file reads through.
  let sheetSummaries: Map<string, import('$lib/types').SheetCardSummary> = $state(new Map());

  function cardSummaryFor(task: Task) {
    if (task.note_type !== 'sheet') return undefined;
    const s = sheetSummaries.get(task.id);
    if (!s) return undefined;
    return { colCount: s.col_count, rowCount: s.row_count, formulaCount: s.formula_count, colTypes: s.col_types };
  }

  let contextMenuTask: Task | null = $state(null);
  let contextMenuPos: { x: number; y: number } | null = $state(null);
  // #914: the card that opened the menu, so focus can go back to it.
  let contextMenuOpener: HTMLElement | null = $state(null);
  // #914: a visually hidden polite line that says where a moved card went.
  let moveAnnouncement = $state('');
  // #914: where focus goes when the moved card is no longer on screen.
  let kanbanColumnsEl: HTMLElement | null = $state(null);
  let deleteConfirmTask: Task | null = $state(null);

  let loading = $state(false);
  let error = $state('');
  let draggedTask: Task | null = $state(null);
  let dragOverColumn: TaskStatus | null = $state(null);

  // #2334 (container-level relocation): Cabinet reorder-drag state. Distinct from
  // draggedTask/dragOverColumn (the pre-existing status-change drag path) so the
  // event-propagation contract can distinguish "drag originated on a Cabinet card"
  // (reorder) from "drag originated on a task card" (status-change) for THIS
  // specific gesture. handleCardDragStart sets both this AND draggedTask so a
  // Cabinet-card drag that gets dropped outside a card (into empty Cabinet column
  // space, or another column entirely) still flows correctly through the existing
  // handleDrop status-change path.
  // cabinetDropIndicatorIndex is the coordinate-resolved insertion slot (0..N),
  // shared by both the drop-indicator render and the actual drop resolution — one
  // source of truth for "where will this land" (see dragReorderIndex.ts).
  let cabinetDragSourceId: string | null = $state(null);
  let cabinetDropIndicatorIndex: number | null = $state(null);
  let cabinetColumnContentEl: HTMLDivElement | undefined = $state(undefined);

  // #2874 Kanban collapse: every column can be collapsed, not just Done or
  // columns over 5 cards (Matt's ruling 1). Done still defaults collapsed
  // (ruling 3) when no persisted state exists yet for this project.
  let collapsedColumns = $state(new Set<TaskStatus>(['done'])); // overridden per-project in the $effect below once projectId is known

  // #2874 Kanban collapse persistence (Matt's ruling 2: survives a restart,
  // per project). Reuses the SAME mechanism `docs/spec/ui-layout.md`'s
  // "Column Collapse (Rails)" § "Persistence (SQLite, per-folder)" already
  // documents (the old folder view's cabinet/tasks rails used it too, until #920)
  // for a near-identical per-scope column-collapse feature: the generic `ai_settings` KV table via the existing
  // `get_ai_setting`/`set_ai_setting` Tauri commands (src-tauri/src/notes.rs,
  // already registered in lib.rs) — zero new Rust commands, zero new
  // migrations. That spec section explicitly documents Matt's ruling that a
  // PRIOR localStorage-based stub for this exact kind of state was rejected
  // in favor of SQLite; `ai_settings` is deliberately per-device (not in
  // `CRR_TABLES`), which is correct here too — collapse state is a local UI
  // preference, not synced data. Key format mirrors the folder-view's
  // `folder:{scopeId}:{column}:collapsed`: `kanban:{projectId}:{status}:collapsed`,
  // values are the literal strings 'true'/'false' (same convention).
  const KANBAN_COLUMN_STATUSES: TaskStatus[] = ['cabinet', 'todo', 'in_progress', 'review', 'done'];

  function kanbanCollapseKey(projectId: string, status: TaskStatus): string {
    return `kanban:${projectId}:${status}:collapsed`;
  }

  // Monotonic counter guarding the async get_ai_setting reads below — guards
  // like the old folder view's collapseLoadSeq did (#2335): if two project switches
  // fire in quick succession, an older/slower resolve must not overwrite
  // newer project's collapse state.
  let collapseLoadSeq = 0;

  // #915: true once the collapse state for the current load has arrived (or
  // failed open to the default), so the restore never runs against columns that
  // are about to change between collapsed and expanded.
  let collapseLoaded = $state(false);

  async function loadCollapsedColumns(projectId: string): Promise<void> {
    const mySeq = ++collapseLoadSeq;
    collapseLoaded = false;
    try {
      const results = await Promise.all(
        KANBAN_COLUMN_STATUSES.map(status =>
          invoke<string | null>('get_ai_setting', { key: kanbanCollapseKey(projectId, status) })
        )
      );
      if (mySeq !== collapseLoadSeq) return; // superseded — discard stale resolve
      const next = new Set<TaskStatus>();
      KANBAN_COLUMN_STATUSES.forEach((status, i) => {
        const val = results[i];
        // Missing key (first-ever visit to this project) defaults per Matt's
        // ruling 3: Done collapsed, everything else expanded.
        const collapsed = val === null ? status === 'done' : val === 'true';
        if (collapsed) next.add(status);
      });
      collapsedColumns = next;
      collapseLoaded = true;
    } catch (e) {
      if (mySeq !== collapseLoadSeq) return; // superseded — discard stale resolve
      console.error('[KANBAN-COLLAPSE] Failed to load collapse state for project', projectId, ':', e);
      // Fail open to the documented default rather than leaving stale state
      // from a previous project.
      collapsedColumns = new Set<TaskStatus>(['done']);
      collapseLoaded = true;
    }
  }

  async function saveCollapsedColumn(projectId: string, status: TaskStatus, collapsed: boolean): Promise<void> {
    try {
      await invoke('set_ai_setting', {
        key: kanbanCollapseKey(projectId, status),
        value: String(collapsed),
      });
    } catch (e) {
      console.error('[KANBAN-COLLAPSE] Failed to save collapse state for project', projectId, 'status', status, ':', e);
    }
  }

  const columns: { status: TaskStatus; title: string; color: string }[] = [
    { status: 'cabinet', title: 'Cabinet', color: getStageColor('cabinet') },
    { status: 'todo', title: 'To Do', color: getStageColor('todo') },
    { status: 'in_progress', title: 'In Progress', color: getStageColor('in_progress') },
    { status: 'review', title: 'Review', color: getStageColor('review') },
    { status: 'done', title: 'Done', color: getStageColor('done') }
  ];

  async function handleNewTaskEvent() {
    await handleCreateNewTask();
  }

  // handleTaskMetaChanged (the old `pane-task-meta-changed` partial-field
  // patch) deleted (#2972 stage 3, item 2 — ruling 4 folds it in): the
  // handler below already does a strict superset (full entity patch, plus
  // insert/remove) for the same `reason: "edited"` case.

  // #2972 stage 2 (§34.5, ruling 5's literal example — see §34): the board's
  // single pane-data-changed handler. Branches on entity_id/reason and
  // patches/inserts/removes exactly one card — never a full loadTasks()
  // reload. Replaces the old `window.addEventListener('pane-data-changed',
  // loadTasks)`/`('pane-note-created', loadTasks)` full-reload registrations
  // (§34.2's "Replaced" verdict for both). Delivered via Tauri's listen()
  // (not window.addEventListener) because this is the backend-emitted
  // channel — Tauri IPC is invisible to DOM listeners (#2215).
  async function handleDataChangedEvent(payload: DataChangedPayload) {
    const { entity_id, entity_type, reason } = payload;
    // #1121: a category was added, renamed, recoloured, or deleted: read the list again.
    if (entity_type === ENTITY_CATEGORY) {
      await loadCategories();
      return;
    }
    // The board only ever shows note/sheet entities as cards.
    if (entity_type !== ENTITY_NOTE && entity_type !== ENTITY_SHEET) return;

    if (reason === REASON_DELETED) {
      tasks = tasks.filter(t => t.id !== entity_id);
      return;
    }

    try {
      // Single-entity read (not a full loadTasks()) — §34.5's required
      // shape. `api.readNote()`, not `entityService.getNote()` — the raw
      // backend `NoteMeta` shape (`status`/`priority`/`due_date`) needs
      // `api.readNote()`'s existing task_status/task_priority/task_due_date
      // remap (api.ts's `readNote`) before `noteMetaToTask()` below can read
      // it; `entityService.getNote()` returns the unmapped raw shape.
      const noteData = await api.readNote('', entity_id);
      const projectId = $canvasState.context.projectId;
      const belongsHere = projectId ? noteData.meta.project_id === projectId : true;
      const idx = tasks.findIndex(t => t.id === entity_id);

      if (!belongsHere) {
        // Moved out of this board's project, or created elsewhere — remove
        // if present, otherwise nothing to do.
        if (idx !== -1) tasks = tasks.filter(t => t.id !== entity_id);
        return;
      }

      const patched = noteMetaToTask(noteData.meta);
      if (idx === -1) {
        // Not yet present — created, or moved into this board. Insert.
        tasks = [...tasks, patched];
        loadSheetSummaries().catch(() => {}); // best-effort, matches loadTasks()'s own non-blocking posture
      } else {
        // Already present — patch only this entry's changed fields, same
        // DOM node identity preserved by Svelte's keyed {#each ... (task.id)}.
        tasks = tasks.map(t => (t.id === entity_id ? { ...t, ...patched } : t));
      }
    } catch (e) {
      console.error('[KANBAN] Failed to patch/insert task for pane-data-changed event:', entity_id, e);
    }
  }

  function showTaskContextMenuById(e: MouseEvent, id: string) {
    const task = tasks.find(t => t.id === id);
    if (task) showTaskContextMenu(e, task);
  }

  function showTaskContextMenu(e: MouseEvent, task: Task) {
    contextMenuTask = task;
    contextMenuPos = { x: e.clientX, y: e.clientY };
    contextMenuOpener = (e.target as HTMLElement | null)?.closest?.('.pane-card') as HTMLElement | null ?? null;
  }

  function closeTaskContextMenu() {
    contextMenuTask = null;
    contextMenuPos = null;
    contextMenuOpener = null;
  }

  /**
   * #914: moves a card with the one `move_note` command, called as
   * AllTasksView calls it. The card is patched in place only
   * after the command resolves (no reload, no "Loading tasks...", same DOM
   * nodes); the backend's echo repeats the same patch harmlessly. Status,
   * priority, and sort order are never touched here. Resolves false on failure
   * so the menu can say so and stay open.
   */
  async function handleMoveCard(task: Task, targetProjectId: string, targetFolderId: string): Promise<boolean> {
    console.log('[KANBAN] Move card:', task.id, '->', targetProjectId, targetFolderId);
    try {
      await invoke('move_note', { noteId: task.id, targetProjectId, targetFolderId });
    } catch (e) {
      console.error('[KANBAN] Failed to move card:', task.id, e);
      return false;
    }
    tasks = applyMoveToTasks(tasks, task.id, targetProjectId, targetFolderId, boardProjectId);
    const all = get(projects);
    const projectName = all.find(p => p.id === targetProjectId)?.name ?? '';
    const folderName = all.find(p => p.id === targetFolderId)?.name ?? '';
    moveAnnouncement = `Moved "${task.title || 'Untitled'}" to ${projectName} › ${folderName}`;
    const opener = contextMenuOpener;
    closeTaskContextMenu();
    await tick();
    // Focus is never left on the body: the card if it is still there, else the
    // selected folder tab, else the board's columns.
    if (opener && opener.isConnected) {
      opener.focus();
    } else {
      const tab = tabRowShown ? document.getElementById(folderTabDomId(effectiveFolderId)) : null;
      (tab ?? kanbanColumnsEl)?.focus();
    }
    return true;
  }

  // #915 write: begin
  /**
   * Where the board is scrolled right now, read from the live DOM: the columns
   * row sideways and up and down, and each expanded column by its status. The
   * board is still mounted when this runs (the caller has not navigated yet).
   * Nothing is read on destroy, so a sidebar click leaves no record. Absent
   * while the board is loading (no columns row), so the record is as before.
   */
  function readScroll(): BoardScroll | undefined {
    const row = kanbanColumnsEl;
    if (!row) return undefined;
    const columns: Record<string, number> = {};
    for (const column of row.querySelectorAll<HTMLElement>('.kanban-column[data-status]')) {
      const content = column.querySelector<HTMLElement>('.column-content');
      if (content && column.dataset.status) columns[column.dataset.status] = content.scrollTop;
    }
    return { left: row.scrollLeft, top: row.scrollTop, columns };
  }

  /** The one place the board writes its return record: the gear and a card both end here. */
  function rememberThisBoard(projectId: string, folderId: string | null) {
    rememberBoardReturn(projectId, folderId, readScroll());
  }
  // #915 write: end

  /**
   * #913: the gear. Records the board being left (the effective folder tab,
   * never the raw context value) and opens the project's settings. No
   * `sessionId`: the open chat keeps its session while the Desk changes.
   */
  function handleOpenProjectSettings() {
    const projectId = boardProjectId;
    if (!projectId) return;
    rememberThisBoard(projectId, effectiveFolderId);
    navigateTo({ view: 'project_config', projectId });
  }

  function requestTaskDelete(task: Task) {
    closeTaskContextMenu();
    deleteConfirmTask = task;
  }

  async function confirmTaskDelete() {
    if (!deleteConfirmTask) return;
    const id = deleteConfirmTask.id;
    deleteConfirmTask = null;
    tasks = tasks.filter(t => t.id !== id);
    try {
      await api.moveToTrash(id);
    } catch (e) {
      console.error('Failed to delete task:', e);
      await loadTasks();
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    const meta = e.metaKey || e.ctrlKey;
    if (meta && e.key === 'n' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      handleCreateNewTask();
    }
  }

  // #2972 stage 3 (item 4): one shared helper hearing BOTH channels —
  // backend `listen()` AND the app `CustomEvent` — instead of Stage 2's
  // backend-only `listen()` registration. Resolves to the real unlisten
  // fn once registered; chained (not awaited) in onDestroy, same pattern
  // as Sidebar.svelte/AllTasksView.svelte's
  // registrations.
  let unlistenDataChanged: Promise<() => void> | null = null;

  onMount(() => {
    // Clears a note left open from whatever view came before, so the chat is
    // never told a note is open on the board. Shared with the other
    // views that call it; see noteService.clearStaleActiveNoteOnMount's own doc comment.
    noteService.clearStaleActiveNoteOnMount();
    // #915: a board opened by "Board" takes the scroll it was left at, once,
    // BEFORE the record is cleared. Any other way of opening a board gets none.
    scrollToRestore = takeBoardScroll(boardProjectId ?? undefined);
    // #913: any board mounting ends a settings round trip.
    clearBoardReturn();
    window.addEventListener('pane-new-task', handleNewTaskEvent);
    window.addEventListener('keydown', handleKeydown);
    loadCategories();
    unlistenDataChanged = subscribeDataChanged((payload) => {
      handleDataChangedEvent(payload);
    });

    // #2339 PR 15c: header-width-based New Sheet/New Note collapse tracking.
    if (kanbanHeaderEl) {
      headerResizeObs = new ResizeObserver(entries => {
        for (const entry of entries) {
          kanbanHeaderWidth = entry.contentRect.width;
        }
      });
      headerResizeObs.observe(kanbanHeaderEl);
    }
  });

  $effect(() => {
    const projectId = boardProjectId;
    if (projectId) {
      untrack(() => {
        void loadCollapsedColumns(projectId);
        // #1123: a board does not read its cards while a save from the note
        // that just closed is in flight, so a card never shows a stale title,
        // status, or folder. `loading` stays true meanwhile ("Loading tasks...",
        // and the scroll restore waits on it). The save settling is the event.
        loading = true;
        whenEditorSaved().then(() => loadTasks()).catch((e) => console.error('[KANBAN] Reload after the editor save failed:', e));
      });
    }
  });

  // #915 restore: begin
  // The scroll this board was opened to restore, taken in onMount. It is applied
  // once and then dropped. The signals are events, not delays: the load of the
  // cards has ended (`firstLoadDone`, not the first paint, which has no cards),
  // the collapse state has arrived, the project is in `$projects`, and the
  // columns row is bound. The effect runs after Svelte has updated the DOM, so
  // the cards are laid out when it writes.
  let scrollToRestore: PendingBoardScroll | null = $state(null);
  let firstLoadDone = $state(false);

  $effect(() => {
    const pending = scrollToRestore;
    if (!pending) return;
    // Another project, or another folder tab than the one the scroll belonged to
    // (deleted, or picked by the user before the load ended): the scroll is for
    // other cards, so it is dropped, not applied.
    if (pending.projectId !== boardProjectId) { scrollToRestore = null; return; }
    if (!projectsLoaded) return;
    if (pending.folderId !== effectiveFolderId) { scrollToRestore = null; return; }
    const row = kanbanColumnsEl;
    if (!row || !firstLoadDone || loading || error || !collapseLoaded) return;
    row.scrollLeft = pending.scroll.left;
    row.scrollTop = pending.scroll.top;
    for (const column of row.querySelectorAll<HTMLElement>('.kanban-column[data-status]')) {
      const top = pending.scroll.columns[column.dataset.status ?? ''];
      const content = column.querySelector<HTMLElement>('.column-content');
      // A status that is collapsed now has no content: nothing to restore there.
      if (top !== undefined && content) content.scrollTop = top;
    }
    scrollToRestore = null;
  });
  // #915 restore: end

  // #910: a selected folder that is not a tab falls back to All cards, and the
  // context is corrected once, but only after `$projects` holds the project.
  $effect(() => {
    if (!projectsLoaded) return;
    if ($canvasState.context.folderId && effectiveFolderId === null) {
      untrack(() => selectFolder(null));
    }
  });

  onDestroy(() => {
    window.removeEventListener('pane-new-task', handleNewTaskEvent);
    window.removeEventListener('keydown', handleKeydown);
    unlistenDataChanged?.then(fn => fn());
    headerResizeObs?.disconnect();
  });

  /**
   * #917: the one place the board leaves for a card. A card click, New Note,
   * New Sheet, and Cmd+N all end here. The item opens on the Desk
   * (`note_editor`), the board writes the return record first so Board comes
   * back to the folder tab the card was opened from, and nothing here touches
   * the chat session (no `sessionId`). `folderId` is the effective tab the
   * caller read when the user acted, never the raw context value.
   *
   * It waits for a save still in flight (as `selectNote` does), then checks the
   * board is still the view for this project: a create that finished after the
   * user went elsewhere must not pull them back. If the navigation throws, the
   * record is cleared so a failed open leaves nothing behind.
   */
  async function openCardOnDesk(noteId: string, projectId: string, folderId: string | null): Promise<void> {
    console.log('[KANBAN] Open on the Desk:', noteId, 'folder:', folderId ?? 'all');
    await editorSavePromise;
    const now = get(canvasState);
    if (now.view !== 'kanban' || now.context.projectId !== projectId) {
      console.log('[KANBAN] Not opening', noteId, ': the board is no longer the view for', projectId);
      return;
    }
    rememberThisBoard(projectId, folderId);
    try {
      await navigateTo({ view: 'note_editor', projectId, noteId });
    } catch (e) {
      console.error('[KANBAN] Failed to open the card on the Desk:', noteId, e);
      clearBoardReturn();
    }
  }

  async function loadTasks() {
    loading = true;
    error = '';

    try {
      const projectId = $canvasState.context.projectId;
      if (projectId) {
        // The folder names come from `$projects` (folderNameMap), not a second
        // call, so a failed tasks load is the only failure to report.
        try {
          tasks = await api.listNotesForKanban(projectId);
        } catch (reason) {
          console.error('Failed to load kanban tasks:', reason);
          error = 'Failed to load tasks. Please check if the database is properly initialized.';
          tasks = [];
        }
      } else {
        tasks = await api.listTasks();
      }
      if (!error) error = '';
      await loadSheetSummaries();
    } catch (e) {
      console.error('Failed to load tasks:', e);
      error = 'Failed to load tasks. Please check if the database is properly initialized.';
      // Don't let this fail completely - provide empty tasks
      tasks = [];
    } finally {
      loading = false;
      firstLoadDone = true;
    }
  }

  // #2339 PR 15a: fetches card summaries for whichever loaded tasks are
  // sheet notes, one batched call. Best-effort — a failure here must not
  // block the board from rendering; sheet cards just fall back to no
  // micro-grid data (still render title/glyph/pills fine without it).
  async function loadSheetSummaries() {
    const sheetIds = tasks.filter(t => t.note_type === 'sheet').map(t => t.id);
    if (sheetIds.length === 0) {
      sheetSummaries = new Map();
      return;
    }
    try {
      const summaries = await api.getSheetCardSummaries(sheetIds);
      sheetSummaries = new Map(summaries.map(s => [s.note_id, s]));
    } catch (e) {
      console.warn('Failed to load sheet card summaries:', e);
      sheetSummaries = new Map();
    }
  }

  // Cabinet order: sort_order, then newest first.
  function sortCabinet(list: Task[]): Task[] {
    return list.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
  }

  // #910: the one place the folder filter applies (counts, cards, reorder).
  function getTasksForColumn(status: TaskStatus): Task[] {
    const filtered = filterCardsByFolder(tasks, effectiveFolderId).filter(task => task.status === status);
    // Cabinet is a user-arranged shelf (drag-to-reorder, #2334) — must render
    // in sort_order order, not backend/array order. Task columns (todo/
    // in_progress/review/done) keep system ordering (priority/due_date) and
    // are intentionally left unsorted here.
    if (status === 'cabinet') {
      return sortCabinet(filtered);
    }
    return filtered;
  }

  function toggleColumnCollapse(status: TaskStatus) {
    const collapsed = !collapsedColumns.has(status);
    if (collapsed) {
      collapsedColumns.add(status);
    } else {
      collapsedColumns.delete(status);
    }
    collapsedColumns = new Set(collapsedColumns);
    // Write-immediately on toggle (single discrete click, no debounce needed
    // — the same rationale the old folder view's rails used).
    const projectId = $canvasState.context.projectId;
    if (projectId) void saveCollapsedColumn(projectId, status, collapsed);
  }

  function handleDragStart(id: string) {
    const task = tasks.find(t => t.id === id);
    if (task) draggedTask = task;
  }

  // ── Cabinet drag-reorder (#2334, relocated to container level) ──────────
  // The reorder drop handler lives on the cabinet column's .column-content
  // CONTAINER, not on per-card wrappers — the entire column surface, including
  // the seams between cards, is a valid reorder target. Drop-index resolution
  // and the drop indicator both derive from the same coordinate math
  // (dragReorderIndex.ts) — one source of truth for "where will this land".
  //
  // Mode disambiguation (relocated, not redesigned):
  //   - cabinetDragSourceId set  → drag originated on a Cabinet card → reorder,
  //     resolve drop index from pointer Y, call reorderNotes.
  //   - cabinetDragSourceId NOT set → existing status-change semantics, pass
  //     through to handleDrop.
  // The propagation contract from #2346 survives: stopPropagation() on the
  // container-level handler prevents handleDrop from also firing during a
  // reorder.
  //
  // The drag SOURCE stays per-card (handleCardDragStart, wired to Card's own
  // ondragstart via onDragStart) — only the DROP handling moved to the container.

  function handleCardDragStart(id: string, status: TaskStatus) {
    const task = tasks.find(t => t.id === id);
    if (!task) return;
    draggedTask = task;
    if (status === 'cabinet') cabinetDragSourceId = id;
  }

  function cabinetColumnDragOver(e: DragEvent) {
    e.preventDefault();
    if (!cabinetDragSourceId) return; // status-change drags use the column-level dragover highlight only
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (!cabinetColumnContentEl) return;
    const cabinetTasks = getTasksForColumn('cabinet');
    const rects = cardRectsFromElements(cabinetColumnContentEl.querySelectorAll('.cabinet-drag-wrap'));
    const rawDropIndex = resolveDropIndex(e.clientY, rects.length ? rects : cabinetTasks.map(t => ({ id: t.id, top: 0, height: 0 })));
    const sourceIdx = cabinetTasks.findIndex(t => t.id === cabinetDragSourceId);
    // #2334: suppress the indicator at the two identity-move slots (dropping
    // back into the dragged card's own slot, or the seam immediately below
    // it) so the UI never implies a move will happen when it won't.
    cabinetDropIndicatorIndex = shouldShowIndicator(sourceIdx, rawDropIndex) ? rawDropIndex : null;
  }

  function cabinetColumnDragLeave(e: DragEvent) {
    // Only clear when actually leaving the container (not moving between children).
    if (e.currentTarget instanceof HTMLElement && e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    cabinetDropIndicatorIndex = null;
  }

  async function cabinetColumnDrop(e: DragEvent) {
    // Not a Cabinet-originated drag — let the event bubble to the column-level
    // ondrop={handleDrop} unmodified (existing status-change semantics, e.g. a
    // task-column card dropped into Cabinet).
    if (!cabinetDragSourceId) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    // #3166 C52: `stopPropagation()` above means the column-level
    // `ondrop={handleDrop}` — the ONLY other place that clears
    // `dragOverColumn` — never fires for a Cabinet-internal reorder.
    // `dragOverColumn` is set unconditionally by `handleDragOver`/
    // `handleDragEnter` (neither checks `cabinetDragSourceId`), so
    // without this reset the Cabinet column stays stuck green after ANY
    // card reorder within it (image-thumbnail cards included — nothing
    // image-specific about the mechanism). Reset here, alongside the
    // other local-state resets below, so it covers every early `return`
    // in this function too (identity move, unresolved source/drop index),
    // not only the success path at the bottom.
    dragOverColumn = null;
    const dropIndicatorIndex = cabinetDropIndicatorIndex;
    cabinetDropIndicatorIndex = null;

    const sourceId = cabinetDragSourceId;
    cabinetDragSourceId = null;
    draggedTask = null;

    const cabinetTasks = getTasksForColumn('cabinet');
    const sourceIdx = cabinetTasks.findIndex(t => t.id === sourceId);
    if (sourceIdx === -1) return;

    let rawDropIndex = dropIndicatorIndex;
    if (rawDropIndex === null && cabinetColumnContentEl) {
      const rects = cardRectsFromElements(cabinetColumnContentEl.querySelectorAll('.cabinet-drag-wrap'));
      rawDropIndex = resolveDropIndex(e.clientY, rects.length ? rects : cabinetTasks.map(t => ({ id: t.id, top: 0, height: 0 })));
    }
    if (rawDropIndex === null) return;

    const insertIdx = normalizeInsertIndex(sourceIdx, rawDropIndex);
    if (insertIdx === sourceIdx) {
      console.debug('[Cabinet] no-op: identity move, sourceIdx=%d rawDropIndex=%d insertIdx=%d', sourceIdx, rawDropIndex, insertIdx);
      return; // dropped back in the same slot — no-op
    }

    const reordered = [...cabinetTasks];
    const [moved] = reordered.splice(sourceIdx, 1);
    reordered.splice(insertIdx, 0, moved);

    // #910: on a folder tab the shown cards swap into the slots they hold in
    // the whole cabinet, and the whole list is renumbered, so the other
    // folders' cards keep their order and no sort_order repeats. On All cards
    // the subset is the whole list, so nothing changes.
    const wholeCabinet = reorderIntoSlots(
      sortCabinet(tasks.filter(t => t.status === 'cabinet')),
      reordered,
    );

    // Gap-based sort_orders (step 1000, matching the new-note-on-top gap scheme)
    // so future new-note inserts (COALESCE(MIN(sort_order), 0) - 1000) never collide.
    const withOrders = wholeCabinet.map((t, idx) => ({ ...t, sort_order: idx * 1000 }));
    const orderById = new Map(withOrders.map(t => [t.id, t.sort_order]));

    // Optimistic local update — preserves the new Cabinet order immediately.
    tasks = tasks.map(t => orderById.has(t.id) ? { ...t, sort_order: orderById.get(t.id)! } : t);

    try {
      await entityService.reorderNotes(withOrders.map(t => [t.id, t.sort_order] as [string, number]));
    } catch (err) {
      console.error('[Cabinet] reorder persist failed:', err);
      await loadTasks(); // Resync with server truth on failure
    }
  }

  function cabinetCardDragEnd() {
    cabinetDragSourceId = null;
    cabinetDropIndicatorIndex = null;
    draggedTask = null;
  }

  function handleDragOver(event: DragEvent, status: TaskStatus) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    dragOverColumn = status;
  }

  async function handleDrop(event: DragEvent, targetStatus: TaskStatus) {
    event.preventDefault();
    dragOverColumn = null;

    if (!draggedTask || draggedTask.status === targetStatus) {
      if (draggedTask) {
        // Defect 2 (#2334 diagnosis): silent no-op guard — must be visible at debug level.
        console.debug('[Cabinet] drop: status unchanged, no-op', { noteId: draggedTask.id, from: draggedTask.status, to: targetStatus });
      }
      draggedTask = null;
      return;
    }

    const taskToMove = draggedTask;
    // Optimistic update
    tasks = tasks.map(t =>
      t.id === taskToMove.id
        ? { ...t, status: targetStatus, updated_at: new Date().toISOString() }
        : t
    );
    draggedTask = null;

    try {
      await api.updateTaskStatus(taskToMove.id, targetStatus);
    } catch (e) {
      console.error('Failed to update task status:', e);
      // Revert on error
      tasks = await api.listTasks();
    }
  }

  function handleDragEnter(event: DragEvent, status: TaskStatus) {
    event.preventDefault();
    dragOverColumn = status;
  }

  function handleDragLeave(event: DragEvent) {
    event.preventDefault();
  }

  async function handleCreateNewTask() {
    try {
      const projectId = $canvasState.context.projectId;
      if (!projectId) {
        console.error('No project context available');
        return;
      }

      // #2377: on All cards, omitting folder_id triggers the backend auto-assign
      // (create_note_internal, notes.rs) to the project's default folder. #911: on
      // a folder tab the note goes into that folder. This is the effective
      // folder, never the raw context value, so a stale id is never sent. It is
      // read once, before the create, so the record names the folder the note
      // went into even if the user switches tabs while it is created.
      const folderId = effectiveFolderId;
      const newNoteMeta = await api.createNoteInProject(projectId, folderId ?? undefined, 'Untitled', 'cabinet');

      // #917: open the new note on the Desk. The board unmounts and reloads on
      // return, so there is no loadTasks() here.
      await openCardOnDesk(newNoteMeta.id, projectId, folderId);
    } catch (e) {
      console.error('Failed to create new task:', e);
    }
  }

  // #2339 PR9 ruling 1: New Sheet button beside New Note. Calls create_sheet
  // (via api.createSheet); since #917 the new sheet opens on the Desk.
  let creatingSheet = $state(false);
  async function handleCreateNewSheet() {
    if (creatingSheet) return;
    creatingSheet = true;
    try {
      const projectId = $canvasState.context.projectId;
      if (!projectId) {
        console.error('No project context available');
        return;
      }
      // #911: the folder on a folder tab; on All cards the key is absent (#2377).
      const folderId = effectiveFolderId;
      const sheetData = await api.createSheet({
        project_id: projectId,
        title: 'Untitled Sheet',
        status: 'cabinet',
        ...(folderId ? { folder_id: folderId } : {}),
      });
      await openCardOnDesk(sheetData.note_meta.id, projectId, folderId);
    } catch (e) {
      console.error('Failed to create new sheet:', e);
    } finally {
      creatingSheet = false;
    }
  }

  // #2339 PR 15c — New Sheet button polish: three-step narrow collapse keyed to
  // the HOST HEADER's own rendered width, per docs/design/sheets/NOTES.md §A /
  // README.md "Addendum rulings" #7. Same ResizeObserver-on-own-wrapper pattern
  // as SessionDropdownHeader.svelte's containerWidth tracking.
  let kanbanHeaderEl: HTMLElement | null = $state(null);
  let kanbanHeaderWidth = $state(1200); // start wide to avoid a narrow-mode flash
  let headerResizeObs: ResizeObserver | null = null;
  let headerButtonMode: HeaderButtonMode = $derived(resolveHeaderButtonMode(kanbanHeaderWidth));

  // Caret popover (menu mode, header width < 720px). #2339 PR 15c collision
  // check: KanbanBoard's .kanban-header has no existing overflow/kebab menu
  // (grepped for kebab/overflow-menu/dots-btn/chevD-style affordances — none
  // found), so this caret is a genuinely new affordance, not a join. See PR body.
  let sheetCaretOpen = $state(false);

  function handleNewSheetFromCaret() {
    sheetCaretOpen = false;
    handleCreateNewSheet();
  }

  async function handleTaskUpdated(updatedTask: Task) {
    tasks = tasks.map(t => t.id === updatedTask.id ? updatedTask : t);
  }

  async function handleTaskDeleted(taskId: string) {
    tasks = tasks.filter(t => t.id !== taskId);
  }

  function handleNoteSelectById(id: string) {
    const projectId = boardProjectId;
    if (!projectId) {
      console.error('No project context available');
      return;
    }
    void openCardOnDesk(id, projectId, effectiveFolderId);
  }

  // #3044 item 5: openTaskDetail deleted — proven unreachable (zero
  // callers anywhere in this file or elsewhere in src/, confirmed by
  // grep across the whole tree).

  // Column icons removed - using colored dots instead
</script>

<!-- #502: test-support hook so e2e specs can assert "the board actually
     rendered" directly, instead of on a weaker CSS-class/text-content
     signal (see tests/e2e/502-sidebar-toggle-keyboard-click.spec.ts). -->
<div class="kanban-board" data-testid="kanban-board">
  <div class="kanban-header" bind:this={kanbanHeaderEl}>
    <div class="header-left">
      <!-- #1121: where the back arrow was. A dot in the project's category colour,
           never a button. It keeps its place (hidden) until the project and the
           category list have loaded, so the name never moves when it arrives. -->
      <span
        class="board-category-dot"
        class:board-category-dot--none={categoryDotShown && !categoryColor}
        class:board-category-dot--pending={!categoryDotShown}
        style:background-color={categoryDotShown ? categoryColor : undefined}
        role={categoryDotShown ? 'img' : undefined}
        aria-hidden={categoryDotShown ? undefined : 'true'}
        aria-label={categoryDotShown ? categoryLabel : undefined}
        title={categoryDotShown ? categoryLabel : undefined}
      ></span>
      <h2>{$canvasState.context.projectName || 'Tasks'}</h2>
    </div>
    <div class="kanban-actions">
      <!-- #2339 PR 15c: New Sheet sits LEFT of New Note (New Note stays rightmost
           and stays the labelled/primary action at every header width), per
           sheets-addendum.jsx's HostHeader ordering and its own annotation
           ("New Note stays primary and stays rightmost... New Sheet sits to its
           left, so the primary button never moves from where people reach for it"). -->
      {#if headerButtonMode !== 'menu'}
        <button
          class="add-sheet-btn btn--outline"
          class:add-sheet-btn--icon-only={headerButtonMode === 'icon'}
          onclick={handleCreateNewSheet}
          disabled={creatingSheet}
          title="New Sheet"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor">
            <path d="M7 2V12M2 7H12" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          {#if headerButtonMode === 'full'}New Sheet{/if}
        </button>
      {/if}
      <button
        class="add-task-btn"
        onclick={handleCreateNewTask}
        title="New Note"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor">
          <path d="M7 2V12M2 7H12" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
        New Note
      </button>
      {#if headerButtonMode === 'menu'}
        <div class="sheet-caret-wrap">
          <button
            class="sheet-caret-btn"
            onclick={() => sheetCaretOpen = !sheetCaretOpen}
            title="More create options"
            aria-haspopup="menu"
            aria-expanded={sheetCaretOpen}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6,9 12,15 18,9"/>
            </svg>
          </button>
          {#if sheetCaretOpen}
            <div class="sheet-caret-overlay" onclick={() => sheetCaretOpen = false}></div>
            <div class="sheet-caret-menu" role="menu">
              <button class="sheet-caret-item" onclick={handleNewSheetFromCaret} disabled={creatingSheet}>
                <span class="sheet-caret-icon sheet-caret-icon--accent">
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor">
                    <path d="M7 2V12M2 7H12" stroke-width="1.5" stroke-linecap="round"/>
                  </svg>
                </span>
                New Sheet
              </button>
            </div>
          {/if}
        </div>
      {/if}
      <!-- #913: the gear is the last child of .kanban-actions at every header
           width and never folds into the caret menu. "Project settings" (lower
           case s) on purpose: the pane-driver's getByTitle('Settings') is a
           case-sensitive substring match and must stay unique. -->
      <button
        class="project-settings-btn"
        type="button"
        aria-label="Project settings"
        title="Project settings"
        disabled={!boardProjectId}
        onclick={handleOpenProjectSettings}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3"/>
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>
        </svg>
      </button>
    </div>
  </div>



  {#if tabRowShown}
    <BoardFolderTabs
      folders={tabFolders}
      allCount={tabCounts.all}
      counts={tabCounts.byFolder}
      selectedId={effectiveFolderId}
      onselect={selectFolder}
      projectId={boardProjectId}
    />
  {/if}

  <div class="kanban-split-view">
    <div
      class="kanban-left-panel"
      role={tabRowShown ? 'tabpanel' : undefined}
      aria-labelledby={tabRowShown ? folderTabDomId(effectiveFolderId) : undefined}
    >
    {#if loading}
      <div class="loading">Loading tasks...</div>
    {:else if error}
      <div class="error">{error}</div>
    {:else}
    <div class="kanban-columns" tabindex="-1" bind:this={kanbanColumnsEl}>
      {#each columns as column}
        <div
          class="kanban-column"
          data-status={column.status}
          class:collapsed={collapsedColumns.has(column.status)}
          class:drag-target={dragOverColumn === column.status && (draggedTask?.status !== column.status || column.status === 'cabinet')}
          role="region"
          aria-label={column.title}
          ondragover={(e) => handleDragOver(e, column.status)}
          ondragenter={(e) => handleDragEnter(e, column.status)}
          ondragleave={handleDragLeave}
          ondrop={(e) => handleDrop(e, column.status)}
        >
          <div 
            class="column-header" 
            onclick={() => toggleColumnCollapse(column.status)}
            style:cursor="pointer"
            title={collapsedColumns.has(column.status) ? 'Expand column' : 'Collapse column'}
          >
            <span class="column-dot" style:background={column.color}></span>
            <span class="column-title">{column.title}</span>
            <span class="column-count">{getTasksForColumn(column.status).length}</span>
            <span class="collapse-indicator">
              {collapsedColumns.has(column.status) ? '▶' : '▼'}
            </span>
          </div>

          {#if !collapsedColumns.has(column.status)}
            {#if column.status === 'cabinet'}
              <!-- #2334 (container-level relocation): the reorder drop handler lives
                   HERE, on .column-content — not on per-card wrappers. The entire
                   column surface, including the seams/gaps between cards, is a
                   valid reorder target. Mode disambiguation (cabinetDragSourceId
                   set → reorder, unset → falls through to the column-level
                   handleDrop) happens in cabinetColumnDrop. -->
              <div
                class="column-content"
                bind:this={cabinetColumnContentEl}
                ondragover={cabinetColumnDragOver}
                ondragleave={cabinetColumnDragLeave}
                ondrop={cabinetColumnDrop}
              >
                {#if cabinetDropIndicatorIndex === 0}
                  <div class="cabinet-drop-indicator"></div>
                {/if}
                {#each getTasksForColumn('cabinet') as task, i (task.id)}
                  <!-- #2334: drag SOURCE stays per-card (handleCardDragStart via
                       Card's ondragstart) — only drop handling moved to the
                       container above. No per-card ondragover/ondrop/ondragleave
                       here anymore. -->
                  <div class="cabinet-drag-wrap" data-cabinet-id={task.id} ondragend={cabinetCardDragEnd}>
                    <Card
                      data={normalizeTask(task, $canvasState.context.projectName || '', folderNameMap, cardSummaryFor(task))}
                      onDragStart={(id) => handleCardDragStart(id, column.status)}
                      onSelect={(id) => handleNoteSelectById(id)}
                      onContextMenu={(e, id) => showTaskContextMenuById(e, id)}
                    />
                  </div>
                  {#if cabinetDropIndicatorIndex === i + 1}
                    <div class="cabinet-drop-indicator"></div>
                  {/if}
                {/each}

                {#if getTasksForColumn('cabinet').length === 0}
                  <div class="empty-column">
                    No {column.title.toLowerCase()} tasks
                  </div>
                {/if}
              </div>
            {:else}
            <div class="column-content">
              {#each getTasksForColumn(column.status) as task (task.id)}
                  <Card
                    data={normalizeTask(task, $canvasState.context.projectName || '', folderNameMap, cardSummaryFor(task))}
                    onDragStart={(id) => handleDragStart(id)}
                    onSelect={(id) => handleNoteSelectById(id)}
                    onContextMenu={(e, id) => showTaskContextMenuById(e, id)}
                  />
              {/each}

              {#if getTasksForColumn(column.status).length === 0}
                <div class="empty-column">
                  No {column.title.toLowerCase()} tasks
                </div>
              {/if}
            </div>
            {/if}
          {:else}
            <div class="column-collapsed">
              {#if getTasksForColumn(column.status).length > 0}
                <div class="collapsed-summary">
                  {getTasksForColumn(column.status).length} tasks
                </div>
              {:else}
                <div class="collapsed-summary empty">
                  No tasks
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {/if}
    </div>
  </div>

  {#if contextMenuTask && contextMenuPos}
    {#key contextMenuPos}
      <TaskContextMenu
        task={contextMenuTask}
        position={contextMenuPos}
        projects={$projects}
        {boardProjectId}
        opener={contextMenuOpener}
        onClose={closeTaskContextMenu}
        onDelete={(t) => requestTaskDelete(t)}
        onMove={handleMoveCard}
      />
    {/key}
  {/if}

  <!-- #914: says where a moved card went. Visually hidden, polite. -->
  <div class="visually-hidden" aria-live="polite" role="status">{moveAnnouncement}</div>

  {#if deleteConfirmTask}
    <ConfirmDialog
      title="Move to Trash?"
      message={`"${deleteConfirmTask.title || 'Untitled'}" will be moved to trash.`}
      confirmLabel="Move to Trash"
      onConfirm={confirmTaskDelete}
      onCancel={() => { deleteConfirmTask = null; }}
    />
  {/if}
</div>

<style>
  .kanban-board {
    height: 100%;
    display: flex;
    flex-direction: column;
    background: #0a0a0f;
  }

  .kanban-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 24px;
    border-bottom: 1px solid rgba(255,255,255,0.06);
    flex-shrink: 0;
    position: sticky;
    top: 0;
    background: #0a0a0f;
    z-index: 10;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
    /* #913: the name gives way (cut with an ellipsis) so the actions, with the
       gear last, never leave the header. */
    flex: 1 1 auto;
    min-width: 0;
  }

  /* #1121: the left menu's own category dot (.ps-cat__dot in Sidebar.svelte), without
     its margin that lines it up with the nav icons. */
  .board-category-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    display: block;
  }

  /* No category: the grey of the left menu's "Uncategorized" group. */
  .board-category-dot--none {
    background: var(--fg-4);
  }

  /* Keeps the dot's place while the project or the category list loads. */
  .board-category-dot--pending {
    visibility: hidden;
  }

  .kanban-header h2 {
    font-size: 20px;
    font-weight: 600;
    color: #e0e0e0;
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .kanban-actions {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
  }

  /* #913: 32 by 32 like the header's other controls, never shrinks, always the
     last child of .kanban-actions. */
  .project-settings-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #A0A0A0;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .project-settings-btn:hover:not(:disabled) {
    background: rgba(255,255,255,0.06);
    color: #e0e0e0;
  }

  .project-settings-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  /* #914: read by screen readers, never seen. */
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }



  .add-task-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    border: none;
    border-radius: 4px;
    background: #00E4E4;
    color: #0a0a0f;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }

  @media (max-width: 768px) {
    .kanban-header {
      padding: 16px;
      flex-direction: column;
      align-items: stretch;
      gap: 12px;
    }

    .header-left {
      min-width: unset;
      width: 100%;
    }

    .kanban-actions {
      justify-content: space-between;
      width: 100%;
    }

    .add-task-btn,
    .add-sheet-btn {
      padding: 8px 16px;
      font-size: 13px;
      flex: 1;
      max-width: 150px;
      margin-left: auto;
    }
  }

  @media (max-width: 480px) {
    .add-task-btn,
    .add-sheet-btn {
      padding: 6px 12px;
      font-size: 12px;
      max-width: 120px;
    }


  }

  .add-task-btn:hover {
    background: #00C8C8;
  }

  /* #2339 PR 15c: same box model as .add-task-btn (New Note) — height, padding,
     radius, gap, font are IDENTICAL between the two buttons, so the pair reads
     as siblings. Fill (background/color/border-color) intentionally NOT set
     here — it comes from the global .btn--outline class (src/app.css) applied
     alongside this class in the template, so it never fights that class's
     higher-specificity scoped selector. See app.css's .btn--outline comment. */
  .add-sheet-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    border-width: 1px;
    border-style: solid;
    border-radius: 4px;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }

  .add-sheet-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* #2339 PR 15c: 720–900px header width — New Sheet drops its label but keeps
     a 32px square icon-only box (design: "holds its square box—the glyph alone
     is legible and the target stays full size"). */
  .add-sheet-btn--icon-only {
    width: 32px;
    height: 32px;
    padding: 0;
    justify-content: center;
    gap: 0;
  }

  /* #2339 PR 15c: caret popover (header width < 720px) — New Sheet folds in
     beside New Note. New collision-check finding (PR body): .kanban-header
     has no pre-existing overflow/kebab menu, so this caret is a genuinely
     new affordance, not a join. */
  .sheet-caret-wrap {
    position: relative;
  }

  .sheet-caret-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: #888888;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .sheet-caret-btn:hover {
    background: rgba(255,255,255,0.06);
    color: #e0e0e0;
  }

  .sheet-caret-overlay {
    position: fixed;
    inset: 0;
    z-index: 999;
  }

  .sheet-caret-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: 1000;
    background: #1a1a1f;
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 6px;
    padding: 4px;
    min-width: 168px;
    box-shadow: 0 4px 20px rgba(0,0,0,0.6);
  }

  .sheet-caret-item {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 7px 9px;
    border: 0;
    background: transparent;
    border-radius: 4px;
    color: #ccc;
    font-family: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .sheet-caret-item:hover {
    background: rgba(255,255,255,0.08);
    color: #e0e0e0;
  }

  .sheet-caret-item:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .sheet-caret-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    flex-shrink: 0;
    color: #888888;
  }

  .sheet-caret-icon--accent {
    color: #00E4E4;
  }

  .loading, .error {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 200px;
    color: #666666;
    font-size: 14px;
  }

  .error {
    color: #EF4444;
  }

  .kanban-columns {
    display: flex;
    gap: 24px;
    padding: 24px;
    overflow-x: auto;
    flex: 1;
    min-height: 0;
  }

  .kanban-column {
    flex: 1;
    min-width: 280px;
    display: flex;
    flex-direction: column;
    background: rgba(255,255,255,0.02);
    border-radius: 4px;
    border: 1px solid rgba(255,255,255,0.04);
  }

  .kanban-column.collapsed {
    flex: 0 0 44px;
    min-width: 44px;
    max-width: 44px;
  }

  .kanban-column.collapsed .column-header {
    writing-mode: vertical-rl;
    text-orientation: mixed;
    white-space: nowrap;
    padding: 12px 8px;
    justify-content: flex-start;
    gap: 8px;
    height: 100%;
    border-bottom: none;
  }

  .kanban-column.collapsed .column-content,
  .kanban-column.collapsed .column-collapsed {
    display: none;
  }

  .column-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 12px 8px;
    border-bottom: 1px solid rgba(255,255,255,0.04);
    flex-shrink: 0;
  }

  .column-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .column-title {
    font-size: 13px;
    font-weight: 600;
    color: #e0e0e0;
    flex: 1;
  }

  .column-count {
    font-size: 12px;
    color: #666666;
    margin-left: auto;
  }

  .collapse-indicator {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    color: #666666;
    font-size: 10px;
    flex-shrink: 0;
  }

  .column-collapsed {
    padding: 16px;
    text-align: center;
  }

  .collapsed-summary {
    color: #666666;
    font-size: 12px;
    font-style: italic;
    padding: 8px;
    border-radius: 4px;
    background: rgba(255,255,255,0.03);
  }

  .collapsed-summary.empty {
    opacity: 0.5;
  }

  .column-content {
    flex: 1;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow-y: auto;
  }

  .empty-column {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 16px;
    color: #666666;
    font-size: 13px;
    border: 1px dashed rgba(255,255,255,0.06);
    border-radius: 4px;
  }

  /* #2334 (container-level relocation): .cabinet-drag-wrap is now just the drag
     SOURCE wrapper (card-sized, for ondragend) — no drop-target styling here
     anymore. The insertion-point indicator is .cabinet-drop-indicator below,
     rendered by .column-content at the coordinate-resolved slot, not by a
     per-card border. */
  .cabinet-drag-wrap {
    /* intentionally minimal — drag source only, see comment above */
  }

  /* #2334: coordinate-resolved insertion-point indicator, rendered by the
     Cabinet column's .column-content at cabinetDropIndicatorIndex — same source
     of truth as the drop-index resolution itself (dragReorderIndex.ts). Distinct
     from the column-level .kanban-column.drag-target status-change affordance. */
  .cabinet-drop-indicator {
    height: 2px;
    margin: -1px 0;
    background: #00E4E4;
    border-radius: 1px;
  }

  /* Drag & drop styles */
  .kanban-column:hover {
    background: rgba(255,255,255,0.03);
  }

  .kanban-column.drag-target {
    border-color: rgba(0,228,228,0.4);
    background: rgba(0,228,228,0.03);
  }

  /* List view styles */


  .kanban-split-view {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .kanban-left-panel {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .empty-editor {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #666666;
    font-size: 14px;
  }
</style>