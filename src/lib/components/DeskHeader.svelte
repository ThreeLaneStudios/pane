<script lang="ts">
  /**
   * DeskHeader: #1139 PR 2 (part of #799), spec `docs/spec/home-views.md` §42.3.
   *
   * The Desk's header band. It lives in the frame (DeskFrame), not in a page, so
   * it is one box of one height on the board, a note, and a sheet, and it never
   * moves or remounts when the page inside the frame changes. One band for every
   * page that shows something from a project:
   *
   * - first, while there is something to go back to: Back (#1222), an arrow and the name of what was on
   *   the Desk before (`deskHistory.ts`). Its `title` never names the place: the pane-driver finds a
   *   control by part of its title.
   * - left: the category dot, the project name (a button: it names a place, so it
   *   opens the project's board and moves the chat there, #1215), and (on a note or
   *   sheet) the item's folder;
   * - right: Board (only on a note or sheet), New Sheet (the sheet cards' grid
   *   glyph), New Note (the plus), and a labelled "Project settings" (it shortens
   *   to "Settings" first when narrow, never an icon, and never the left menu's Settings
   *   gear). "New session" stays with the chat.
   *
   * #1139 PR 3: every other page the frame holds adopts the same band. A page with
   * no project names itself in the band's title (All Projects, All Tasks, Trash,
   * Search results with the query beside it, New Project, Settings, and the title
   * the due list registers, #1203) and draws no project name, dot, or project
   * button. The project's settings page shows the dot, the project name, and the
   * page's own way out (Board, or All Projects) only. The one
   * action such a page used to carry in its own header (New Project, Empty Trash)
   * is registered by the page and drawn here (`pageAction`).
   *
   * The band is a dumb frame. It owns none of what its buttons do: the page on
   * the Desk registers the handlers it already has (`deskActions`), and a button
   * with no handler registered is disabled, never absent, so nothing appears or
   * moves late. Project buttons show only when a project is on the Desk.
   *
   * Narrow windows (the one measured rule, no width in it): a hidden measuring
   * row renders every button in both forms, and `resolveBandLayout` steps the
   * buttons down while the project name is being cut. The clones carry no
   * `title` and no `data-testid` and are `aria-hidden` and `inert`, so a title or
   * test id selector can never match a hidden button.
   */
  import { onMount, onDestroy } from 'svelte';
  import { projects, activeNote } from '$lib/stores/app';
  import { canvasState } from '$lib/stores/canvas';
  import { deskProjectId, namedProjectId as projectNamedOn } from '$lib/stores/deskProject';
  import { deskActions, type DeskActions } from '$lib/stores/deskActions';
  import * as api from '$lib/api';
  import type { CategoryWithColor } from '$lib/types';
  import { ENTITY_CATEGORY, subscribeDataChanged } from '$lib/refreshEvent';
  import { resolveBandLayout, type BandBoxes, type BandLayout } from '$lib/utils/newSheetButtonLayout';
  import { titleWhenCut } from '$lib/utils/titleWhenCut';
  import { openPlace } from '$lib/services/openPlace';
  import { PAGE_TITLES } from '$lib/utils/deskPageTitles';
  import { backKeyTarget, deskBack, goBackOnDesk } from '$lib/stores/deskHistory';
  import { placeWords } from '$lib/utils/historyChip';
  import { today } from '$lib/stores/today';

  const FULL_LAYOUT: BandLayout = { settings: 'full', newSheet: 'full', board: 'full', newNote: 'full', step: 0 };

  // Which project is on the Desk, and what the band names.
  let view = $derived($canvasState.view);
  let projectId = $derived(deskProjectId($canvasState, $activeNote));
  // The project the band names. The settings page names its project too, but draws none of the project buttons.
  let namedProjectId = $derived(projectNamedOn($canvasState, $activeNote));
  // Board is a note's way out, and the settings page's (it reads "Board" or "All Projects", as the page says).
  let showBoard = $derived(view === 'note_editor' || view === 'project_config');
  let project = $derived(namedProjectId ? $projects.find((p) => p.id === namedProjectId) : undefined);
  let projectName = $derived.by(() => {
    if (!namedProjectId) return '';
    if (project) return project.name;
    const ctx = $canvasState.context;
    if (ctx.projectId === namedProjectId && ctx.projectName) return ctx.projectName;
    return view === 'kanban' ? 'Tasks' : '';
  });
  // A page with no project names itself: the title it registered (#1203, the due list's follows its
  // day), else the view's name. Home has no band.
  let pageTitle = $derived(
    namedProjectId ? '' : ($deskActions?.handlers.pageTitle ?? (view === 'project_config' ? 'New Project' : (PAGE_TITLES[view] ?? ''))),
  );
  let pageSub = $derived(view === 'search_results' ? ($canvasState.context.searchQuery ?? '') : '');
  // The item's own folder, on a note or sheet only (on the board the tab row is the folder).
  let folderId = $derived(
    view !== 'note_editor' ? undefined : $activeNote ? ($activeNote.meta?.folder_id || undefined) : $canvasState.context.folderId,
  );
  let folderName = $derived(folderId ? ($projects.find((p) => p.id === folderId)?.name ?? '') : '');

  // #1121: the dot. The category is the project's own (`$projects` is patched by
  // the `project/edited` events). The colour comes from `api.listCategories()`,
  // the left menu's own source. It is drawn only once both have loaded, and keeps
  // its place (hidden) until then, so the name never moves when it arrives.
  let categories: CategoryWithColor[] = $state([]);
  let categoriesLoaded = $state(false);
  let categoryName = $derived(project?.category?.trim() || null);
  let categoryDotShown = $derived(!!project && categoriesLoaded);
  let categoryColor = $derived(categoryName ? categories.find((c) => c.category === categoryName)?.color : undefined);
  let categoryLabel = $derived(categoryName ?? 'Uncategorized');

  async function loadCategories() {
    try {
      categories = await api.listCategories();
      categoriesLoaded = true;
    } catch (e) {
      console.error('[DESK-BAND] Failed to load categories for the dot:', e);
    }
  }

  // #1222: Back, by the live name of where it goes.
  let backTo = $derived($deskBack ? placeWords($deskBack, $projects, $today) : null);

  // What the page registered. A button with no handler is disabled, not absent.
  let actions: DeskActions | undefined = $derived($deskActions?.handlers);

  let boardLabel = $derived(actions?.boardLabel ?? 'Board');
  let pageAction = $derived(actions?.pageAction);
  let pageNote = $derived(actions?.pageNote);

  function run(name: 'board' | 'newNote' | 'newSheet' | 'openSettings' | 'pageAction') {
    const handler = name === 'pageAction' ? pageAction?.run : actions?.[name];
    if (!handler) return;
    console.log('[DESK-BAND] Button:', name);
    // Called in the click itself, as the board's own button called it, with no
    // extra turn in between: a failure (thrown or rejected) is logged, not lost.
    try {
      Promise.resolve(handler()).catch((e) => console.error('[DESK-BAND] Button failed:', name, e));
    } catch (e) {
      console.error('[DESK-BAND] Button failed:', name, e);
    }
  }

  // The caret menu (New Sheet folded in).
  let caretOpen = $state(false);
  function newSheetFromCaret() {
    caretOpen = false;
    run('newSheet');
  }

  // The measured narrow rule.
  let bandEl: HTMLElement | undefined = $state();
  let measureEl: HTMLElement | undefined = $state();
  let available: number | null = $state(null);
  let boxes: BandBoxes | null = $state(null);
  let layout: BandLayout = $derived(available !== null && boxes ? resolveBandLayout(available, boxes) : FULL_LAYOUT);

  function widthOf(key: string): number | null {
    const el = measureEl?.querySelector(`[data-measure="${key}"]`);
    return el ? el.getBoundingClientRect().width : null;
  }

  function pair(name: string): { full: number; icon: number } | null;
  function pair(name: string, small: 'short'): { full: number; short: number } | null;
  function pair(name: string, small: 'icon' | 'short' = 'icon') {
    const full = widthOf(`${name}-full`);
    const other = widthOf(`${name}-${small}`);
    return full === null || other === null ? null : { full, [small]: other };
  }

  function measure() {
    if (!bandEl || !measureEl) return;
    const cs = getComputedStyle(bandEl);
    available = bandEl.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    boxes = {
      left: widthOf('left') ?? 0,
      gap: parseFloat(cs.columnGap) || 0,
      board: pair('board'),
      // A page with no project brings an action, which never steps down, or a note.
      pageAction: widthOf('page-action'),
      note: widthOf('page-note'),
      newSheet: pair('new-sheet'),
      newNote: pair('new-note'),
      settings: pair('settings', 'short'),
      caret: widthOf('caret') ?? 0,
      back: backTo === null ? null : { words: widthOf('back-words') ?? 0, floor: widthOf('back-floor') ?? 0, arrow: widthOf('back-arrow') ?? 0 },
      folder: folderName ? (widthOf('left') ?? 0) - (widthOf('left-name') ?? 0) : 0,
    };
  }

  // What the band names or draws changed: measure again, after the DOM is updated.
  $effect(() => {
    void [backTo, projectName, folderName, showBoard, !!namedProjectId, pageTitle, pageSub, boardLabel, pageAction?.label, pageAction?.kind, pageNote];
    measure();
  });

  let unlistenDataChanged: ReturnType<typeof subscribeDataChanged> | null = null;
  let resizeObs: ResizeObserver | null = null;

  onMount(() => {
    loadCategories();
    unlistenDataChanged = subscribeDataChanged((payload) => {
      // #1121: a category was added, renamed, recoloured, or deleted: read the list again.
      if (payload.entity_type === ENTITY_CATEGORY) void loadCategories();
    });
    measure();
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(() => measure());
      if (bandEl) resizeObs.observe(bandEl);
      measureEl?.querySelectorAll('[data-measure]').forEach((el) => resizeObs!.observe(el));
    }
  });

  onDestroy(() => {
    unlistenDataChanged?.then((fn) => fn());
    resizeObs?.disconnect();
  });
