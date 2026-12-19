<script lang="ts">
  /**
   * TaskContextMenu.svelte: the board card's right-click menu.
   *
   * #914 (part of #799, spec `docs/spec/home-views.md` §42.4): "Move to..." sits
   * above "Move to Trash". Choosing it turns the menu into the shared
   * searchable dropdown (`GroupedSearchSelect`, always open), fed by
   * `moveTargetGroups`: this project's folders first with the card's own folder
   * shown but not selectable, then every other project with its folders.
   *
   * #913/#914: the box is clamped into the window by measuring what was
   * rendered (`fitToWindow`), never from a guessed size or a width breakpoint.
   * Keyboard: the first item has focus on open, Up and Down move, Escape closes
   * and returns focus to the card that opened it, a click outside closes.
   */
  import { onMount } from 'svelte';
  import type { Project, Task } from '$lib/types';
  import GroupedSearchSelect from './GroupedSearchSelect.svelte';
  import { moveTargetGroups, clampMenuToViewport, MENU_VIEWPORT_MARGIN } from '$lib/utils/moveTargets';

  interface Props {
    task: Task;
    position: { x: number; y: number };
    onClose: () => void;
    onDelete: (task: Task) => void;
    /** Every project and folder, for the move list. Without it there is no "Move to...". */
    projects?: Project[];
    /** The board's own project: its folders are listed first. */
    boardProjectId?: string;
    /** Moves the card. Resolves true when it moved, false when it failed (the board logs why). */
    onMove?: (task: Task, targetProjectId: string, targetFolderId: string) => Promise<boolean>;
    /** The card that opened the menu: Escape puts focus back on it. */
    opener?: HTMLElement | null;
  }

  let { task, position, onClose, onDelete, projects = [], boardProjectId, onMove, opener = null }: Props = $props();

  let moving = $state(false);
  let moveQuery = $state('');
  let moveFailed = $state(false);
  let moveBusy = false;
  let menuEl: HTMLDivElement | undefined = $state();

  // Built when the list opens and on every keystroke, from the projects as they
  // are now, so a folder created, renamed, or deleted shows the next time.
  const targets = $derived(
    moving ? moveTargetGroups(projects, boardProjectId, task.folder_id ?? null, moveQuery) : null,
  );

  function handleDelete() {
    onDelete(task);   // callback BEFORE close — avoid the Svelte 5 reactivity bug
    onClose();
  }

  function startMove() {
    moveQuery = '';
    moveFailed = false;
    moving = true;
  }

  async function chooseTarget(folderId: string) {
    const targetProjectId = targets?.projectOfFolder.get(folderId);
    if (!onMove || !targetProjectId || moveBusy) return;
    moveBusy = true;
    moveFailed = false;
    try {
      const moved = await onMove(task, targetProjectId, folderId);
      if (!moved) moveFailed = true;
    } catch (e) {
      console.error('[CARD-MENU] Move failed:', e);
      moveFailed = true;
    } finally {
      moveBusy = false;
    }
  }

  function closeAndRestoreFocus() {
    // Read before onClose(): the board clears its opener when the menu closes.
    const back = opener;
    onClose();
    back?.focus?.();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (moving) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from(menuEl?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length - 1 : at - 1);
      items[next].focus();
    }
  }

  onMount(() => {
    // A click anywhere outside the box closes it. Capture, so a card's own
    // handler cannot swallow it first.
    const onOutside = (e: MouseEvent) => {
      if (menuEl && !menuEl.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onOutside, true);
    // The first item has focus on open.
    menuEl?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => window.removeEventListener('mousedown', onOutside, true);
  });

  /**
   * Keeps the box inside the window by measuring it: after mount, when its size
   * changes (the list opens, a filter narrows it), and when the window is
   * resized. The move list's own height is capped through `--gss-list-max` only
   * when the window has less room than the list's usual 240px. With no layout
   * (no measurable window) it does nothing.
   */
  function fitToWindow(node: HTMLElement, point: { x: number; y: number }) {
    let current = point;
    const fit = () => {
      const vw = window.innerWidth || document.documentElement.clientWidth;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      if (!(vw > 0 && vh > 0)) return;
      const margin = MENU_VIEWPORT_MARGIN;
      const list = node.querySelector<HTMLElement>('[data-testid="card-menu-move-list"]');
      if (list) {
        const chrome = node.getBoundingClientRect().height - list.getBoundingClientRect().height;
        node.style.setProperty('--gss-list-max', `${Math.max(vh - 2 * margin - chrome, 0)}px`);
      } else {
        node.style.removeProperty('--gss-list-max');
      }
      node.style.maxHeight = '';
      const rect = node.getBoundingClientRect();
      const clamp = clampMenuToViewport({ width: rect.width, height: rect.height }, current, { width: vw, height: vh }, margin);
      node.style.left = `${clamp.x}px`;
      node.style.top = `${clamp.y}px`;
      if (clamp.maxHeight !== null) node.style.maxHeight = `${clamp.maxHeight}px`;
    };
    fit();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    observer?.observe(node);
    window.addEventListener('resize', fit);
    return {
      update(next: { x: number; y: number }) { current = next; fit(); },
      destroy() {
        observer?.disconnect();
        window.removeEventListener('resize', fit);
      },
    };
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="context-menu"
  class:context-menu--move={moving}
  data-testid="card-menu"
  role={moving ? 'dialog' : 'menu'}
  aria-label={moving ? 'Move to' : 'Card actions'}
  tabindex="-1"
  bind:this={menuEl}
  use:fitToWindow={position}
  style:left="{position.x}px"
  style:top="{position.y}px"
  onclick={(e) => e.stopPropagation()}
  onkeydown={onKeydown}
>
  {#if moving && targets}
    <div class="move-panel">
      <GroupedSearchSelect
        alwaysOpen
        groups={targets.groups}
        selectedId={null}
        bind:query={moveQuery}
        onChoose={chooseTarget}
        ariaLabel="Move to"
        placeholder="Search folders"
        testId="card-menu-move-input"
        listTestId="card-menu-move-list"
        emptyText={(q) => `No folder matches "${q}"`}
      />
      {#if moveFailed}
        <div class="move-error" role="alert">Could not move this card.</div>
      {/if}
    </div>
  {:else}
    <ul class="menu-items" role="none">
      {#if onMove}
        <li role="none">
          <button class="menu-item" role="menuitem" onclick={startMove}>
            <svg class="menu-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1V4.5z"/>
            </svg>
            <span class="item-name">Move to...</span>
          </button>
        </li>
        <li class="menu-divider" role="separator"></li>
      {/if}
      <li role="none">
        <button class="menu-item delete-item" role="menuitem" onclick={handleDelete}>
          <svg class="menu-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 011-1h2a1 1 0 011 1v1M5 4v8a1 1 0 001 1h4a1 1 0 001-1V4"/>
          </svg>
          <span class="item-name">Move to Trash</span>
        </button>
      </li>
    </ul>
  {/if}
</div>

<style>
  .context-menu {
    position: fixed;
    background: #0a0a0f;
    border: 1px solid rgba(0, 228, 228, 0.2);
    border-radius: 8px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    /* Above the chat panel (1001), so a menu opened near the Desk's edge on
       the chat's side (either side, #925) is not painted behind it. */
    z-index: 1002;
    min-width: 160px;
    box-sizing: border-box;
    overflow-x: hidden;
    overflow-y: auto;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
  }

  .context-menu--move {
    width: 280px;
    max-width: calc(100vw - 16px);
  }

  .move-panel {
    padding: 8px;
  }

  .move-error {
    margin-top: 8px;
    padding: 0 4px;
    font-size: 12px;
    color: #EF4444;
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

  .menu-item:hover,
  .menu-item:focus-visible {
    background: rgba(255, 255, 255, 0.04);
    outline: none;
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

  .delete-item:hover,
  .delete-item:focus-visible {
    background: rgba(239, 68, 68, 0.1);
  }
</style>
