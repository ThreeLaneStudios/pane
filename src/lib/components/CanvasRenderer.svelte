<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { canvasState } from '$lib/stores/canvas';
  import { navigationHistory } from '$lib/stores/history';
  import { chatSidebarOpen } from '$lib/stores/app';
  import { activeProject, activeFolder, activeNotebook, activeNote, projects, notes } from '$lib/stores/app';
  import * as api from '$lib/api';
  import * as noteService from '$lib/services/noteService';
  import { navigateTo } from '$lib/services/navigation';
  import { openPlace } from '$lib/services/openPlace';
  import { HOME_PROJECT_ID } from '$lib/stores/sessionGroups';
  import Editor from './Editor.svelte';
  import AllTasksView from './AllTasksView.svelte';
  import Settings from './Settings.svelte';
  import KanbanBoard from './KanbanBoard.svelte';
  import ProjectsView from './ProjectsView.svelte';
  import DeskNote from './DeskNote.svelte';
  import DeskFrame from './DeskFrame.svelte';
  import DeskPage from './DeskPage.svelte';
  import { deskNotice, clearDeskNotice, keepDeskNoticeOnlyOn, showDeskNotice } from '$lib/stores/deskNotice';
  import ProjectSettings from './ProjectSettings.svelte';
  
  import Trash from './Trash.svelte';
  import HomeDashboard from './HomeDashboard.svelte';
  import DueTodayView from './DueTodayView.svelte';
  import ScheduledPanel from './ScheduledPanel.svelte';

  import type { Project, NoteMeta, NoteContent, Task } from '$lib/types';
  import { get } from 'svelte/store';

  // probe: instrument all $activeNote write sites — investigating #2214 delete-close latch
  const DEBUG = typeof localStorage !== 'undefined' && localStorage.getItem('pane-debug') === '1';
  function logAnSet(caller: string, newVal: unknown): void {
    if (!DEBUG) return;
    const oldId = get(activeNote)?.meta?.id ?? 'null';
    const newId = (newVal as any)?.meta?.id ?? 'null';
    console.log(`[PANE-DEBUG] $activeNote SET in ${caller} | old="${oldId}" new="${newId}"`);
    console.log('[PANE-DEBUG] stack:', new Error().stack?.split('\n').slice(1, 5).join('\n'));
  }

  /** The Desk's phase from the page, passed to the frame as it is (#925 Piece B). */
  let { motion = 'open' }: { motion?: 'closed' | 'opening' | 'open' | 'leaving' } = $props();

  let refreshKey = $state(0);
  let loadedNotes: NoteMeta[] = $state([]);
  let tasks: Task[] = $state([]);
  let isLoading = $state(false);

  // Reactive canvas state
  let currentCanvasState = $derived($canvasState);
  let previousState: any = null;
  
  // #1130: one scroll rule, no list of pages. The Desk body is mounted under a key made
  // from the page's identity (DeskFrame), so a new page builds a new scroll box and starts
  // at the top by construction, and the same page keeps its place. The note's id is not in
  // the key (the Editor is already keyed on the note), and a board's folder tab is not
  // either (a tab narrows the same page).
  let pageKey = $derived(
    `${currentCanvasState.view}:${currentCanvasState.context.projectId ?? ''}` +
      (currentCanvasState.view === 'search_results' ? `:${currentCanvasState.context.searchQuery ?? ''}` : '') +
      // #923: another day is another page (it starts at the top and arrives); the same day keeps its place.
      (currentCanvasState.view === 'due_today' ? `:${currentCanvasState.context.date ?? ''}` : ''),
  );
  // The pages that scroll inside themselves: the Desk body then has nothing to scroll.
  const SELF_SCROLLING_VIEWS = ['kanban', 'note_editor', 'all_tasks', 'trash'];
  let bodyScroll: 'self' | 'frame' = $derived(SELF_SCROLLING_VIEWS.includes(currentCanvasState.view) ? 'self' : 'frame');
  // #1139: one header band for every page the frame holds. Due today (#1201: it has nothing to
  // put in one), Settings (its own tab strip), Home (the Desk is hidden there), and an unknown
  // view draw no band.
  const BAND_VIEWS = ['note_editor', 'project_list', 'all_tasks', 'trash', 'search_results', 'project_config', 'jobs'];
  let bandShown = $derived(
    BAND_VIEWS.includes(currentCanvasState.view) ||
      (currentCanvasState.view === 'kanban' && !!currentCanvasState.context.projectId),
  );

  // Track navigation history
  $effect(() => {
    const current = currentCanvasState;
    if (previousState && JSON.stringify(previousState) !== JSON.stringify(current)) {
      navigationHistory.pushState(previousState);
    }
    previousState = { ...current };
  });

  // Back navigation handler
  function goBack() {
    const previousState = navigationHistory.popState();
    if (previousState) {
      $canvasState = previousState;
    }
  }
  
  // #2335/#2370: noteService.selectNote() calls canvasState.update() on every card click
  // (noteService.ts:~95), but by the time that update() fires, selectNote() has ALREADY set
  // $activeNote to the just-clicked note one line earlier (noteService.ts:91, before the
  // canvasState.update() at line 95). So when this $effect re-fires on that reference churn
  // (view stays 'note_editor', only context.noteId/noteTitle refreshed to stay in sync per
  // FIX #619), $activeNote already equals context.noteId for ANY canvasState.update() echo
  // coming out of selectNote() — including a genuine different-note click, not just a
  // same-note re-selection. Comparing against a CanvasRenderer-local bookkeeping var (the
  // #2380 attempt's `lastLoadedNoteId`) doesn't work: it only updates once THIS component's
  // own async loadDataForView resolves, one full cycle behind $activeNote, so it still holds
  // the *previous* note's id at the moment a different-note echo is checked — comparison
  // always fails, reload always proceeds, remount bounce persists (see Reed's audit,
  // docs/audits/2380-delta-audit.md §1b, which verified this empirically against #2380).
  //
  // Corrected guard: compare context.noteId directly against $activeNote's CURRENT id. If
  // they already match, selectNote() has already fully populated $activeNote for this note —
  // this canvasState.update() is by construction just its own trailing echo, so the redundant
  // fetch/isLoading/unmount-remount cycle is always safe to skip, regardless of whether the
  // note differs from whichever one was previously displayed.
  //
  // Reset conditions (unchanged from #2380, still correct — Reed's audit §1c confirmed all
  // five were implemented correctly, the flaw was purely in what was compared):
  //   1. Genuinely different note where $activeNote does NOT yet reflect it (e.g. a
  //      programmatic canvasState.set() from navigation.ts that isn't preceded by
  //      selectNote()'s activeNote.set()) -> guard condition fails, reloads for real.
  //   2. View change away and back to note_editor -> lastLoadedProjectId cleared below
  //      whenever state.view !== 'note_editor', so project-switch detection still resets.
  //   3. Project switch (same noteId, different project) -> guard also compares
  //      context.projectId against lastLoadedProjectId.
  //   4. First load of a note from a non-note_editor view -> lastLoadedProjectId is null (or
  //      was just cleared by #2 above), so the project-tuple half of the guard can't match.
  //   5. Failed/null load -> loadDataForView's note_editor branch clears lastLoadedProjectId
  //      on failure/empty result, so a retry (re-click) isn't skipped by a stale match.
  //
  // lastLoadedNoteId is kept alongside lastLoadedProjectId — not for the skip check itself
  // ($activeNote's own id remains the authoritative reference there, per #2335 above), but
  // for the reset-condition logic below (#2443 re-land, nav-lockup diagnosis §7 fix 3).
  let lastLoadedProjectId: string | null = $state(null);
  let lastLoadedNoteId: string | null = $state(null);

  // #916: the note view could not open the note it names (unknown id, no
  // project, or a null load). DeskNote shows a message and its Board control.
  let noteLoadFailed = $state(false);

  // #916: the Desk's message ("Moved to Trash") belongs to one view and goes
  // when the Desk shows another. No timer.
  // Tracks the view alone: a context write on the same view makes a new state
  // object but not a new view, so it cannot clear a message set just before
  // the view moves.
  let currentView = $derived($canvasState.view);
  $effect(() => {
    const view = currentView;
    untrack(() => keepDeskNoticeOnlyOn(view));
  });

  // Load data when view changes
  $effect(() => {
    const state = currentCanvasState;
    // untrack the actual loading so store writes inside don't re-trigger this effect
    untrack(() => {
      if (
        state.view === 'note_editor' &&
        state.context?.noteId &&
        state.context.noteId === get(activeNote)?.meta?.id &&
        (state.context.projectId ?? null) === lastLoadedProjectId
      ) {
        // $activeNote already reflects this exact note (selectNote() set it before firing
        // this echo) — this re-fire is redundant by construction. Skip entirely: don't set
        // isLoading, don't re-fetch, don't unmount/remount the note view.
        // #916: the note is open, so the note view is not in a failed state.
        noteLoadFailed = false;
        return;
      }
      if (state.view !== 'note_editor') {
        // #2443 re-land (nav-lockup diagnosis §7 fix 3): a naive unconditional reset here
        // (`lastLoadedProjectId = null` on ANY non-note_editor view) went stale the instant
        // any transient view change en route to note_editor for the SAME note/project
        // occurred — e.g. the old wiki-link double-write (a navigation to the old folder view,
        // then selectNote() → 'note_editor' a beat later) always hit this branch first,
        // clearing the guard right before the very note_editor transition that would
        // otherwise have matched it, forcing a redundant loadDataForView call on top of
        // the load selectNote() itself already did. This is a real, separately-triggerable
        // defect — ANY pass through another view to note_editor for the same note re-triggers a
        // redundant load, not just via wiki-links.
        //
        // Fix: only invalidate the guard when this transition genuinely leaves the
        // currently-loaded note/project behind — i.e. neither the outgoing noteId nor the
        // outgoing projectId still points at what's already loaded. A transient pass-through
        // that still targets the same note or project is not a real departure.
        const departingContext = state.context ?? {};
        const stillSameNote = lastLoadedNoteId !== null && departingContext.noteId === lastLoadedNoteId;
        const stillSameProject = lastLoadedProjectId !== null && (departingContext.projectId ?? null) === lastLoadedProjectId;
        if (!stillSameNote && !stillSameProject) {
          lastLoadedProjectId = null;
          lastLoadedNoteId = null;
        }
      }
      loadDataForView(state.view, state.context);
    });
  });

  // Watch for activeProject changes — only navigate if user explicitly selected a project
  // (not when sidebar navigates to today/trash/etc.)
  // Track lastProjectId to avoid redundant navigations
  let lastProjectId: string | null = $state(null);
  $effect(() => {
    if ($activeProject && $activeProject.id !== lastProjectId) {
      lastProjectId = $activeProject.id;
      // Don't override if we're already in a project-related or global view
      // (sidebar selectProject already sets canvasState directly)
    } else if (!$activeProject) {
      lastProjectId = null;
    }
  });

  async function loadDataForView(view: string, context: any) {
    isLoading = true;
    try {
      switch (view) {
        case 'project_list':
          $activeProject = null;
          $activeFolder = null;
          $projects = await api.syncProjectsWithNotebooks();
          break;
        case 'note_editor':
          noteLoadFailed = false;
          if (context.noteId && context.projectId) {
            const noteSlug = context.noteId;
            const projectName = context.projectName || 'Notes';
            // #3044 item 2: this case resolves context.projectId into $activeProject, like
            // project_config does. A note_editor navigation whose target note lives in a
            // DIFFERENT project from whatever $activeProject already held (e.g. a wiki-link
            // click, or any other cross-project note-editor navigation) would otherwise load
            // the right note's CONTENT via the id-keyed get_note call below while the
            // surrounding chrome kept naming the OLD project (Matt's report that two
            // wiki-link clicks "opened under Pane Development" instead of the Symbiotic
            // project both notes belonged to). Resolved and set here before the content load.
            const allProjectsForNote = await api.listProjects();
            const noteProject = allProjectsForNote.find(p => p.id === context.projectId);
            if (noteProject) {
              $activeProject = noteProject;
              const noteFolder = context.folderId
                ? allProjectsForNote.find(p => p.id === context.folderId && p.parent_id === context.projectId)
                : null;
              if (noteFolder) {
                $activeFolder = noteFolder;
                $activeNotebook = `${noteProject.name}/${noteFolder.name}`;
              } else {
                $activeFolder = null;
                $activeNotebook = noteProject.name;
              }
            }
            try {
              const noteWithJson = await noteService.loadNoteWithJson(projectName, noteSlug);
              if (noteWithJson) {
                logAnSet('CanvasRenderer.handleCanvasAction[note_editor]', noteWithJson);
                $activeNote = noteWithJson;
                // Update context with note title so AI knows what's open
                if (noteWithJson.meta?.title) {
                  currentCanvasState.context.noteTitle = noteWithJson.meta.title;
                }
                // #2335: record this successful load's project so the $effect guard above can
                // still detect a project switch even though it now trusts $activeNote for the
                // noteId half of the comparison.
                lastLoadedProjectId = context.projectId ?? null;
                // #2443 re-land §7 fix 3: also record the noteId, used by the reset-condition
                // check above to distinguish a genuine departure from a transient pass-through.
                lastLoadedNoteId = context.noteId ?? null;
              } else {
                // Load returned nothing usable — don't mark this project as "loaded", so a
                // future retry (e.g. re-clicking the same card) isn't skipped by the guard.
                lastLoadedProjectId = null;
                lastLoadedNoteId = null;
                markNoteLoadFailed(noteSlug);
              }
            } catch (error) {
              console.error('Failed to load note:', error);
              // Don't mark a failed load as "loaded" — allow retry on the next reference churn.
              lastLoadedProjectId = null;
              lastLoadedNoteId = null;
              markNoteLoadFailed(noteSlug);
            }
          } else if (!(context.noteId && get(activeNote)?.meta?.id === context.noteId)) {
            // #916: no note id, or no project the note can be loaded for (navigation.ts
            // found none). A note already open under this id (selectNote set it) is not
            // a failure: it is shown as it is.
            markNoteLoadFailed(context.noteId);
          }
          break;
        // 'note_list' case REMOVED #3044 item 5 — zero real call sites set
        // this view anywhere (user or agent); see canvas.ts's CanvasViewType
        // comment for the full citation history.
        // 'task_list' case REMOVED #3044 item 5 — proven unreachable:
        // zero literal `view: 'task_list'` call sites anywhere in src/
        // (user or agent — the backend's show_view/navigate tools actively
        // REJECT it, per #3022/#3043), confirmed by the derived
        // user-reachable-views scan. TaskList.svelte (the component this
        // case rendered) is deleted in the same commit.
        case 'search_results':
          if (context.searchQuery) {
            const [searchNotes, searchTasks] = await Promise.all([
              api.searchNotes(context.searchQuery),
              api.listTasks()
            ]);
            $notes = searchNotes;
            tasks = searchTasks.filter(t => 
              t.title.toLowerCase().includes(context.searchQuery.toLowerCase()) ||
              (t.description && t.description.toLowerCase().includes(context.searchQuery.toLowerCase()))
            );
          }
          break;
        // 'dashboard' case REMOVED #3044 item 5 — proven unreachable, same
        // basis as 'task_list' above (#3043 Matt's ruling + derived scan);
        // its render branch below (inline markup, not a separate
        // component) is deleted in the same commit.
        case 'project_config':
          if (context.projectId) {
            const allProjects = await api.listProjects();
            const project = allProjects.find(p => p.id === context.projectId);
            if (project) {
              $activeProject = project;
              $activeNotebook = project.name;
            }
          }
          break;
      }
    } catch (error) {
      console.error('Failed to load data for view:', view, error);
    } finally {
      isLoading = false;
    }
  }

  // #916: the note view names a note it could not open. Clear any note left
  // open from before, so it is not shown under this id, unless the view has
  // already moved on to another note.
  function markNoteLoadFailed(noteId: string | undefined) {
    const now = get(canvasState);
    if (now.view !== 'note_editor' || now.context.noteId !== noteId) return;
    console.warn('[CANVAS] Note could not be opened:', noteId ?? '(no id)');
    noteLoadFailed = true;
    if (get(activeNote)) {
      logAnSet('CanvasRenderer.markNoteLoadFailed', null);
      $activeNote = null;
    }
  }

  function sendChatMessage(message: string) {
    // Send context update to chat so AI knows about manual navigation
    try {
      // Dispatch custom event that ChatSidebar will listen to
      const contextEvent = new CustomEvent('canvas-navigation', {
        detail: {
          message,
          canvasState: $canvasState,
          timestamp: new Date().toISOString()
        }
      });
      window.dispatchEvent(contextEvent);
      
      // Open chat if closed
      if (!$chatSidebarOpen) {
        $chatSidebarOpen = true;
      }
    } catch (error) {
      console.error('Failed to send chat message:', error);
    }
  }

  function handleNoteClick(note: NoteMeta) {
    navigateTo({
      view: 'note_editor',
      noteId: note.slug,
      projectId: currentCanvasState.context.projectId || undefined
    });
    sendChatMessage(`Open note "${note.title}"`);
  }

  async function handleTaskClick(task: Task) {
    // #917: a task clicked in the search results opens its note on the Desk,
    // like a note result. There is no board panel to wait for, so no event, no
    // return record, and no timer.
    // #1123: a failed open is caught, logged, and said on the Desk. It is a
    // notice, not the note view's failed state: the navigation can reject after
    // the view has moved, and the note may load fine.
    try {
      if (!task.project_id) throw new Error('the task has no project');
      await navigateTo({
        view: 'note_editor',
        projectId: task.project_id,
        noteId: task.id
      });
    } catch (e) {
      console.error('[CANVAS] Failed to open the task:', task.id, e);
      const now = get(canvasState);
      // If the Desk is already on this task's note, the note view shows the note
      // or its own failed state, so nothing is silent.
      if (now.view !== 'note_editor' || now.context.noteId !== task.id) {
        showDeskNotice('This task could not be opened.', now.view);
      }
    }
  }

  // Group projects by category for project_list view
  function getGroupedProjects(): Record<string, Project[]> {
    const grouped: Record<string, Project[]> = {};
    
    for (const project of $projects) {
      // If project has a parent, it's a subfolder
      if (project.parent_id) {
        continue; // Skip subfolders for now, show them under parent
      }
      
      const category = project.category || 'Uncategorized';
      if (!grouped[category]) {
        grouped[category] = [];
      }
      grouped[category].push(project);
      
      // Add subfolders
      const subfolders = $projects.filter(p => p.parent_id === project.id);
      grouped[category].push(...subfolders);
    }
    
    return grouped;
  }
