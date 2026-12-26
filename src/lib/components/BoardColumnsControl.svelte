<script lang="ts">
  // #1262 (spec home-views.md §42.4): "Columns" at the right end of the board's
  // folder tab row. It says what is chosen; the board keeps and saves it. The
  // row renders it twice: once live, once as the hidden copy the tab fit
  // measures, which has the same boxes and is never focusable or named.
  import { tick } from 'svelte';
  import { fitMenuToWindow } from '$lib/utils/menuClamp';
  import type { TaskStatus } from '$lib/types';

  interface Props {
    /** Every column, in board order. */
    columns: { status: TaskStatus; title: string; color: string }[];
    shown: TaskStatus[];
    /** Card count per column. */
    counts: Partial<Record<TaskStatus, number>>;
    measure: boolean;
    ontoggle: (status: TaskStatus) => void;
    onshowall: () => void;
  }

  let { columns, shown, counts, measure, ontoggle, onshowall }: Props = $props();

  const hidden = $derived(columns.length - shown.length);

  let buttonEl: HTMLButtonElement | null = $state(null);
  let menuEl: HTMLElement | null = $state(null);
  let menuOpen = $state(false);
  let menuPoint = $state({ x: 0, y: 0 });

  function menuItems(): HTMLButtonElement[] {
    return menuEl ? Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')) : [];
  }

  async function openMenu() {
    const box = buttonEl?.getBoundingClientRect();
    if (box) menuPoint = { x: box.left, y: box.bottom + 6 };
    menuOpen = true;
    await tick();
    menuItems()[0]?.focus();
  }

  function closeMenu(returnFocus: boolean) {
    menuOpen = false;
    if (returnFocus) buttonEl?.focus();
  }

  function onButtonClick() {
    if (menuOpen) closeMenu(false);
    else void openMenu();
  }

  function onButtonKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    void openMenu();
  }

  function onMenuKeydown(e: KeyboardEvent) {
    const items = menuItems();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const step: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 };
    if (e.key in step) {
      e.preventDefault();
      items[(step[e.key] + items.length) % items.length]?.focus();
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
      if (t && (menuEl?.contains(t) || buttonEl?.contains(t))) return;
      menuOpen = false;
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  });
</script>

<div class="board-columns">
  <button
    type="button"
    class="board-columns-button"
    title={measure ? undefined : 'Columns shown'}
    aria-haspopup={measure ? undefined : 'menu'}
    aria-expanded={measure ? undefined : menuOpen}
    tabindex={measure ? -1 : 0}
    bind:this={buttonEl}
    onclick={onButtonClick}
    onkeydown={onButtonKeydown}
  >
    {hidden > 0 ? `Columns: ${hidden} hidden` : 'Columns'}
  </button>
  {#if hidden > 0}
    <button type="button" class="board-columns-button board-columns-all" tabindex={measure ? -1 : 0} onclick={onshowall}>
      Show all
    </button>
  {/if}
  {#if menuOpen && !measure}
    <div
      class="board-columns-menu"
      role="menu"
      aria-label="Columns"
      tabindex="-1"
      bind:this={menuEl}
      use:fitMenuToWindow={menuPoint}
      onkeydown={onMenuKeydown}
    >
      {#each columns as column (column.status)}
        {@const checked = shown.includes(column.status)}
        <button
          type="button"
          role="menuitemcheckbox"
          class="board-columns-item"
          aria-checked={checked}
          aria-disabled={checked && shown.length === 1}
          tabindex="-1"
          onclick={() => ontoggle(column.status)}
        >
          <span class="board-columns-check">
            {#if checked}
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="14" height="14"><path d="M20 6 9 17l-5-5"/></svg>
            {/if}
          </span>
          <span class="board-columns-dot" style:background={column.color}></span>
          <span class="board-columns-name">{column.title}</span>
          <span class="board-columns-count">{counts[column.status] ?? 0}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .board-columns {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }

  .board-columns-button {
    height: 32px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-secondary);
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .board-columns-all {
    color: var(--accent);
  }

  .board-columns-button:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
  }

  .board-columns-button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  /* Fixed for the same reasons as the tab row's More list. */
  .board-columns-menu {
    position: fixed;
    z-index: 1002;
    min-width: 200px;
    padding: 4px;
    overflow-y: auto;
    background: var(--bg-secondary);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
  }

  .board-columns-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 9px;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .board-columns-item:hover,
  .board-columns-item:focus-visible {
    background: var(--bg-hover);
    outline: none;
  }

  .board-columns-item[aria-disabled='true'] {
    cursor: default;
    opacity: 0.6;
  }

  .board-columns-check {
    display: inline-flex;
    width: 14px;
    color: var(--accent);
  }

  .board-columns-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }

  .board-columns-name {
    flex: 1;
  }

  .board-columns-count {
    font-size: 12px;
    color: var(--text-secondary);
  }
</style>
