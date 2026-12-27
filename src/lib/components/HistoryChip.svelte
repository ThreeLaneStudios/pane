<script lang="ts">
  /**
   * HistoryChip: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
   *
   * The one button under a reply that opened something on the Desk. It opens it again, live,
   * through `onOpen`, the agent's own navigation path. It says "Showing" while the Desk shows
   * it, and "No longer available" (and does nothing) when the note or project is gone.
   *
   * `offered` (#1215): the target is another place's, and was not shown to this project's session. The
   * button names the place ("Open <project>", or "Go to Home") and opens the item asked for.
   */
  import { onDestroy, onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import * as api from '$lib/api';
  import { activeChatThreadId, projects } from '$lib/stores/app';
  import { claimDesk } from '$lib/services/deskClaim';
  import { canvasState } from '$lib/stores/canvas';
  import { today } from '$lib/stores/today';
  import { helpTour } from '$lib/stores/helpTour';
  import { ENTITY_CATEGORY, ENTITY_NOTE, ENTITY_PROJECT, ENTITY_SHEET, subscribeDataChanged } from '$lib/refreshEvent';
  import { titleWhenCut } from '$lib/utils/titleWhenCut';
  import {
    chipIcon,
    chipLabel,
    chipNavigation,
    chipNeedsProject,
    forgetOnDataChange,
    isLatestChipClick,
    isShowing,
    lookupNote,
    nextChipClick,
    offerLabel,
    readCategories,
    type ChipNote,
    type ChipTarget,
    type OpenedPayload,
  } from '$lib/utils/historyChip';
  import type { CategoryWithColor } from '$lib/types';

  // Not named `target`: that is one of `mount`'s own options.
  let { chip: target, offered = false, onOpen }: { chip: ChipTarget; offered?: boolean; onOpen: (nav: OpenedPayload) => void } = $props();

  let button: HTMLButtonElement;
  let note = $state<ChipNote | null>(null);
  let noteGone = $state(false);
  // Set by a click that read the project list fresh and did not find the project.
  let projectGoneOnClick = $state(false);
  let categories = $state<CategoryWithColor[] | null>(null);
  let asked = 0;

  let noteId = $derived(target.noteId);
  let needsProject = $derived(chipNeedsProject(target.view));
  // A moved note's project is where it is now.
  let projectId = $derived(note?.project_id ?? target.projectId);
  // A board or settings chip is about its project, and so is every offer. A note chip is about its note.
  let aboutProject = $derived(needsProject && (offered || !noteId));
  // An empty list is one that has not loaded: it is no proof a project is gone.
  let projectGone = $derived(
    aboutProject &&
      (projectGoneOnClick || ($projects.length > 0 && !$projects.some((p) => p.id === projectId))),
  );
  let gone = $derived(noteGone || projectGone);
  let showing = $derived(!gone && !offered && isShowing(target, $canvasState, $projects));
  let status = $derived(gone ? 'No longer available' : offered ? '' : showing ? 'Showing' : 'Open');
  // #1303: `chipLabel` reads the tour's title from its store, so the chip also follows that store.
  let label = $derived.by(() => {
    void $helpTour;
    return offered ? offerLabel(target, $projects, note) : chipLabel(target, $projects, note, $today);
  });
  let icon = $derived(offered ? null : chipIcon(target, note));

  let dotProject = $derived(
    needsProject ? $projects.find((p) => p.id === projectId) : undefined,
  );
  let dotReady = $derived(!!dotProject && categories !== null);
  let dotColor = $derived(categories?.find((c) => c.category === dotProject?.category)?.color);

  /** Reads the note. Only the latest read is applied. */
  async function checkNote(id: string, fresh: boolean) {
    const mine = ++asked;
    const found = await lookupNote(id, fresh);
    if (mine !== asked) return;
    if (found.state === 'found') {
      note = found.note;
      noteGone = false;
    } else if (found.state === 'gone') {
      noteGone = true;
    }
  }

  async function loadDot() {
    categories = await readCategories();
  }

  $effect(() => {
    const id = noteId;
    if (id) untrack(() => void checkNote(id, false));
  });

  let unlisten: ReturnType<typeof subscribeDataChanged> | null = null;

  onMount(() => {
    if (needsProject) void loadDot();
    forgetOnDataChange();
    unlisten = subscribeDataChanged((payload) => {
      const { entity_id, entity_type } = payload;
      if (needsProject && entity_type === ENTITY_CATEGORY) void loadDot();
      if (entity_type === ENTITY_PROJECT && entity_id === target.projectId) projectGoneOnClick = false;
      if (!noteId) return;
      if ((entity_type === ENTITY_NOTE || entity_type === ENTITY_SHEET) && entity_id === noteId) void checkNote(noteId, false);
      if (entity_type === ENTITY_PROJECT && entity_id === (note?.project_id ?? target.projectId)) void checkNote(noteId, true);
    });
  });

  onDestroy(() => {
    unlisten?.then((fn) => fn()).catch((e) => console.warn('[HISTORY-CHIP] Could not stop listening:', e));
  });

  async function open() {
    // WebKit does not focus a button on a mouse click.
    button.focus();
    if (showing || gone) return;
    const click = nextChipClick();
    // #1250 (§42.2): the chip has its own waits, so it counts from its own click.
    const isNewest = claimDesk();
    const session = get(activeChatThreadId);
    if (noteId) {
      await checkNote(noteId, true);
      if (noteGone) return;
    }
    if (aboutProject) {
      try {
        const all = await api.listProjects();
        if (!all.some((p) => p.id === projectId)) {
          projectGoneOnClick = true;
          return;
        }
      } catch (e) {
        // Not proof it is gone: the navigation below says what is wrong.
        console.warn('[HISTORY-CHIP] Could not check the project:', projectId, e);
      }
    }
    if (!isLatestChipClick(click) || !isNewest() || get(activeChatThreadId) !== session) return;
    console.log('[HISTORY-CHIP] Open:', target.view);
    onOpen(chipNavigation(target, $projects, note));
  }
</script>

<button
  type="button"
  class="history-chip"
  class:history-chip--showing={showing}
  class:history-chip--gone={gone}
  class:history-chip--offer={offered}
  bind:this={button}
  aria-label={status ? `${label}, ${status}` : label}
  aria-current={showing ? 'true' : undefined}
  aria-disabled={gone ? 'true' : undefined}
  onclick={open}
>
  {#if icon}
  <svg class="history-chip__icon" data-icon={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if icon === 'board'}
      <rect x="3" y="4" width="18" height="16" rx="2"/><path d="M14 4v16"/>
    {:else if icon === 'note'}
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>
    {:else if icon === 'sheet' || icon === 'all-projects'}
      <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
    {:else if icon === 'due'}
      <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12l3 3 5-6"/>
    {:else if icon === 'jobs'}
      <circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 1.5M9 3h6"/>
    {:else if icon === 'getting-started'}
      <path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2zM22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"/>
    {:else if icon === 'all-tasks'}
      <polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>
    {:else}
      <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
    {/if}
  </svg>
  {/if}
  {#if needsProject}
    <!-- The space is held until the colors load, so the label never moves. -->
    <span
      class="history-chip__dot"
      class:history-chip__dot--pending={!dotReady}
      class:history-chip__dot--none={dotReady && !dotColor}
      style:background-color={dotReady ? dotColor : undefined}
      aria-hidden="true"
    ></span>
  {:else if offered}
    <span class="history-chip__dot history-chip__dot--home" aria-hidden="true"></span>
  {/if}
  <span class="history-chip__text">
    <span class="history-chip__label" use:titleWhenCut={label}>{label}</span>
    {#if status}
      <span class="history-chip__status" role={gone ? 'status' : undefined}>{status}</span>
    {/if}
  </span>
  {#if offered && !gone}
    <svg class="history-chip__arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
  {/if}
</button>

<style>
  .history-chip {
    display: flex;
    align-items: center;
    gap: var(--history-chip-gap);
    box-sizing: border-box;
    min-width: var(--history-chip-min-width);
    max-width: var(--history-chip-max-width);
    min-height: var(--history-chip-height);
    margin-top: var(--history-chip-margin-top);
    padding: var(--history-chip-pad-y) var(--history-chip-pad-x);
    border: 1px solid var(--history-chip-border);
    border-radius: var(--history-chip-radius);
    background: transparent;
    color: var(--history-chip-fg);
    font-family: var(--font-sans);
    font-size: var(--history-chip-font);
    line-height: var(--history-chip-line-height);
    text-align: left;
    cursor: pointer;
  }
  .history-chip--showing {
    border-color: var(--history-chip-showing-border);
    background: var(--history-chip-showing-bg);
    color: var(--history-chip-showing-fg);
    cursor: default;
  }
  .history-chip--offer {
    color: var(--history-chip-offer-fg);
  }
  .history-chip--gone {
    opacity: var(--history-chip-gone-opacity);
    cursor: default;
  }
  .history-chip__icon {
    flex: none;
    width: var(--history-chip-icon-size);
    height: var(--history-chip-icon-size);
  }
  .history-chip__dot {
    flex: none;
    width: var(--history-chip-dot-size);
    height: var(--history-chip-dot-size);
    border-radius: var(--radius-pill);
  }
  .history-chip__arrow {
    flex: none;
    width: var(--history-chip-arrow-size);
    height: var(--history-chip-arrow-size);
    color: var(--history-chip-arrow-fg);
  }
  .history-chip__dot--home {
    background: var(--place-home-dot);
  }
  .history-chip__dot--none {
    background: var(--fg-4);
  }
  .history-chip__dot--pending {
    visibility: hidden;
  }
  /* The label gives way first. The status drops under it only when the label would be too short. */
  .history-chip__text {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: var(--history-chip-gap);
    min-width: var(--history-chip-min-width);
  }
  .history-chip__label {
    flex: auto;
    flex-basis: var(--history-chip-label-min);
    max-width: max-content;
    min-width: var(--history-chip-min-width);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: var(--history-chip-weight);
  }
  .history-chip__status {
    flex: none;
    font-size: var(--history-chip-status-font);
    opacity: var(--history-chip-status-opacity);
  }
</style>