</script>

{#snippet plusGlyph()}
  <svg data-icon="plus" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M7 2V12M2 7H12" stroke-width="1.5" stroke-linecap="round"/>
  </svg>
{/snippet}

<!-- The sheet cards' own glyph (Card.svelte, `.sh-card__glyph`): New Sheet wears it so
     it is never mistaken for New Note's plus (Matt, Dec 19). -->
{#snippet sheetGlyph(icon: string = 'grid')}
  <svg data-icon={icon} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
  </svg>
{/snippet}

{#snippet boardGlyph()}
  {#if boardLabel === 'All Projects'}
    <!-- The same four squares the left menu draws for All Projects (Sidebar.svelte): the same words wear the same picture. -->
    {@render sheetGlyph('all-projects')}
  {:else}
    <svg data-icon="board" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="11" rx="1"/>
    </svg>
  {/if}
{/snippet}

{#snippet backGlyph()}
  <!-- The chat's Back arrow (ChatHeader.svelte). -->
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6l-6 6 6 6M5 12h14"/></svg>
{/snippet}

<header class="desk-band" class:desk-band--back-words={layout.back === 'words'} data-testid="desk-band" bind:this={bandEl}>
  {#if backTo !== null}
    <div class="desk-band__back">
      <button
        type="button"
        class="desk-btn desk-band__back-btn"
        class:desk-btn--icon={layout.back === 'arrow'}
        data-testid="desk-band-back"
        title={$backKeyTarget === 'desk' ? 'Back (⌘[)' : 'Back'}
        aria-label="Back to {backTo}"
        onclick={() => void goBackOnDesk()}
      >
        {@render backGlyph()}
        {#if layout.back !== 'arrow'}<span class="desk-band__back-words">{backTo}</span>{/if}
      </button>
      {#if layout.back !== 'arrow'}<span class="desk-band__back-line" aria-hidden="true"></span>{/if}
    </div>
  {/if}
  <div class="desk-band__left">
    {#if pageTitle}
      <h2 class="desk-band__name" data-testid="desk-band-title" use:titleWhenCut={pageTitle}>{pageTitle}</h2>
      {#if pageSub}
        <span class="desk-band__sep" aria-hidden="true">/</span>
        <span class="desk-band__folder" data-testid="desk-band-sub" use:titleWhenCut={pageSub}>{pageSub}</span>
      {/if}
    {:else if namedProjectId}
      <!-- #1121: where the back arrow was. A dot in the project's category colour,
           never a button. -->
      <span
        class="desk-band__dot"
        class:desk-band__dot--none={categoryDotShown && !categoryColor}
        class:desk-band__dot--pending={!categoryDotShown}
        style:background-color={categoryDotShown ? categoryColor : undefined}
        role={categoryDotShown ? 'img' : undefined}
        aria-hidden={categoryDotShown ? undefined : 'true'}
        aria-label={categoryDotShown ? categoryLabel : undefined}
        title={categoryDotShown ? categoryLabel : undefined}
      ></span>
      <h2 class="desk-band__place">
        <button type="button" class="desk-band__name desk-band__name--place" data-testid="desk-band-name" use:titleWhenCut={projectName} onclick={() => { if (namedProjectId) void openPlace(namedProjectId); }}>{projectName}</button>
      </h2>
      {#if folderName && !layout.folderHidden}
        <span class="desk-band__sep" aria-hidden="true">/</span>
        <span class="desk-band__folder" data-testid="desk-band-folder" use:titleWhenCut={folderName}>{folderName}</span>
      {/if}
    {/if}
  </div>

  <div class="desk-band__actions">
    {#if pageNote && !layout.noteHidden}
      <span class="desk-band__note" data-testid="desk-band-note">{pageNote}</span>
    {/if}
    {#if showBoard}
      <button
        type="button"
        class="desk-btn btn--quiet"
        class:desk-btn--icon={layout.board === 'icon'}
        data-testid="desk-band-board"
        title={boardLabel}
        aria-label={boardLabel}
        disabled={!actions?.board}
        onclick={() => run('board')}
      >
        {@render boardGlyph()}
        {#if layout.board === 'full'}<span>{boardLabel}</span>{/if}
      </button>
    {/if}
    {#if pageAction}
      <button
        type="button"
        class="desk-btn"
        class:btn--primary={!pageAction.kind || pageAction.kind === 'primary'}
        class:btn--outline={pageAction.kind === 'outline'}
        class:desk-btn--danger={pageAction.kind === 'danger'}
        data-testid="desk-band-page-action"
        onclick={() => run('pageAction')}
      >{#if pageAction.kind === 'outline'}{@render plusGlyph()}{/if}{pageAction.label}</button>
    {/if}
    {#if projectId}
      {#if layout.newSheet !== 'menu'}
        <button
          type="button"
          class="desk-btn btn--outline"
          class:desk-btn--icon={layout.newSheet === 'icon'}
          data-testid="desk-band-new-sheet"
          title="New Sheet"
          aria-label="New Sheet"
          disabled={!actions?.newSheet || !!actions?.newSheetBusy}
          onclick={() => run('newSheet')}
        >
          {@render sheetGlyph()}
          {#if layout.newSheet === 'full'}<span>New Sheet</span>{/if}
        </button>
      {/if}
      <button
        type="button"
        class="desk-btn btn--primary"
        class:desk-btn--icon={layout.newNote === 'icon'}
        data-testid="desk-band-new-note"
        title="New Note"
        aria-label="New Note"
        disabled={!actions?.newNote}
        onclick={() => run('newNote')}
      >
        {@render plusGlyph()}
        {#if layout.newNote === 'full'}<span>New Note</span>{/if}
      </button>
      {#if layout.newSheet === 'menu'}
        <div class="sheet-caret-wrap">
          <button
            type="button"
            class="desk-btn desk-btn--icon desk-band__caret"
            data-testid="desk-band-caret"
            title="More create options"
            aria-label="More create options"
            aria-haspopup="menu"
            aria-expanded={caretOpen}
            onclick={() => (caretOpen = !caretOpen)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="6,9 12,15 18,9"/>
            </svg>
          </button>
          {#if caretOpen}
            <div class="sheet-caret-overlay" role="presentation" onclick={() => (caretOpen = false)}></div>
            <div class="sheet-caret-menu" role="menu" data-testid="desk-band-caret-menu">
              <button type="button" role="menuitem" class="sheet-caret-item" data-testid="desk-band-caret-new-sheet" disabled={!actions?.newSheet || !!actions?.newSheetBusy} onclick={newSheetFromCaret}>
                <span class="sheet-caret-icon sheet-caret-icon--accent">{@render plusGlyph()}</span>
                New Sheet
              </button>
            </div>
          {/if}
        </div>
      {/if}
      <!-- #913: Project settings is the last button at every width and never folds
           into the caret menu, and it is never an icon. It shortens to the word
           "Settings" before either create button loses its label (Matt, Dec 19);
           its title and accessible name stay "Project settings" (lower case s) on
           purpose: the pane-driver's getByTitle('Settings') is a case-sensitive
           substring match and must stay unique. -->
      <button
        type="button"
        class="desk-btn btn--quiet"
        data-testid="desk-band-settings"
        title="Project settings"
        aria-label="Project settings"
        disabled={!actions?.openSettings}
        onclick={() => run('openSettings')}
      >
        {layout.settings === 'short' ? 'Settings' : 'Project settings'}
      </button>
    {/if}
  </div>

  <!-- The measuring row: every button in both forms, never seen, never reached. -->
  <div class="desk-band__measure" aria-hidden="true" inert bind:this={measureEl}>
    {#if backTo !== null}
      {#each ['words', 'floor', 'arrow'] as form (form)}
        <span class="desk-band__back" data-measure="back-{form}">
          <span class="desk-btn desk-band__back-btn" class:desk-btn--icon={form === 'arrow'}>
            {@render backGlyph()}
            {#if form !== 'arrow'}<span class="desk-band__back-words desk-band__label" class:desk-band__back-words--floor={form === 'floor'} data-label={backTo}></span>{/if}
          </span>
          {#if form !== 'arrow'}<span class="desk-band__back-line"></span>{/if}
        </span>
      {/each}
      {#if folderName}
        <span class="desk-band__left desk-band__left--natural" data-measure="left-name">
          <span class="desk-band__dot"></span>
          <span class="desk-band__name desk-band__label" data-label={projectName}></span>
        </span>
      {/if}
    {/if}
    <span class="desk-band__left desk-band__left--natural" data-measure="left">
      {#if pageTitle}
        <span class="desk-band__name desk-band__label" data-label={pageTitle}></span>
        {#if pageSub}
          <span class="desk-band__sep">/</span>
          <span class="desk-band__folder desk-band__label" data-label={pageSub}></span>
        {/if}
      {:else if namedProjectId}
        <span class="desk-band__dot"></span>
        <span class="desk-band__name desk-band__label" data-label={projectName}></span>
        {#if folderName}
          <span class="desk-band__sep">/</span>
          <span class="desk-band__folder desk-band__label" data-label={folderName}></span>
        {/if}
      {/if}
    </span>
    {#if showBoard}
      <span class="desk-btn btn--quiet" data-measure="board-full">{@render boardGlyph()}<span class="desk-band__label" data-label={boardLabel}></span></span>
      <span class="desk-btn desk-btn--icon btn--quiet" data-measure="board-icon">{@render boardGlyph()}</span>
    {/if}
    {#if pageNote}
      <span class="desk-band__note" data-measure="page-note"><span class="desk-band__label" data-label={pageNote}></span></span>
    {/if}
    {#if pageAction}
      <span class="desk-btn" data-measure="page-action">{#if pageAction.kind === 'outline'}{@render plusGlyph()}{/if}<span class="desk-band__label" data-label={pageAction.label}></span></span>
    {/if}
    {#if projectId}
      <span class="desk-btn btn--outline" data-measure="new-sheet-full">{@render sheetGlyph()}<span class="desk-band__label" data-label="New Sheet"></span></span>
      <span class="desk-btn desk-btn--icon btn--outline" data-measure="new-sheet-icon">{@render sheetGlyph()}</span>
      <span class="desk-btn btn--primary" data-measure="new-note-full">{@render plusGlyph()}<span class="desk-band__label" data-label="New Note"></span></span>
      <span class="desk-btn desk-btn--icon btn--primary" data-measure="new-note-icon">{@render plusGlyph()}</span>
      <span class="desk-btn desk-btn--icon" data-measure="caret"></span>
      <span class="desk-btn btn--quiet" data-measure="settings-full"><span class="desk-band__label" data-label="Project settings"></span></span>
      <span class="desk-btn btn--quiet" data-measure="settings-short"><span class="desk-band__label" data-label="Settings"></span></span>
    {/if}
  </div>
</header>

<style>
  .desk-band {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--desk-band-gap);
    min-width: 0;
    height: var(--desk-band-h);
    padding: 0 var(--desk-band-pad-x);
    border-bottom: 1px solid var(--desk-band-border);
  }

  /* #1222: Back. Its arrow starts on the band's side room, so the button is pulled out by its own inset. */
  .desk-band__back {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--desk-band-gap);
    min-width: 0;
  }

  .desk-band__back-btn {
    flex: 0 1 auto;
    min-width: 0;
    margin-left: var(--desk-back-pull);
    background: transparent;
    color: var(--fg-2);
  }

  .desk-band__back-btn.desk-btn--icon {
    flex: none;
    margin-left: var(--desk-back-pull-icon);
  }

  .desk-band__back-btn:hover {
    background: var(--overlay-hover);
    color: var(--fg-1);
  }

  .desk-band__back-btn svg {
    flex: none;
  }

  .desk-band__back-words {
    min-width: 0;
    max-width: var(--desk-back-max-width);
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: var(--desk-back-line-height);
  }

  .desk-band__back-words--floor {
    max-width: var(--desk-back-words-min);
  }

  .desk-band__back-line {
    flex: none;
    height: var(--desk-back-divider-h);
    border-left: 1px solid var(--desk-band-border);
  }

  .desk-band__left {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    overflow: hidden;
  }

  /* While Back has words they are what is cut, never the name (the layout rule keeps them over their floor). */
  .desk-band--back-words > .desk-band__back {
    flex-shrink: 1;
  }

  .desk-band--back-words > .desk-band__left {
    flex-shrink: 0;
  }

  /* #1121: the left menu's own category dot (.ps-cat__dot in Sidebar.svelte), without
     its margin that lines it up with the nav icons. */
  .desk-band__dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    display: block;
  }

  /* No category: the grey of the left menu's "Uncategorized" group. */
  .desk-band__dot--none {
    background: var(--fg-4);
  }

  /* Keeps the dot's place while the project or the category list loads. */
  .desk-band__dot--pending {
    visibility: hidden;
  }

  .desk-band__name {
    flex: 0 1 auto;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.2;
    color: var(--fg-1);
  }

  /* The project name is a button that reads as the title it is. */
  .desk-band__place {
    flex: 0 1 auto;
    display: flex;
    min-width: 0;
    margin: 0;
  }

  .desk-band__name--place {
    padding: 0;
    border: none;
    background: none;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
  }

  .desk-band__name--place:hover {
    color: var(--accent);
  }

  .desk-band__name--place:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .desk-band__sep {
    flex: none;
    font-size: 14px;
    color: var(--fg-4);
  }

  .desk-band__folder {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    color: var(--fg-3);
  }

  .desk-band__note {
    white-space: nowrap;
    font-size: 14px;
    color: var(--fg-2);
  }

  .desk-band__actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--desk-band-gap);
  }

  /* The red outline of a destructive page action (Empty Trash). */
  .desk-btn--danger {
    background: transparent;
    color: var(--status-danger);
    border-color: var(--status-danger);
  }

  .desk-btn--danger:hover:not(:disabled) {
    background: color-mix(in srgb, var(--status-danger) 12%, transparent);
  }

  .desk-band__caret {
    background: transparent;
    color: var(--fg-3);
  }

  .desk-band__caret:hover {
    background: var(--overlay-hover);
    color: var(--fg-1);
  }

  .sheet-caret-wrap {
    position: relative;
  }

  /* Above the chat panel (--z-above-chat), so the menu is never hidden under it. */
  .sheet-caret-overlay {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-above-chat) - 1);
  }

  .sheet-caret-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    z-index: var(--z-above-chat);
    background: var(--surface-2);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 4px;
    min-width: 168px;
    box-shadow: var(--shadow-pop);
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
    color: var(--fg-2);
    font-family: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .sheet-caret-item:hover {
    background: var(--overlay-hover);
    color: var(--fg-1);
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
    color: var(--fg-3);
  }

  .sheet-caret-icon--accent {
    color: var(--accent);
  }

  /* The measuring row. Out of flow, never painted, never reached. The labels are
     drawn from a data attribute, not text nodes, so no text of a hidden button is
     ever found by a text query. */
  .desk-band__measure {
    position: absolute;
    left: 0;
    top: 0;
    width: max-content;
    height: 0;
    overflow: hidden;
    display: flex;
    visibility: hidden;
    pointer-events: none;
  }

  .desk-band__left--natural {
    flex: none;
    overflow: visible;
    width: max-content;
  }

  .desk-band__label::after {
    content: attr(data-label);
  }

  .desk-band__left--natural .desk-band__name,
  .desk-band__left--natural .desk-band__folder {
    overflow: visible;
    text-overflow: clip;
    flex: none;
  }
</style>
