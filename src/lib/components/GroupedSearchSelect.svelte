<script lang="ts" module>
  /** One row of the list. `color` is the dot; `disabled` rows are shown but cannot be chosen. */
  export interface GroupedOption {
    id: string;
    label: string;
    color?: string | null;
    disabled?: boolean;
  }
  /** A heading and the rows under it. */
  export interface GroupedOptionGroup {
    name: string;
    color: string | null;
    options: GroupedOption[];
  }
</script>

<script lang="ts">
  /**
   * GroupedSearchSelect.svelte: #913 and #914 (part of #799), spec
   * `docs/spec/home-views.md` §42.8.
   *
   * The searchable, grouped dropdown that began inside the New session window's
   * Project field (#906), extracted so the board's "Move to..." list is the same
   * list and not a second one. The caller builds the data (already narrowed by
   * the bound `query`); this component owns the state, the keyboard, the ARIA
   * pattern, the scrolling, and the open and close rules.
   *
   * It is an ARIA combobox: ArrowUp and ArrowDown move the highlight (clamped at
   * the ends, skipping disabled rows), Enter chooses, Escape closes the list
   * first (and is consumed), Tab and focus-out close it. The list sits in the
   * flow under the field, so its host never clips it. The `ns-` class prefix
   * stays on purpose: the real-engine tests look up `.ns-opt--active` and
   * `.ns-opt-label`.
   *
   * Off unless asked for:
   *  - a `disabled` option is shown with `aria-disabled`, skipped by the arrow
   *    keys, and cannot be chosen;
   *  - `alwaysOpen` has no closed state and no chevron, focuses the field on
   *    mount, and does not consume Escape (it reaches the host menu, which
   *    closes itself).
   */
  import { onMount, tick } from 'svelte';

  interface Props {
    /** Ungrouped rows shown first, with no heading (New session puts Home here). */
    leading?: GroupedOption[];
    groups?: GroupedOptionGroup[];
    selectedId?: string | null;
    /** What the closed field shows. */
    selectedLabel?: string;
    /** The closed field's dot. */
    selectedColor?: string | null;
    query?: string;
    open?: boolean;
    onChoose: (id: string) => void;
    ariaLabel: string;
    placeholder?: string;
    testId?: string;
    listTestId?: string;
    emptyText?: (query: string) => string;
    alwaysOpen?: boolean;
  }

  let {
    leading = [],
    groups = [],
    selectedId = null,
    selectedLabel = '',
    selectedColor = null,
    query = $bindable(''),
    open = $bindable(false),
    onChoose,
    ariaLabel,
    placeholder,
    testId,
    listTestId,
    emptyText = (q: string) => `No match for "${q}"`,
    alwaysOpen = false,
  }: Props = $props();

  const uid = $props.id();
  const listId = `${uid}-ns-projects`;
  const optId = (i: number) => `${uid}-ns-opt-${i}`;

  let inputEl: HTMLInputElement | undefined = $state();
  let activeIndex = $state(0);

  const isOpen = $derived(alwaysOpen || open);
  /** Every row in display order, leading first. For the keyboard. */
  const flat = $derived<GroupedOption[]>([...leading, ...groups.flatMap((g) => g.options)]);
  const indexOfOption = (id: string) => flat.findIndex((o) => o.id === id);
  const firstEnabled = () => {
    const i = flat.findIndex((o) => !o.disabled);
    return i >= 0 ? i : 0;
  };
  /** The highlighted row. A highlight that is out of range or disabled falls back to the first enabled row. */
  const activeIdx = $derived(flat[activeIndex] && !flat[activeIndex].disabled ? activeIndex : firstEnabled());

  function step(from: number, dir: 1 | -1): number {
    for (let i = from + dir; i >= 0 && i < flat.length; i += dir) {
      if (!flat[i].disabled) return i;
    }
    return from;
  }

  function openPicker() {
    if (isOpen) return;
    query = '';
    open = true;
    const at = indexOfOption(selectedId ?? '');
    activeIndex = at >= 0 ? at : firstEnabled();
    void scrollActiveIntoView();
  }
  function closePicker() {
    if (alwaysOpen) return;
    open = false;
    query = '';
  }
  function choose(id: string) {
    onChoose(id);
    closePicker();
  }
  async function scrollActiveIntoView() {
    await tick();
    document.getElementById(optId(activeIdx))?.scrollIntoView?.({ block: 'nearest' });
  }
  function onInput(e: Event) {
    query = (e.currentTarget as HTMLInputElement).value;
    open = true;
    activeIndex = 0;
    void scrollActiveIntoView();
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) { openPicker(); return; }
      if (flat.length === 0) return;
      activeIndex = step(activeIdx, e.key === 'ArrowDown' ? 1 : -1);
      void scrollActiveIntoView();
    } else if (e.key === 'Enter') {
      if (!isOpen) return;
      e.preventDefault();
      const opt = flat[activeIdx];
      if (opt && !opt.disabled) choose(opt.id);
    } else if (e.key === 'Escape') {
      // The list closes first; a host's own window handler never sees this key.
      // With the list already closed (or no closed state at all) it falls through.
      if (isOpen && !alwaysOpen) {
        e.preventDefault();
        e.stopPropagation();
        closePicker();
      }
    } else if (e.key === 'Tab') {
      closePicker();
    }
  }
  function onFocusOut(e: FocusEvent) {
    if (alwaysOpen) return;
    const next = e.relatedTarget as Node | null;
    if (!next || !(e.currentTarget as HTMLElement).contains(next)) closePicker();
  }

  onMount(() => {
    if (alwaysOpen) inputEl?.focus();
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="ns-picker" onfocusout={onFocusOut}>
  <div class="ns-combo" class:ns-combo--open={isOpen}>
    {#if !alwaysOpen}
      <span class="ns-dot" style:background={selectedColor ?? 'var(--fg-3)'} aria-hidden="true"></span>
    {/if}
    <input
      type="text"
      class="ns-combo-in"
      role="combobox"
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={isOpen}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={isOpen && flat.length > 0 ? optId(activeIdx) : undefined}
      autocomplete="off"
      placeholder={isOpen ? placeholder : undefined}
      value={isOpen ? query : selectedLabel}
      bind:this={inputEl}
      onclick={openPicker}
      oninput={onInput}
      onkeydown={onKeydown}
      data-testid={testId}
    />
    {#if !alwaysOpen}
      <svg class="ns-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m7 10 5 5 5-5" />
      </svg>
    {/if}
  </div>
  {#if isOpen}
    <div class="ns-list" role="listbox" id={listId} aria-label={ariaLabel} data-testid={listTestId}>
      {#each leading as opt (opt.id)}
        {@const i = indexOfOption(opt.id)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          id={optId(i)}
          role="option"
          tabindex="-1"
          class="ns-opt"
          class:ns-opt--active={i === activeIdx}
          class:ns-opt--disabled={opt.disabled}
          aria-selected={opt.id === selectedId}
          aria-disabled={opt.disabled ? 'true' : undefined}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => { if (!opt.disabled) choose(opt.id); }}
        >
          <span class="ns-dot" style:background={opt.color ?? 'var(--fg-3)'} aria-hidden="true"></span>
          <span class="ns-opt-label">{opt.label}</span>
          {#if opt.id === selectedId}
            <svg class="ns-tick" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4.5 4.5L19 7" /></svg>
          {/if}
        </div>
      {/each}
      {#each groups as group (group.name)}
        <div role="group" aria-label={group.name}>
          <div class="ns-ag-g ns-opt-g" aria-hidden="true">{group.name}</div>
          {#each group.options as opt (opt.id)}
            {@const i = indexOfOption(opt.id)}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              id={optId(i)}
              role="option"
              tabindex="-1"
              class="ns-opt ns-opt--indent"
              class:ns-opt--active={i === activeIdx}
              class:ns-opt--disabled={opt.disabled}
              aria-selected={opt.id === selectedId}
              aria-disabled={opt.disabled ? 'true' : undefined}
              title={opt.label}
              onmousedown={(e) => e.preventDefault()}
              onclick={() => { if (!opt.disabled) choose(opt.id); }}
            >
              <span class="ns-dot" style:background={opt.color ?? 'var(--fg-3)'} aria-hidden="true"></span>
              <span class="ns-opt-label">{opt.label}</span>
              {#if opt.id === selectedId}
                <svg class="ns-tick" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4.5 4.5L19 7" /></svg>
              {/if}
            </div>
          {/each}
        </div>
      {/each}
      {#if flat.length === 0}
        <div class="ns-empty">{emptyText(query)}</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .ns-picker { display: flex; flex-direction: column; gap: 6px; }
  .ns-combo {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 38px;
    box-sizing: border-box;
    padding: 0 12px;
    border: 1px solid var(--border-faint, var(--border));
    border-radius: 8px;
    background: var(--surface-2, #121216);
    color: var(--fg-3);
    cursor: pointer;
  }
  .ns-combo:focus-within, .ns-combo--open { border-color: var(--accent); }
  .ns-combo-in {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    outline: none;
    color: var(--fg-1);
    font-size: 13.5px;
    cursor: pointer;
    text-overflow: ellipsis;
  }
  .ns-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
  .ns-chev { flex-shrink: 0; color: var(--fg-3); }
  .ns-list {
    border: 1px solid var(--border-faint, var(--border));
    border-radius: 10px;
    padding: 4px;
    background: var(--surface-2, #121216);
    /* 240px, or less only when a host that measured its window has less room. */
    max-height: min(240px, var(--gss-list-max, 240px));
    overflow-y: auto;
  }
  .ns-opt {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 36px;
    padding: 0 10px;
    border-radius: 7px;
    font-size: 13px;
    color: var(--fg-1);
    cursor: pointer;
  }
  .ns-opt--indent { padding-left: 18px; }
  .ns-opt:hover, .ns-opt--active { background: var(--overlay-hover, rgba(255, 255, 255, 0.06)); }
  .ns-opt[aria-selected='true'] { background: var(--accent-soft); }
  .ns-opt--disabled { opacity: 0.45; cursor: not-allowed; }
  .ns-opt--disabled:hover { background: transparent; }
  .ns-opt-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ns-tick { flex-shrink: 0; color: var(--accent); }
  .ns-opt-g { padding-top: 10px; }
  .ns-ag-g {
    display: flex;
    gap: 8px;
    align-items: baseline;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--fg-4);
    padding: 8px 10px 3px;
  }
  .ns-empty { font-size: 12px; color: var(--fg-4); padding: 10px; }
</style>
