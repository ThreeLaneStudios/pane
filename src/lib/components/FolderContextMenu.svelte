<script lang="ts">
  /**
   * FolderContextMenu.svelte — Right-click context menu for folders (#1751/#766)
   *
   * Items:
   *   - Edit Name (hidden when folder.is_system)
   *   - Delete — shown but DISABLED (not hidden) for the owning project's
   *     default folder, with a tooltip explaining why (#2874 item 65
   *     ruling 1: the user must see why they can't delete it, not have it
   *     silently disappear from the menu). Routes through ConfirmDialog in
   *     parent for every other folder.
   *
   * Modeled on ProjectContextMenu.svelte pattern.
   *
   * #912: the board's folder tab row opens this too. The box is kept inside the
   * window by measuring it (`fitMenuToWindow`). Keyboard: the first item has
   * focus on open, Up, Down, Home, and End move, Escape closes and puts focus
   * back on `opener`, and a click outside closes. The disabled Delete also
   * shows its reason as a line, not only as a tooltip. The lower-case "project
   * settings" keeps the pane-driver's case-sensitive title match on one element.
   */

  import { onMount } from 'svelte';
  import type { Project } from '$lib/types';
  import { fitMenuToWindow } from '$lib/utils/menuClamp';

  const DEFAULT_FOLDER_DELETE_TOOLTIP =
    'This is the default folder. Choose a different default in project settings to delete it.';

  // Folder = Project with parent_id set
  interface Props {
    folder: Project;
    position: { x: number; y: number };
    onClose: () => void;
    onRename: (folder: Project) => void;
    onDelete: (folder: Project) => void;
    isDefaultFolder?: boolean;
    /** The element that opened the menu: Escape puts focus back on it. */
    opener?: HTMLElement | null;
  }

  let { folder, position, onClose, onRename, onDelete, isDefaultFolder = false, opener = null }: Props = $props();

  let menuEl: HTMLDivElement | undefined = $state();

  function items(): HTMLButtonElement[] {
    return menuEl
      ? Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).filter(b => !b.disabled)
      : [];
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // Read before onClose(): the parent clears its copy when the menu closes.
      const back = opener;
      onClose();
      back?.focus?.();
      return;
    }
    const list = items();
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (e.key === 'ArrowDown') next = (at + 1) % list.length;
    else if (e.key === 'ArrowUp') next = at <= 0 ? list.length - 1 : at - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    else return;
    e.preventDefault();
    list[next].focus();
  }

  onMount(() => {
    // A click anywhere outside the box closes it. Capture, so a handler on the
    // page cannot swallow it first.
    const onOutside = (e: MouseEvent) => {
      if (menuEl && !menuEl.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onOutside, true);
    items()[0]?.focus();
    return () => document.removeEventListener('mousedown', onOutside, true);
  });

  function handleRename() {
    onRename(folder);
    onClose();
  }

  function handleDelete() {
    if (isDefaultFolder) return; // defensive — the button is also `disabled`
    onDelete(folder);
    onClose();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="context-menu"
  role="menu"
  aria-label="Folder actions"
  tabindex="-1"
  bind:this={menuEl}
  use:fitMenuToWindow={position}
  style:left="{position.x}px"
  style:top="{position.y}px"
  onclick={(e) => e.stopPropagation()}
  onkeydown={onKeydown}
>
  <ul class="menu-items" role="none">
    <li role="none">
      <button class="menu-item" role="menuitem" onclick={handleRename}>
        <svg class="menu-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M11.5 2.5a1.414 1.414 0 012 2L5 13H2v-3L11.5 2.5z"/>
        </svg>
        <span class="item-name">Edit Name</span>
      </button>
    </li>
    <li class="menu-divider" role="none"></li>
    <li role="none">
      <button
        class="menu-item delete-item"
        role="menuitem"
        aria-describedby={isDefaultFolder ? 'folder-menu-delete-reason' : undefined}
        class:disabled={isDefaultFolder}
        disabled={isDefaultFolder}
        title={isDefaultFolder ? DEFAULT_FOLDER_DELETE_TOOLTIP : undefined}
        onclick={handleDelete}
      >
        <svg class="menu-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M3 4h10M6 4V3a1 1 0 011-1h2a1 1 0 011 1v1M5 4v8a1 1 0 001 1h4a1 1 0 001-1V4"/>
        </svg>
        <span class="item-name">Delete Folder</span>
      </button>
      {#if isDefaultFolder}
        <p class="menu-reason" id="folder-menu-delete-reason" data-testid="folder-menu-delete-reason">{DEFAULT_FOLDER_DELETE_TOOLTIP}</p>
      {/if}
    </li>
  </ul>
</div>

<style>
  .context-menu {
    position: fixed;
    background: #0a0a0f;
    border: 1px solid rgba(0, 228, 228, 0.2);
    border-radius: 8px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    /* #501/#502: was 1000, below Sidebar.svelte's own .expanded
       z-index (1500) once opening this menu is what sets
       contextMenuOpen -> sidebarExpanded in the first place — the
       sidebar outranked its own context menu. Bumped above it;
       see Sidebar.svelte's .context-overlay (999 -> 1550) for the
       matching backdrop bump. */
    z-index: 1600;
    min-width: 160px;
    overflow-y: auto;
    max-width: min(280px, calc(100vw - 16px));
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
  }

  .menu-items {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }

  .menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 8px 12px;
    border: none;
    background: transparent;
    color: #e0e0e0;
    cursor: pointer;
    font-size: 13px;
    font-family: inherit;
    text-align: left;
    transition: background 0.1s ease;
  }

  .menu-item:hover {
    background: rgba(255, 255, 255, 0.04);
  }

  .menu-icon {
    width: 14px;
    height: 14px;
    margin-right: 10px;
    flex-shrink: 0;
    opacity: 0.7;
  }

  .item-name {
    flex: 1;
    font-weight: 400;
  }

  .menu-divider {
    height: 1px;
    background: rgba(255, 255, 255, 0.06);
    margin: 4px 8px;
  }

  .delete-item {
    color: #EF4444;
  }

  .delete-item:hover {
    background: rgba(239, 68, 68, 0.1);
  }

  .delete-item.disabled,
  .delete-item:disabled {
    color: rgba(239, 68, 68, 0.4);
    cursor: not-allowed;
  }

  .menu-reason {
    margin: 0;
    padding: 2px 12px 8px;
    font-size: 12px;
    line-height: 1.4;
    color: #8b8b90;
  }

  .delete-item.disabled:hover,
  .delete-item:disabled:hover {
    background: transparent;
  }

</style>