</script>

<div class="canvas-container">
  {#if $deskNotice}
    <div class="desk-notice" role="status">
      <span class="desk-notice__text">{$deskNotice.message}</span>
      <button class="desk-notice__close" type="button" aria-label="Close message" onclick={clearDeskNotice}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M18 6L6 18M6 6l12 12"/>
        </svg>
      </button>
    </div>
  {/if}

  <DeskFrame {pageKey} scroll={bodyScroll} band={bandShown} empty={currentCanvasState.view === 'home'} {motion}>
    {#if currentCanvasState.view === 'project_list'}
      <ProjectsView syncing={isLoading} />
    
    {:else if currentCanvasState.view === 'note_editor'}
      <DeskNote loadFailed={noteLoadFailed} />
    
    {:else if currentCanvasState.view === 'all_tasks'}
      <AllTasksView />
    
    {:else if currentCanvasState.view === 'trash'}
      <Trash onClose={() => { void openPlace(HOME_PROJECT_ID); }} />
    
    {:else if currentCanvasState.view === 'kanban' && currentCanvasState.context.projectId}
      <KanbanBoard />

    {:else if currentCanvasState.view === 'due_today'}
      <DueTodayView />

    {:else if currentCanvasState.view === 'jobs'}
      <ScheduledPanel />
    
    {:else if currentCanvasState.view === 'search_results' && isLoading}
      <!-- A loading line of its own, so "No results" never flashes while the search runs. -->
      <div class="empty-state">Searching...</div>

    {:else if currentCanvasState.view === 'search_results'}
      <div class="search-results-view">
        <DeskPage>
          <div class="results-sections">
            {#if $notes.length > 0}
              <div class="section">
                <h3>Notes ({$notes.length})</h3>
                <div class="notes-list">
                  {#each $notes as note}
                    <button class="note-item" onclick={() => handleNoteClick(note)}>
                      <div class="note-title">{note.title}</div>
                      <div class="note-meta">{note.notebook}</div>
                    </button>
                  {/each}
                </div>
              </div>
            {/if}
          
            {#if tasks.length > 0}
              <div class="section">
                <h3>Tasks ({tasks.length})</h3>
                <div class="tasks-list">
                  {#each tasks as task}
                    <button class="task-item" onclick={() => handleTaskClick(task)}>
                      <div class="task-checkbox" class:checked={task.status === 'done'}>
                        {#if task.status === 'done'}✓{/if}
                      </div>
                      <div class="task-content">
                        <div class="task-title">{task.title}</div>
                        {#if task.project}
                          <div class="task-meta">{task.project}</div>
                        {/if}
                      </div>
                    </button>
                  {/each}
                </div>
              </div>
            {/if}
          
            {#if $notes.length === 0 && tasks.length === 0}
              <div class="empty-state">No results found for "{currentCanvasState.context.searchQuery}"</div>
            {/if}
          </div>
        </DeskPage>
      </div>
    
    {:else if currentCanvasState.view === 'settings' && isLoading}
      <!-- A plain placeholder inside the frame; the frame itself is never swapped. -->
      <div class="empty-state">Loading...</div>

    {:else if currentCanvasState.view === 'settings'}
      <Settings />
    
    {:else if currentCanvasState.view === 'project_config'}
      <!-- #1123: keyed by the project it is for. The same project is never remounted while
           its project loads (the gear trip); a different one, or the created project after the
           new-project form, is a new page with nothing of the old one kept. -->
      {#key currentCanvasState.context.projectId ?? ''}
        <ProjectSettings projectId={currentCanvasState.context.projectId} />
      {/key}
    
    {:else if currentCanvasState.view === 'home'}
      <HomeDashboard />

    {:else}
      <div class="error-state">
        <p>Unknown view: {currentCanvasState.view}</p>
      </div>
    {/if}
  </DeskFrame>
</div>

<style>
  .canvas-container {
    flex: 1;
    background: #0a0a0f;
    color: #e0e0e0;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
    display: flex;
    flex-direction: column;
    height: 100%;
    /* #1139: the room around the Desk frame (the frame has the boundary). */
    padding: var(--desk-frame-gap);
    /* #916: anchors the Desk's message. Position only, so the Desk starts no
       stacking context (see DeskNote.svelte). */
    position: relative;
  }

  /* #916: the Desk's message, a small neutral box in the bottom right corner of
     the Desk. Same shape, inset, and fade-in as the app's error toast, in the
     app's neutral surface variables. Placed from the Desk's own box, never from
     the chat. */
  .desk-notice {
    --desk-notice-inset: 24px;
    position: absolute;
    bottom: var(--desk-notice-inset);
    right: var(--desk-notice-inset);
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    max-width: min(380px, calc(100% - 2 * var(--desk-notice-inset)));
    background: var(--surface-2);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    box-shadow: var(--shadow-pop);
    color: var(--fg-1);
    font-size: 13px;
    animation: deskNoticeIn 0.2s ease;
  }

  .desk-notice__text {
    flex: 1;
    min-width: 0;
    line-height: 1.4;
  }

  .desk-notice__close {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-3);
    cursor: pointer;
  }

  .desk-notice__close:hover {
    background: var(--overlay-hover);
    color: var(--fg-1);
  }

  @keyframes deskNoticeIn {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .error-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: #ef4444;
    background: #0a0a0f;
  }

  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 40px;
    color: var(--text-tertiary);
    font-size: 14px;
  }

  /* Project list view */
  .project-category {
    margin-bottom: 32px;
  }

  .category-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-tertiary);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin: 0 0 16px 0;
  }







  /* Project detail view */
  .project-detail-view {
    padding: 24px;
  }

  .project-sections {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 32px;
  }

  .section {
    background: var(--bg-secondary);
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--border-color);
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-tertiary);
  }

  .section-header h3 {
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
    margin: 0;
  }

  .count {
    font-size: 12px;
    color: var(--text-tertiary);
    background: var(--bg-hover);
    padding: 2px 8px;
    border-radius: 12px;
  }

  /* Note and task items. The hit lists have no scroll box of their own: the Desk frame body is the one scroll (#1148). */
  .note-item, .task-item {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 12px 20px;
    border: none;
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    border-bottom: 1px solid var(--border-color);
    text-align: left;
    transition: background-color 0.15s ease;
  }

  .note-item:hover, .task-item:hover {
    background: var(--bg-hover);
  }

  .note-title, .task-title {
    font-size: 14px;
    font-weight: 500;
    color: var(--text-primary);
  }

  .note-meta, .task-meta {
    font-size: 12px;
    color: var(--text-tertiary);
    margin-top: 4px;
  }

  .task-checkbox {
    width: 16px;
    height: 16px;
    border: 1px solid var(--text-tertiary);
    border-radius: 2px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    flex-shrink: 0;
  }

  .task-checkbox.checked {
    background: var(--accent);
    border-color: var(--accent);
    color: white;
  }

  .task-content {
    flex: 1;
  }

  /* Grid views */
  .notes-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 16px;
    padding: 24px;
  }

  .pane-card {
    padding: 20px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.15s ease;
    text-align: left;
  }

  .pane-card:hover {
    background: rgba(255, 255, 255, 0.06);
    border-color: #00E4E4;
  }

  /* Dashboard view */
  .dashboard-view {
    padding: 24px;
  }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 24px;
  }

  .stat-card {
    background: var(--bg-secondary);
    border: 1px solid var(--border-color);
    border-radius: 8px;
    padding: 24px;
    text-align: center;
    transition: all 0.15s ease;
  }

  .stat-card:hover {
    background: var(--bg-hover);
    border-color: var(--accent);
    box-shadow: 0 4px 12px rgba(0, 228, 228, 0.1);
  }

  .stat-number {
    font-size: 32px;
    font-weight: 600;
    color: var(--accent);
    margin-bottom: 8px;
  }

  .stat-label {
    font-size: 14px;
    color: var(--text-secondary);
  }

  /* Note editor view */
  .note-editor-view {
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  /* Search results */
  /* #1221: `DeskPage` sizes the column; the frame's body is the one scroll (#1148). */
  .search-results-view {
    min-width: 0;
  }

  .results-sections {
    display: flex;
    flex-direction: column;
    gap: var(--page-gap);
  }

  .results-sections .section {
    background: transparent;
  }

  .search-results-view .section h3 {
    font-size: var(--page-text-title);
    font-weight: 600;
    color: var(--text-primary);
    margin: 0 0 16px 0;
  }

  .search-results-view .note-title,
  .search-results-view .task-title {
    font-size: var(--page-text-title);
  }

  .search-results-view .note-meta,
  .search-results-view .task-meta {
    font-size: var(--page-text-meta);
  }

  .search-results-view .note-item,
  .search-results-view .task-item {
    padding-block: var(--page-row-pad-y);
  }

  .search-results-view .empty-state {
    font-size: var(--page-text-lead);
  }

  /* Task list view */
  .task-list-view {
    padding: 24px;
  }

  .task-list-view .tasks-list {
    max-height: none;
    background: var(--bg-secondary);
    border-radius: 8px;
    border: 1px solid var(--border-color);
  }

  /* Responsive adjustments */
  @media (max-width: 768px) {
    .project-sections {
      grid-template-columns: 1fr;
    }
    
    .projects-grid {
      grid-template-columns: 1fr;
    }
    
    .stats-grid {
      grid-template-columns: repeat(2, 1fr);
    }
  }
</style>