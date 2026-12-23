<script lang="ts">
  /**
   * ChatHeader: #1215 PR 1 (part of #799), spec `docs/spec/home-views.md` §42.8.
   *
   * The chat's band, at the top of the chat on every page that has one. It has the Desk band's look
   * (DeskFrame and DeskHeader), from the same tokens in `src/app.css`: the teal top edge, the rounded top
   * corners, and the grey line, with no border around the rest of the chat. Its top and its grey line are
   * level with the Desk's.
   *
   * Left to right: Back (on a visit to a job's session with somewhere to go back to), the place's dot and
   * name, then the session switcher's own parts (the picker, the Job tag, Crew, and New session).
   *
   * The place is the open session's own project, or Home, never the page on the Desk. The dot is the
   * project's category colour from `api.listCategories()`, the Desk band's source, never `project.color`.
   * On a job's session the place is its dot only, at every width, so the job's name has the room.
   *
   * Narrow chats: `fitChatBand` measures the real boxes and sets `data-compact` on the band (see
   * chatBandFit.ts for the order). No title here may hold a menu item's name ("Home", "Jobs",
   * "Settings"): the pane-driver finds those by part of a title. So a place name that is cut has none.
   */
  import { onMount } from 'svelte';
  import SessionSwitcher from '$lib/components/SessionSwitcher.svelte';
  import { projects } from '$lib/stores/app';
  import { openSessionRecord } from '$lib/stores/openSessionRecord';
  import { HOME_PROJECT_ID, RECOVERED_PROJECT_ID } from '$lib/stores/sessionGroups';
  import { isJobSessionOrigin } from '$lib/services/jobSessionBack';
  import { backKeyTarget } from '$lib/stores/deskHistory';
  import * as api from '$lib/api';
  import type { CategoryWithColor } from '$lib/types';
  import { ENTITY_CATEGORY, subscribeDataChanged } from '$lib/refreshEvent';
  import { fitChatBand } from '$lib/utils/chatBandFit';

  interface Props {
    /** There is a session to go back to from a job's session. */
    showBack?: boolean;
    onBack?: () => void;
  }
  let { showBack = false, onBack }: Props = $props();

  const isHome = (id: string) => id === HOME_PROJECT_ID || id === RECOVERED_PROJECT_ID;

  const record = $derived($openSessionRecord);
  const isJob = $derived(isJobSessionOrigin(record?.origin ?? null));
  const atHome = $derived(!!record && isHome(record.project_id));
  const project = $derived(record && !atHome ? $projects.find((p) => p.id === record.project_id) : undefined);
  const placeName = $derived(atHome ? 'Home' : (project?.name ?? ''));

  let categories = $state<CategoryWithColor[]>([]);
  let categoriesLoaded = $state(false);

  async function loadCategories() {
    try {
      categories = await api.listCategories();
      categoriesLoaded = true;
    } catch (e) {
      console.error('[CHAT-BAND] Failed to load categories for the dot:', e);
    }
  }

  /** A project's category colour; undefined for Home, a project with no category, or one not known yet. */
  function placeColor(projectId: string): string | undefined {
    const category = $projects.find((p) => p.id === projectId)?.category?.trim();
    return category ? categories.find((c) => c.category === category)?.color : undefined;
  }
  const dotColor = $derived(record && !atHome ? placeColor(record.project_id) : undefined);
  /** Keeps its place, unseen, until the project and the categories have loaded, as the Desk band's dot does. */
  const dotPending = $derived(!atHome && (!project || !categoriesLoaded));

  onMount(() => {
    void loadCategories();
    const unlisten = subscribeDataChanged((payload) => {
      if (payload.entity_type === ENTITY_CATEGORY) void loadCategories();
    });
    return () => { void unlisten.then((fn) => fn()); };
  });
</script>

<header class="chat-band" class:chat-band--lead={isJob} data-testid="chat-band" aria-label="Chat header" use:fitChatBand>
  {#if showBack}
    <button
      type="button"
      class="desk-btn desk-btn--icon chat-band__back"
      data-testid="chat-band-back"
      title={$backKeyTarget === 'desk' ? 'Back' : 'Back (⌘[)'}
      aria-label="Back to previous session"
      onclick={() => onBack?.()}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6l-6 6 6 6M5 12h14"/></svg>
    </button>
  {/if}
  {#if record}
    <span
      class="chat-band__dot"
      class:chat-band__dot--home={atHome}
      class:chat-band__dot--none={!atHome && !dotPending && !dotColor}
      class:chat-band__dot--pending={dotPending}
      style:background-color={dotColor}
      data-testid="chat-band-dot"
      aria-hidden="true"
    ></span>
    {#if placeName && !isJob}
      <h2 class="chat-band__place" data-testid="chat-band-place">{placeName}</h2>
    {/if}
  {/if}
  <SessionSwitcher {placeColor} />
</header>

<style>
  .chat-band {
    /* What opens under the band is placed against it. No z-index: it starts no stacking context. */
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--desk-band-gap);
    min-width: 0;
    height: var(--chat-band-h);
    margin: var(--desk-frame-gap) var(--desk-frame-gap) 0;
    padding: 0 var(--chat-band-pad-x);
    background: var(--desk-frame-bg);
    border-top: 1px solid var(--desk-frame-border);
    border-bottom: 1px solid var(--desk-band-border);
    border-radius: var(--desk-frame-radius) var(--desk-frame-radius) 0 0;
  }

  .chat-band__back {
    margin-left: var(--chat-band-back-pull);
    background: transparent;
    color: var(--accent);
  }
  .chat-band__back:hover {
    background: var(--overlay-hover);
    color: var(--accent-hover);
  }

  .chat-band__dot {
    flex: none;
    width: var(--chat-band-dot-size);
    height: var(--chat-band-dot-size);
    border-radius: 50%;
  }
  .chat-band__dot--home { background: var(--place-home-dot); }
  .chat-band__dot--none { background: var(--fg-4); }
  .chat-band__dot--pending { visibility: hidden; }

  .chat-band__place {
    flex: none;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--chat-band-name-size);
    font-weight: var(--chat-band-name-weight);
    line-height: var(--chat-band-line-height);
    color: var(--fg-1);
  }

  /* The shrink order is in chatBandFit.ts; SessionSwitcher.svelte has the rules for its own parts. `:global`
     on the band: Svelte drops a scoped rule for an attribute the template never writes. */
  :global(.chat-band[data-compact='3']) .chat-band__place { flex: 0 1 auto; min-width: var(--chat-band-place-min); }
  :global(.chat-band[data-compact='4']) .chat-band__place { display: none; }
  :global(.chat-band[data-compact='4']) { gap: var(--chat-band-gap-tight); }
</style>
