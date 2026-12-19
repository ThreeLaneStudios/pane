<script lang="ts">
  /**
   * DeskNote: #916 (part of #799), spec `docs/spec/home-views.md` §42.5.
   *
   * The note view (`note_editor`): one note or sheet fills the Desk. Drawn only
   * by CanvasRenderer's `note_editor` branch.
   *
   * #1139: the header (project, folder, Board, and the project buttons) is the
   * Desk frame's band (DeskHeader), not part of this view. This view registers
   * what the band's buttons do (`deskActions`): Board, New Note, New Sheet, and
   * Project settings.
   *
   * - The shell stays mounted while `$activeNote` is null (a note switch has a
   *   short null gap), so the Desk never flashes (the #2192 lesson).
   * - Board goes to the note's own project board: the recorded folder tab when
   *   the record is for that project, else All cards (`goToBoard`). On a load
   *   failure it uses the context's project. With no project at all it goes to
   *   Home (Matt's D2). It is not a history Back.
   * - A trash of the open note from anywhere (its own menu, the agent, the
   *   Trash page) closes it to that board once, with "Moved to Trash".
   * - No Escape handler: Board is the way out.
   * - Leaving to any view but another note, the board, or the project's settings
   *   clears the board record.
   * - Project settings from a note goes to the settings page, which reads "Board"
   *   and returns to the board: on the tab the note was opened from when a record
   *   exists, else on All cards.
   */
  import { onMount, onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { activeNote } from '$lib/stores/app';
  import { canvasState } from '$lib/stores/canvas';
  import { deskProjectId } from '$lib/stores/deskProject';
  import * as api from '$lib/api';
  import * as noteService from '$lib/services/noteService';
  import { navigateTo } from '$lib/services/navigation';
  import { goToBoard, clearBoardReturn, peekBoardReturn, rememberBoardReturn } from '$lib/stores/boardReturn';
  import { registerDeskActions, unregisterDeskActions } from '$lib/stores/deskActions';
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

  /** The project the band names: the open note's own, else the context's. */
  function bandProjectId(): string | undefined {
    return deskProjectId(get(canvasState), get(activeNote));
  }

  // New Note and New Sheet from a note are Cmd+N: the one `createNewItem`, in the
  // project the band names, in that project's default folder.
  async function handleNewItem(kind: 'note' | 'sheet') {
    const projectId = bandProjectId();
    console.log('[DESK-NOTE] New', kind, 'in', projectId ?? '(no project)');
    try {
      await noteService.createNewItem(kind, projectId);
    } catch (e) {
      console.error('[DESK-NOTE] Failed to create a', kind, ':', e);
    }
  }

  // Project settings from a note. The settings page reads the board record to say
  // "Board" and to return to the board. A note opened by the quick switcher, a
  // link, or a notification has none, so one is written for All cards. A record
  // for this project (the note was opened from a board tab) is left alone, so the
  // tab is kept.
  function handleOpenSettings() {
    const projectId = bandProjectId();
    if (!projectId) return;
    if (!peekBoardReturn(projectId)) rememberBoardReturn(projectId, null);
    console.log('[DESK-NOTE] Project settings:', projectId);
    navigateTo({ view: 'project_config', projectId }).catch((e) => {
      console.error('[DESK-NOTE] Failed to open the project settings:', e);
      clearBoardReturn();
    });
  }

  // The band's buttons. The owner token keeps this view's destroy from clearing
  // the registration of the page that replaced it.
  const deskOwner = {};
  registerDeskActions(deskOwner, {
    board: handleBoard,
    newNote: () => handleNewItem('note'),
    newSheet: () => handleNewItem('sheet'),
    openSettings: handleOpenSettings,
  });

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
    unregisterDeskActions(deskOwner);
    // The board record is for a round trip through notes. Any way off the
    // note view except to the board (which clears it on mount) or to the
    // project's settings (which reads it to return to the board) ends it.
    const view = get(canvasState).view;
    if (view !== 'note_editor' && view !== 'kanban' && view !== 'project_config') clearBoardReturn();
  });
</script>

<div class="desk-note" data-testid="desk-note">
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
    background: transparent;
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
    background: transparent;
  }

  .desk-note__failed {
    padding: 40px 24px;
    color: #e0e0e0;
    font-size: 14px;
  }
</style>
