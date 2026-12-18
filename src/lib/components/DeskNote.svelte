<script lang="ts">
  /**
   * DeskNote: #916 (part of #799), spec `docs/spec/home-views.md` §42.5.
   *
   * The note view (`note_editor`): one note or sheet fills the Desk, with a
   * header naming its project and folder and a Board control. Drawn only by
   * CanvasRenderer's `note_editor` branch.
   *
   * - The shell stays mounted while `$activeNote` is null (a note switch has a
   *   short null gap), so the Desk never flashes (NotesBrowser's #2192 lesson).
   * - Board goes to the note's own project board: the recorded folder tab when
   *   the record is for that project, else All cards (`goToBoard`). On a load
   *   failure it uses the context's project. With no project at all it goes to
   *   Home (Matt's D2). It is not a history Back.
   * - A trash of the open note from anywhere (its own menu, the agent, the
   *   Trash page) closes it to that board once, with "Moved to Trash".
   * - No Escape handler: Board is the way out.
   * - Leaving to any view but another note or the board clears the board record.
   */
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { activeNote, projects } from '$lib/stores/app';
  import { canvasState } from '$lib/stores/canvas';
  import * as api from '$lib/api';
  import * as noteService from '$lib/services/noteService';
  import { navigateTo } from '$lib/services/navigation';
  import { goToBoard, clearBoardReturn } from '$lib/stores/boardReturn';
  import { showDeskNotice } from '$lib/stores/deskNotice';
  import { navigateWikiLink } from '$lib/utils/wikiLinkNavigation';
  import { subscribeDataChanged, REASON_DELETED, type DataChangedPayload } from '$lib/refreshEvent';
  import Editor from './Editor.svelte';
  import StatusBar from './StatusBar.svelte';

  interface Props {
    /** The loader could not open the note the view names. */
    loadFailed?: boolean;
  }

  let { loadFailed = false }: Props = $props();

  const TRASH_MESSAGE = 'Moved to Trash';

  // The header names the open note's own project and folder. With no note
  // open (a load failure, or the null gap of a switch) it names the context's.
  let headerProjectId = $derived(
    $activeNote ? ($activeNote.meta?.project_id || undefined) : $canvasState.context.projectId
  );
  let headerFolderId = $derived(
    $activeNote ? ($activeNote.meta?.folder_id || undefined) : $canvasState.context.folderId
  );
  let projectName = $derived(headerProjectId ? ($projects.find((p) => p.id === headerProjectId)?.name ?? '') : '');
  let folderName = $derived(headerFolderId ? ($projects.find((p) => p.id === headerFolderId)?.name ?? '') : '');

  /** The board Board opens, or null for Home (no project to open). */
  function boardProjectId(): string | null {
    const open = get(activeNote);
    if (open) return open.meta?.project_id || null;
    return get(canvasState).context.projectId || null;
  }

  /** Closes the note, then opens its board (or Home). Returns where it went. */
  function leaveNote(): 'kanban' | 'home' {
    const projectId = boardProjectId();
    // Stop a selection still in flight from reopening a note after this.
    noteService.cancelPendingSelection();
    activeNote.set(null);
    if (projectId) {
      goToBoard(projectId);
      return 'kanban';
    }
    navigateTo({ view: 'home' }).catch((e) => {
      console.error('[DESK-NOTE] Failed to go Home:', e);
    });
    return 'home';
  }

  function handleBoard() {
    console.log('[DESK-NOTE] Board:', boardProjectId() ?? 'home (no project)');
    leaveNote();
  }

  // One close per trashed note: the note's own menu both emits the deleted
  // event and calls onDelete, and the two must navigate once.
  let closedForTrash: string | null = null;
  // A trash whose navigation failed leaves this DeskNote mounted. When a
  // different note opens in it, the latch is for the old note and goes.
  $effect(() => {
    const id = $activeNote?.meta?.id;
    if (id && id !== closedForTrash) closedForTrash = null;
  });
  function closeTrashed(noteId: string) {
    if (closedForTrash === noteId) return;
    closedForTrash = noteId;
    console.log('[DESK-NOTE] Open note moved to Trash, closing:', noteId);
    const went = leaveNote();
    showDeskNotice(TRASH_MESSAGE, went);
  }

  // The note's own menu: `api.moveToTrash` has already sent the deleted
  // event, which closed the note. This only covers a close that event missed.
  function handleOwnDelete() {
    if (closedForTrash) return;
    const id = openNoteId();
    if (id) closeTrashed(id);
  }

  function openNoteId(): string | undefined {
    return get(activeNote)?.meta?.id ?? get(canvasState).context.noteId;
  }

  function handleDataChanged(payload: DataChangedPayload) {
    // Notes and sheets share ids; match on the id only.
    if (payload.reason !== REASON_DELETED) return;
    if (payload.entity_id && payload.entity_id === openNoteId()) closeTrashed(payload.entity_id);
  }

  // The Folder pill moved the note: Editor has written the new folder into
  // the note's meta. Re-set the store with a fresh meta (same id, so the
  // {#key} keeps the Editor) so the header follows.
  function handleMoved() {
    activeNote.update((n) => (n ? { ...n, meta: { ...n.meta } } : n));
  }

  // #2419/#3044: wiki-link click, as the other note hosts do it.
  async function handleWikiLinkNavigation(title: string) {
    try {
      await navigateWikiLink(title, {
        searchFn: (q) => api.searchNotes(q),
        selectNoteFn: (note, contextOverride) => noteService.selectNote(note, contextOverride),
        getNoteRawFn: async (id) => {
          const raw: any = await api.getNoteRaw(id);
          return raw?.meta ?? null;
        },
      });
    } catch (e) {
      console.error('[DESK-NOTE] Failed to navigate from wiki link:', e);
    }
  }

  let unlistenDataChanged: ReturnType<typeof subscribeDataChanged> | null = null;

  onMount(() => {
    unlistenDataChanged = subscribeDataChanged(handleDataChanged);
  });

  onDestroy(() => {
    unlistenDataChanged?.then((fn) => fn());
    // The board record is for a round trip through notes. Any way off the
    // note view except to the board (which clears it on mount) ends it.
    const view = get(canvasState).view;
    if (view !== 'note_editor' && view !== 'kanban') clearBoardReturn();
  });
