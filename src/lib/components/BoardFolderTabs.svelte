<script lang="ts">
  // #910 (part of #799), spec home-views.md §42.4: the board's folder tab row.
  // Which tabs fit is decided from measured boxes (`pickVisibleFolderTabs`);
  // the rest go under More.
  //
  // #912 Part 1: the row also manages folders. A "+" after the last tab (and
  // More) creates one; a folder tab, or a folder under More, has a menu with
  // Edit Name and Delete Folder (right-click, the Menu key, or Shift+F10). The
  // "+" is the row's trailing item: it is rendered in the measuring row too, so
  // its width is the real box and the fit reserves it. Dialogs and the menu are
  // mounted outside the row, so nothing clips them.
  import { tick, type Snippet } from 'svelte';
  import * as api from '$lib/api';
  import type { Project } from '$lib/types';
  import { projects } from '$lib/stores/app';
  import { fitFolderTabs, type FolderTabFit } from '$lib/utils/folderTabFit';
  import { fitMenuToWindow } from '$lib/utils/menuClamp';
  import { folderTabDomId } from '$lib/utils/boardFolderFilter';
  import { folderNameError, parseFolderError } from '$lib/utils/folderNameRules';
  import { formatFolderDeleteMessage } from '$lib/folderDeletePreviewMessage';
  import FolderContextMenu from './FolderContextMenu.svelte';
  import PromptDialog from './PromptDialog.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';

  interface Props {
    /** Tab folders, already ordered by name. */
    folders: Project[];
    allCount: number;
    /** Card count per folder id. */
    counts: Map<string, number>;
    /** The selected folder id, or null for All cards. */
    selectedId: string | null;
    onselect: (folderId: string | null) => void;
    /** The board's project: new folders go under it. */
    projectId?: string;
    /** #1262: a control at the right end of the row. Drawn twice: `measure` is
     *  the hidden copy whose width the fit reserves. */
    trailing?: Snippet<[boolean]>;
  }

  let { folders, allCount, counts, selectedId, onselect, projectId, trailing }: Props = $props();

  // ── What the folder dialogs need from `$projects` ──────────────────────
  const projectRow = $derived(projectId ? $projects.find(p => p.id === projectId) : undefined);
  /** The "+" waits for the project: the duplicate check reads `$projects`. */
  const projectLoaded = $derived(!!projectRow);
  const defaultFolderId = $derived(projectRow?.default_folder_id ?? null);
  /** Every direct child of the project, system folders included (they hold names too). */
  const siblings = $derived(projectId ? $projects.filter(p => p.parent_id === projectId) : []);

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
  let rootEl: HTMLElement | null = $state(null);
  let tablistEl: HTMLElement | null = $state(null);
  let moreBtnEl: HTMLButtonElement | null = $state(null);
  let menuEl: HTMLElement | null = $state(null);
  let moreFocused = $state(false);
  let menuOpen = $state(false);
  let pendingFocusKey: string | null = $state(null);
  // Where the More list opens: under the More button, then pulled into the window by measuring.
  let menuPoint = $state({ x: 0, y: 0 });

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
    if (isMenuKey(e)) {
      const folder = folderOf(visibleItems[index].key);
      if (!folder) return; // All cards has no menu
      e.preventDefault();
      openFolderMenuAtItem(folder, e.currentTarget as HTMLElement, e.currentTarget as HTMLElement);
      return;
    }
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
    if (!menuOpen) {
      const box = moreBtnEl?.getBoundingClientRect();
      if (box) menuPoint = { x: box.left, y: box.bottom + 6 };
      menuOpen = true;
    }
    await tick();
    menuButtons()[0]?.focus();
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
    if (isMenuKey(e) && at >= 0) {
      const folder = folderOf(buttons[at].dataset.folderId ?? ALL_KEY);
      if (!folder) return;
      e.preventDefault();
      openFolderMenuAtItem(folder, buttons[at], moreBtnEl);
      return;
    }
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

  // ── The folder menu (#912) ─────────────────────────────────────────────
  function folderOf(key: string): Project | undefined {
    return key === ALL_KEY ? undefined : folders.find(f => f.id === key);
  }

  function isMenuKey(e: KeyboardEvent): boolean {
    return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
  }

  type FolderMenu = { folder: Project; x: number; y: number; opener: HTMLElement | null };
  let folderMenu: FolderMenu | null = $state(null);

  /** Opens the menu for a folder. The same folder's menu is left as it is (a
   *  `contextmenu` event may follow the key that already opened it). */
  function openFolderMenu(folder: Project, x: number, y: number, opener: HTMLElement | null) {
    if (folderMenu?.folder.id === folder.id) return;
    menuOpen = false; // a folder chosen from the More list closes it first
    folderMenu = { folder, x, y, opener };
  }

  /** From the keyboard: the menu opens at the item's box. This does not wait for a `contextmenu` event. */
  function openFolderMenuAtItem(folder: Project, item: HTMLElement, opener: HTMLElement | null) {
    const box = item.getBoundingClientRect();
    openFolderMenu(folder, box.left, box.bottom, opener);
  }

  function onFolderContextMenu(e: MouseEvent, key: string, opener: HTMLElement | null) {
    const folder = folderOf(key);
    if (!folder) return;
    e.preventDefault();
    openFolderMenu(folder, e.clientX, e.clientY, opener);
  }

  // ── The dialogs (#912) ─────────────────────────────────────────────────
  type NameDialog = { mode: 'create' } | { mode: 'rename'; folder: Project };
  let nameDialog: NameDialog | null = $state(null);
  let nameError: string | null = $state(null);
  /** Where focus goes when a dialog is cancelled. */
  let dialogOpener: HTMLElement | null = null;

  let deleteTarget: Project | null = $state(null);
  let deleteMessage: string | null = $state(null);
  let deleteError: string | null = $state(null);

  function plusButtonEl(): HTMLButtonElement | null {
    return rootEl?.querySelector<HTMLButtonElement>('[data-fit-trailing] .folder-add') ?? null;
  }

  function openCreate() {
    if (!projectLoaded) return;
    dialogOpener = plusButtonEl();
    nameError = null;
    nameDialog = { mode: 'create' };
  }

  function startRename(folder: Project) {
    dialogOpener = folderMenu?.opener ?? null;
    nameError = null;
    nameDialog = { mode: 'rename', folder };
  }

  function closeNameDialog(returnFocus: boolean) {
    const back = dialogOpener;
    nameDialog = null;
    nameError = null;
    dialogOpener = null;
    if (returnFocus) void tick().then(() => back?.focus());
  }

  /** The live check: the same rules as the backend, with the folder's own id left out on a rename. */
  function nameCheck(value: string): string | null {
    const excludeId = nameDialog?.mode === 'rename' ? nameDialog.folder.id : null;
    return folderNameError(value, siblings, excludeId);
  }

  /** A row from `create_folder`, shaped as `getProjectOrFolder` shapes one. */
  function asProjectRow(p: Project): Project {
    return {
      ...p,
      sort_order: p.sort_order || 0,
      is_system: p.is_system || false,
      is_favorite: p.is_favorite ?? false,
      default_folder_id: p.default_folder_id ?? null,
    };
  }

  async function submitName(value: string) {
    const dialog = nameDialog;
    if (!dialog || !projectId) return;
    const invalid = nameCheck(value);
    if (invalid) {
      nameError = invalid;
      return;
    }
    nameError = null;
    if (dialog.mode === 'create') await createFolderNamed(projectId, value);
    else await renameFolderTo(dialog.folder, value);
  }

  async function createFolderNamed(project: string, name: string) {
    console.log('[FOLDER-TABS] Create folder: project=%s', project);
    try {
      const created = asProjectRow(await api.createFolder(project, name));
      // Merge first: the selection only holds for a folder `$projects` knows,
      // or the board would fall back to All cards. The backend's `created`
      // event patches the same row later.
      $projects = [...$projects.filter(p => p.id !== created.id), created];
      closeNameDialog(false);
      select(created.id);
      focusTab(created.id);
    } catch (e) {
      console.error('[FOLDER-TABS] Create folder failed:', e);
      nameError = parseFolderError(e) ?? 'Could not save the folder.';
    }
  }

  async function renameFolderTo(folder: Project, name: string) {
    console.log('[FOLDER-TABS] Rename folder: id=%s', folder.id);
    try {
      const updated = await api.updateFolder(folder.id, name);
      // `update_folder` emits no data-changed event, so the row is patched here.
      let fresh: Project = updated;
      try {
        fresh = await api.getProjectOrFolder(folder.id);
      } catch (e) {
        console.error('[FOLDER-TABS] Reading the renamed folder failed:', e);
      }
      $projects = $projects.map(p => (p.id === folder.id ? { ...p, ...fresh } : p));
      closeNameDialog(false);
      // The board's one writer reads the new name, for the breadcrumb and the chat.
      if (selectedId === folder.id) select(folder.id);
      await tick();
      (tabButton(folder.id) ?? moreBtnEl)?.focus();
    } catch (e) {
      console.error('[FOLDER-TABS] Rename folder failed:', e);
      nameError = parseFolderError(e) ?? 'Could not save the folder.';
    }
  }

  async function startDelete(folder: Project) {
    if (folder.id === defaultFolderId) return; // the menu disables it too
    dialogOpener = folderMenu?.opener ?? null;
    deleteTarget = folder;
    deleteMessage = null;
    deleteError = null;
    // Read fresh, so the message names the default folder as it is now.
    try {
      deleteMessage = formatFolderDeleteMessage(await api.getFolderDeletePreview(folder.id));
    } catch (e) {
      console.error('[FOLDER-TABS] Folder delete preview failed:', e);
      deleteMessage = 'This will delete the folder. Its contents will move to the default folder. This cannot be undone.';
    }
  }

  function closeDelete(returnFocus: boolean) {
    const back = dialogOpener;
    deleteTarget = null;
    deleteMessage = null;
    deleteError = null;
    dialogOpener = null;
    if (returnFocus) void tick().then(() => back?.focus());
  }

  async function confirmDelete() {
    const folder = deleteTarget;
    if (!folder || folder.id === defaultFolderId) return;
    deleteError = null;
    console.log('[FOLDER-TABS] Delete folder: id=%s', folder.id);
    try {
      await api.deleteFolder(folder.id);
    } catch (e) {
      console.error('[FOLDER-TABS] Delete folder failed:', e);
      deleteError = typeof e === 'string' && e ? e : 'Could not delete the folder.';
      return;
    }
    const wasSelected = selectedId === folder.id;
    // The backend's `deleted` event removes it too; this is the same removal.
    $projects = $projects.filter(p => p.id !== folder.id);
    closeDelete(false);
    if (wasSelected) {
      select(ALL_KEY);
      focusTab(ALL_KEY);
    } else {
      focusTab(selectedKey);
    }
  }
