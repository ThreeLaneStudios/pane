<script lang="ts">
  // #910 (part of #799), spec home-views.md §42.4: the board's folder tab row.
  // Which tabs fit is decided from measured boxes (`pickVisibleFolderTabs`);
  // the rest go under More. Built so a trailing "+" and a per-tab context menu
  // can be added with no rework: tabs are `<button role="tab" data-folder-id>`
  // keyed by folder id, More items carry the same id, and `trailing` is
  // measured and reserved by the fit (nothing passes it today).
  import { tick, type Snippet } from 'svelte';
  import type { Project } from '$lib/types';
  import { fitFolderTabs, type FolderTabFit } from '$lib/utils/folderTabFit';
  import { folderTabDomId } from '$lib/utils/boardFolderFilter';

  interface Props {
    /** Tab folders, already ordered by name. */
    folders: Project[];
    allCount: number;
    /** Card count per folder id. */
    counts: Map<string, number>;
    /** The selected folder id, or null for All cards. */
    selectedId: string | null;
    onselect: (folderId: string | null) => void;
    /** Optional fixed item after the last tab (and More). Not used yet. */
    trailing?: Snippet;
  }

  let { folders, allCount, counts, selectedId, onselect, trailing }: Props = $props();

  // Item 0 is All cards (key ''), then the folders.
  const ALL_KEY = '';
  let items = $derived([
    { key: ALL_KEY, name: 'All cards', count: allCount },
    ...folders.map(f => ({ key: f.id, name: f.name, count: counts.get(f.id) ?? 0 })),
  ]);
  let selectedKey = $derived(selectedId ?? ALL_KEY);
  let selectedIndex = $derived(Math.max(items.findIndex(i => i.key === selectedKey), 0));
  let fitKey = $derived(items.map(i => `${i.key}\u0000${i.name}\u0000${i.count}`).join('\u0001'));

  // The fit result, as state so Svelte renders it. null until measured: all show.
  let visibleKeys: string[] | null = $state(null);

  type TabItem = { key: string; name: string; count: number };
  let visibleItems: TabItem[] = $derived.by(() => {
    const keys = visibleKeys;
    if (keys === null) return items;
    return keys.map(k => items.find(i => i.key === k)).filter((i): i is TabItem => !!i);
  });
  let hiddenItems: TabItem[] = $derived.by(() => {
    const keys = visibleKeys;
    return keys === null ? [] : items.filter(i => !keys.includes(i.key));
  });

  function onfit(fit: FolderTabFit) {
    const next = fit.visible.map(i => items[i]?.key).filter((k): k is string => k !== undefined);
    const same = visibleKeys !== null && visibleKeys.length === next.length && visibleKeys.every((k, i) => k === next[i]);
    if (!same) visibleKeys = next;
  }

  // ── Selection and focus ────────────────────────────────────────────────
  let tablistEl: HTMLElement | null = $state(null);
  let moreBtnEl: HTMLButtonElement | null = $state(null);
  let menuEl: HTMLElement | null = $state(null);
  let moreFocused = $state(false);
  let menuOpen = $state(false);
  let pendingFocusKey: string | null = $state(null);
  let menuAlignRight = $state(false);
  let menuMaxHeight = $state<number | null>(null);

  function tabButton(key: string): HTMLButtonElement | null {
    if (!tablistEl) return null;
    for (const el of Array.from(tablistEl.querySelectorAll<HTMLButtonElement>('[role="tab"]'))) {
      if ((el.dataset.folderId ?? ALL_KEY) === key) return el;
    }
    return null;
  }

  function select(key: string) {
    onselect(key === ALL_KEY ? null : key);
  }

  function focusTab(key: string) {
    pendingFocusKey = key;
  }

  // Focus follows a selection into the row (a choice from More brings the folder
  // in). The row re-renders after the fit changes, so wait with tick().
  $effect(() => {
    const key = pendingFocusKey;
    void visibleKeys;
    if (key === null) return;
    void tick().then(() => {
      const el = tabButton(key);
      if (!el) return;
      el.focus();
      if (pendingFocusKey === key) pendingFocusKey = null;
    });
  });

  function goTo(index: number) {
    const key = visibleItems[index].key;
    select(key);
    focusTab(key);
  }

  function onTabKeydown(e: KeyboardEvent, index: number) {
    const last = visibleItems.length - 1;
    const hasMore = hiddenItems.length > 0;
    let target: 'more' | number;
    if (e.key === 'ArrowRight') target = index < last ? index + 1 : hasMore ? 'more' : 0;
    else if (e.key === 'ArrowLeft') target = index > 0 ? index - 1 : hasMore ? 'more' : last;
    else if (e.key === 'Home') target = 0;
    else if (e.key === 'End') target = last;
    else return;
    e.preventDefault();
    if (target === 'more') moreBtnEl?.focus();
    else goTo(target);
  }

  function onMoreKeydown(e: KeyboardEvent) {
    const last = visibleItems.length - 1;
    const ends: Record<string, number> = { ArrowRight: 0, Home: 0, ArrowLeft: last, End: last };
    if (e.key in ends) {
      e.preventDefault();
      goTo(ends[e.key]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      void openMenu();
    }
  }

  // ── The More menu ──────────────────────────────────────────────────────
  function menuButtons(): HTMLButtonElement[] {
    return menuEl ? Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) : [];
  }

  async function openMenu() {
    if (!menuOpen) menuOpen = true;
    await tick();
    placeMenu();
    menuButtons()[0]?.focus();
  }

  /** Keeps the menu inside the window: right-align it near the right edge, cap its height. */
  function placeMenu() {
    if (!menuEl || !moreBtnEl) return;
    const wrap = moreBtnEl.getBoundingClientRect();
    const menuWidth = menuEl.getBoundingClientRect().width;
    menuAlignRight = wrap.left + menuWidth > window.innerWidth - 8;
    menuMaxHeight = Math.max(window.innerHeight - wrap.bottom - 16, 96);
  }

  function closeMenu(returnFocus: boolean) {
    menuOpen = false;
    if (returnFocus) moreBtnEl?.focus();
  }

  function onMoreClick() {
    if (menuOpen) closeMenu(false);
    else void openMenu();
  }

  function chooseFolder(key: string) {
    closeMenu(false);
    select(key);
    focusTab(key);
  }

  function onMenuKeydown(e: KeyboardEvent) {
    const buttons = menuButtons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      buttons[(at + 1) % buttons.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(at - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      buttons[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      buttons[buttons.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === 'Tab') {
      closeMenu(false);
    }
  }

  // A click outside closes the menu.
  $effect(() => {
    if (!menuOpen) return;
    const onDown = (e: Event) => {
      const t = e.target as Node | null;
      if (t && (menuEl?.contains(t) || moreBtnEl?.contains(t))) return;
      menuOpen = false;
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  });

  $effect(() => {
    if (hiddenItems.length === 0 && menuOpen) menuOpen = false;
  });
</script>

<div
  class="folder-tabs-wrap"
  data-testid="folder-tabs"
  use:fitFolderTabs={{ key: fitKey, selectedIndex, onfit }}
>
  <div
    class="folder-tabs"
    role="tablist"
    aria-label="Folders"
    data-fit-row
    bind:this={tablistEl}
  >
    {#each visibleItems as item, i (item.key)}
      {@const selected = item.key === selectedKey}
      <button
        type="button"
        role="tab"
        class="folder-tab"
        id={folderTabDomId(item.key === ALL_KEY ? null : item.key)}
        data-folder-id={item.key === ALL_KEY ? undefined : item.key}
        data-all-cards={item.key === ALL_KEY ? '' : undefined}
        aria-selected={selected}
        tabindex={selected && !moreFocused ? 0 : -1}
        title={item.name}
        onclick={() => select(item.key)}
        onkeydown={(e) => onTabKeydown(e, i)}
      >
        <span class="folder-tab-name">{item.name}</span>
        <span class="folder-tab-count">{item.count}</span>
      </button>
    {/each}

    {#if hiddenItems.length > 0}
      <div class="folder-more-wrap">
        <button
          type="button"
          class="folder-tab folder-more"
          aria-label="More folders"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          tabindex={moreFocused ? 0 : -1}
          bind:this={moreBtnEl}
          onclick={onMoreClick}
          onkeydown={onMoreKeydown}
          onfocus={() => (moreFocused = true)}
          onblur={() => (moreFocused = false)}
        >
          <span class="folder-tab-name">More</span>
          <span class="folder-tab-count">{hiddenItems.length}</span>
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="14" height="14"><path d="M7 10l5 5 5-5"/></svg>
        </button>
        {#if menuOpen}
          <div
            class="folder-more-menu"
            class:align-right={menuAlignRight}
            style:max-height={menuMaxHeight !== null ? `${menuMaxHeight}px` : undefined}
            role="menu"
            tabindex="-1"
            bind:this={menuEl}
            onkeydown={onMenuKeydown}
          >
            {#each hiddenItems as item (item.key)}
              <button
                type="button"
                role="menuitem"
                class="folder-more-item"
                data-folder-id={item.key}
                tabindex="-1"
                onclick={() => chooseFolder(item.key)}
              >
                <span class="folder-more-item-name">{item.name}</span>
                <span class="folder-tab-count">{item.count}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    {#if trailing}
      <div class="folder-tabs-trailing" data-fit-trailing>{@render trailing()}</div>
    {/if}
  </div>

  <!-- The measuring row: hidden, never focusable, holds every tab at its widest
       (selected) weight plus a More button sized for the largest count. Its
       boxes are what the fit reads. -->
  <div class="folder-tabs-measure" data-fit-measure aria-hidden="true" inert>
    {#each items as item (item.key)}
      <span class="folder-tab folder-tab-measure" data-measure="tab">
        <span class="folder-tab-name">{item.name}</span>
        <span class="folder-tab-count">{item.count}</span>
      </span>
    {/each}
    <span class="folder-tab folder-more folder-tab-measure" data-measure="more">
      <span class="folder-tab-name">More</span>
      <span class="folder-tab-count">{folders.length}</span>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14"><path d="M7 10l5 5 5-5"/></svg>
    </span>
    {#if trailing}
      <div class="folder-tabs-trailing" data-measure="trailing">{@render trailing()}</div>
    {/if}
  </div>
</div>

<style>
  .folder-tabs-wrap {
    position: relative;
    flex-shrink: 0;
    min-width: 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    background: #0a0a0f;
  }

  .folder-tabs {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 12px;
    min-width: 0;
  }

  .folder-tab {
    height: 44px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 14px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: none;
    color: #a0a0a0;
    font: inherit;
    font-size: 13.5px;
    font-weight: 400;
    cursor: pointer;
    min-width: 0;
    /* A long name is cut with an ellipsis; the measuring row has the same cap. */
    max-width: 260px;
    flex: 0 1 auto;
    white-space: nowrap;
  }

  /* "All cards" keeps its width; a long folder name gives way first. */
  .folder-tab[data-all-cards] {
    flex: none;
  }

  .folder-tab:hover {
    color: #f0ede8;
  }

  .folder-tab[aria-selected='true'] {
    border-bottom-color: #00e4e4;
    color: #f0ede8;
    font-weight: 600;
  }

  .folder-tab:focus-visible {
    outline: 2px solid rgba(0, 228, 228, 0.6);
    outline-offset: -2px;
  }

  .folder-tab-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .folder-tab-count {
    font-size: 12px;
    font-weight: 400;
    color: #8b8b90;
    flex: none;
  }

  .folder-more {
    gap: 6px;
    flex: none;
  }

  .folder-more-wrap {
    position: relative;
    flex: none;
  }

  .folder-more-menu {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 1000;
    background: #1a1a1f;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 6px;
    padding: 4px;
    min-width: 168px;
    max-width: min(320px, calc(100vw - 16px));
    overflow-y: auto;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.6);
  }

  .folder-more-menu.align-right {
    left: auto;
    right: 0;
  }

  .folder-more-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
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

  .folder-more-item:hover,
  .folder-more-item:focus-visible {
    background: rgba(255, 255, 255, 0.08);
    color: #e0e0e0;
    outline: none;
  }

  .folder-more-item-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .folder-tabs-trailing {
    display: flex;
    align-items: center;
    flex: none;
  }

  /* The measuring row: out of flow and invisible; tabs at the widest weight. */
  .folder-tabs-measure {
    position: absolute;
    left: 0;
    top: 0;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
    display: flex;
    width: max-content;
    gap: 2px;
    padding: 0 12px;
  }

  .folder-tab-measure {
    flex: none;
    font-weight: 600;
  }
</style>