</script>

<div class="desk-note" data-testid="desk-note">
  <header class="desk-note__header">
    <div class="desk-note__names">
      {#if projectName}
        <span class="desk-note__project">{projectName}</span>
      {/if}
      {#if projectName && folderName}
        <span class="desk-note__sep" aria-hidden="true">/</span>
      {/if}
      {#if folderName}
        <span class="desk-note__folder">{folderName}</span>
      {/if}
    </div>
    <button class="desk-note__board" type="button" onclick={handleBoard}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="11" rx="1"/>
      </svg>
      <span>Board</span>
    </button>
  </header>

  <div class="desk-note__body">
    {#if loadFailed && !$activeNote}
      <div class="desk-note__failed" role="alert">This note could not be opened.</div>
    {:else}
      {#key $activeNote?.meta?.id}
        {#if $activeNote}
          <!-- Props read the store with ?. on purpose: a trash closes the note
               inside the same event the Editor also hears, so the Editor can
               read its props after the store is null and before it unmounts. -->
          <Editor
            content={$activeNote?.content ?? ''}
            title={$activeNote?.meta?.title ?? ''}
            noteId={$activeNote?.meta?.id}
            slug={$activeNote?.meta?.slug ?? ''}
            noteMeta={$activeNote?.meta}
            jsonContent={$activeNote?.jsonContent}
            onUpdate={() => {}}
            onNavigate={handleWikiLinkNavigation}
            currentProject={$activeNote?.meta?.notebook}
            onDelete={handleOwnDelete}
            onMoved={handleMoved}
          />
          <StatusBar note={$activeNote?.meta} />
        {/if}
      {/key}
    {/if}
  </div>
</div>

<style>
  /* No position with a z-index, transform, or opacity here: this box must not
     start a stacking context, so the note's popovers compare directly against
     the chat panel (+page.svelte) and paint above it. */
  .desk-note {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    background: #0a0a0f;
  }

  .desk-note__header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 8px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }

  /* The names take the room left by Board and give way together; Board never moves. */
  .desk-note__names {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 6px;
    overflow: hidden;
    white-space: nowrap;
    font-size: 12px;
    color: #888888;
  }

  .desk-note__project,
  .desk-note__folder {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .desk-note__project {
    color: #e0e0e0;
    font-weight: 500;
  }

  .desk-note__sep {
    flex: none;
    opacity: 0.6;
  }

  .desk-note__board {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.04);
    color: #888888;
    font-size: 12px;
    font-family: inherit;
    white-space: nowrap;
    cursor: pointer;
  }

  .desk-note__board:hover {
    background: rgba(0, 228, 228, 0.15);
    color: #00E4E4;
    border-color: rgba(0, 228, 228, 0.3);
  }

  .desk-note__body {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .desk-note__body :global(.editor-wrapper),
  .desk-note__body :global(.editor-container),
  .desk-note__body :global(.editor-header) {
    background: #0a0a0f;
  }

  .desk-note__failed {
    padding: 40px 24px;
    color: #e0e0e0;
    font-size: 14px;
  }
</style>