</script>

{#snippet plus(measure: boolean)}
  <!-- The "+" is the row's trailing item. The measuring copy has the same box
       and is never focusable or named. -->
  <button
    type="button"
    class="folder-add"
    title={measure ? undefined : 'New folder'}
    aria-label={measure ? undefined : 'New folder'}
    tabindex={measure ? -1 : 0}
    disabled={!measure && !projectLoaded}
    onclick={openCreate}
  >
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" width="16" height="16"><path d="M12 5v14M5 12h14"/></svg>
  </button>
{/snippet}

<div
  class="folder-tabs-wrap"
  data-testid="folder-tabs"
  bind:this={rootEl}
  use:fitFolderTabs={{ key: fitKey, selectedIndex, onfit }}
>
  <div class="folder-tabs" data-fit-row>
  <!-- #1262: the tabs and the "+" stay one line; only the control after them may
       drop to a second line, when the row is too narrow for both. -->
  <div class="folder-tabs-main">
  <div
    class="folder-tablist"
    role="tablist"
    aria-label="Folders"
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
        oncontextmenu={(e) => onFolderContextMenu(e, item.key, e.currentTarget as HTMLElement)}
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
            role="menu"
            tabindex="-1"
            bind:this={menuEl}
            use:fitMenuToWindow={menuPoint}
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
                oncontextmenu={(e) => onFolderContextMenu(e, item.key, moreBtnEl)}
              >
                <span class="folder-more-item-name">{item.name}</span>
                <span class="folder-tab-count">{item.count}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

  </div>
    <div class="folder-tabs-trailing" data-fit-trailing>{@render plus(false)}</div>
  </div>
    <div class="folder-tabs-end">{@render trailing?.(false)}</div>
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
    <div class="folder-tabs-trailing" data-measure="trailing">{@render plus(true)}{@render trailing?.(true)}</div>
  </div>
</div>

{#if folderMenu}
  <FolderContextMenu
    folder={folderMenu.folder}
    position={{ x: folderMenu.x, y: folderMenu.y }}
    opener={folderMenu.opener}
    isDefaultFolder={folderMenu.folder.id === defaultFolderId}
    onClose={() => (folderMenu = null)}
    onRename={startRename}
    onDelete={startDelete}
  />
{/if}

{#if nameDialog}
  <PromptDialog
    title={nameDialog.mode === 'create' ? 'New folder' : 'Rename folder'}
    placeholder="Folder name"
    initialValue={nameDialog.mode === 'rename' ? nameDialog.folder.name : ''}
    confirmLabel={nameDialog.mode === 'create' ? 'Create' : 'Rename'}
    errorFor={nameCheck}
    error={nameError}
    onConfirm={submitName}
    onCancel={() => closeNameDialog(true)}
  />
{/if}

{#if deleteTarget}
  <ConfirmDialog
    title={`Delete "${deleteTarget.name}"?`}
    message={deleteMessage ?? 'Loading…'}
    error={deleteError}
    onConfirm={confirmDelete}
    onCancel={() => closeDelete(true)}
  />
{/if}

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
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    /* #1221: the columns' side room less a tab's own, so the first tab's words start where the first column does. */
    padding: 0 calc(var(--board-pad-x) - var(--folder-tab-pad-x));
    min-width: 0;
  }

  .folder-tabs-main {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    flex: 0 1 auto;
  }

  .folder-tabs-end {
    margin-left: auto;
  }

  /* The tabs and More. The "+" sits after it, outside the tablist. */
  .folder-tablist {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    flex: 0 1 auto;
  }

  .folder-add {
    width: 32px;
    height: 32px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 6px;
    background: none;
    color: #a0a0a0;
    cursor: pointer;
    flex: none;
  }

  .folder-add:hover:not(:disabled) {
    color: #f0ede8;
    background: rgba(255, 255, 255, 0.06);
  }

  .folder-add:focus-visible {
    outline: 2px solid rgba(0, 228, 228, 0.6);
    outline-offset: -2px;
  }

  .folder-add:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .folder-tab {
    height: 44px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 var(--folder-tab-pad-x);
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

  /* Fixed, not absolute: the board's `.main-content` clips overflow, so an
     absolute list would be cut off where it runs past the Desk into the chat
     panel. `fitMenuToWindow` places it under More and keeps it in the window. */
  .folder-more-menu {
    position: fixed;
    /* Above the chat panel (1001), which is a stacking sibling of the board. */
    z-index: 1002;
    background: #1a1a1f;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 6px;
    padding: 4px;
    min-width: 168px;
    max-width: min(320px, calc(100vw - 16px));
    overflow-y: auto;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.6);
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
    gap: 2px;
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
