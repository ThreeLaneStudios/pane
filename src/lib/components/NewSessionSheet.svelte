<script lang="ts">
  /**
   * NewSessionSheet.svelte — the New Session sheet (§36.17.4, #3050 PR 10,
   * Captain & Crew UI). Replaces `AgentPickerPopover.svelte` at BOTH its
   * call sites (Ruling 1, Matt, 2026-10-29): `SessionDropdownHeader.svelte`'s
   * own "New Session" button and `SessionsDrawer.svelte`'s "New Session"
   * button both mount THIS component with the same props/geometry —
   * 620px, positioned over the session surface with a scrim — whichever
   * button was clicked. One component, no second layout.
   *
   * Captain list: grouped by provider (`groupAgentsByProvider`, the same
   * derivation `AgentPickerRows.svelte` already used — not reinvented),
   * search always filters both the captain list AND the crew pool
   * (Ruling 3 — no 12-agent threshold; the README's "~12" was prose, not
   * a CSS/code value). DEFAULT agent pre-selected as captain. Start is
   * disabled for the duration of a create (see the Start-button comment
   * below) — it is NOT always enabled with no `disabled` binding, which
   * is what this line used to say before §503 round 2 added the guard.
   *
   * Crew (optional): every other API agent (`runtime_type !== 'openclaw'`,
   * minus the chosen captain's own id) — "Crew pool: API agents only,
   * minus the captain. OpenClaw captains bring their own crew from the
   * gateway." (design README). Hidden entirely when the captain is an
   * OpenClaw agent, replaced by the one-line "brings its own crew" note.
   * Chip area caps at `max-height:102px` (the real value in `crew.css` —
   * pinned as a pixel value, not computed from "three rows").
   *
   * Name and Project (#906, part of #799, spec §42.8): a Name field at the
   * top (optional; blank leaves the title '' so the session is named as
   * Pane names it) and one searchable Project dropdown under it, Home first
   * then projects grouped by category (`sessionGroupOptions.ts`). It always
   * opens on Home. The dropdown is a combobox (ArrowUp/ArrowDown, Enter,
   * Escape closes the list first and the window second). The list sits in
   * the flow under the input, so the sheet's own scroll never clips it.
   *
   * Footer reads back the choice, group first: "<Group> · <Captain> · works
   * alone" (no crew), "<Group> · <Captain> + N crew" (N crew), "<Group> ·
   * <Captain> · own crew" (OpenClaw) — three distinct strings, not a generic
   * template.
   *
   * Start button (§503 round 2, item 2 — Reed's adjudication on PR #503,
   * accepted: the Start click itself only ever fires once in the
   * measured run, but the finding that this button had NO re-entrancy
   * guard at all was true and is fixed here as defense-in-depth, not as
   * "the" fix for that measurement). `handleStart()` now sets a
   * `starting` flag before calling `onConfirm`, and the button's own
   * `disabled` binding reflects it — a second click (mouse or keyboard)
   * while a create is in flight hits the disabled button first, and even
   * if a synthetic double-fire somehow reaches `handleStart()` again
   * before Svelte repaints, the flag itself (checked first, synchronously,
   * before anything else in the function) still blocks the second
   * `onConfirm` call. No other behavior changes: cancel, Escape, and focus
   * are all untouched by this flag.
   *
   * 620px wide, centred over the whole window with a scrim. Layout is checked
   * in the real engine (`tests/e2e/c65-sidebar-overlay-visual.spec.ts`), not
   * by a Vitest DOM-pixel assertion.
   */

  import type { Agent } from '$lib/types';
  import { agentInitials, groupAgentsByProvider } from '$lib/utils/agentDisplay';
  import { DEFAULT_CAPTAIN_LABEL } from '$lib/constants';
  import { matchesSearchQuery } from '$lib/utils/searchMatch';
  import { tick } from 'svelte';
  import type { CategoryWithColor, Project } from '$lib/types';
  import { buildSessionGroupOptions, HOME_OPTION_ID, HOME_OPTION_LABEL } from '$lib/utils/sessionGroupOptions';

  interface Props {
    /** Pre-filtered (connected-runtime) agent roster — same input the call site computes via filterConnectedAgents(). */
    agents: Agent[];
    /** Every project, for the Project dropdown. Folders and system projects are filtered out inside. */
    projects?: Project[];
    /** Category colours for the dropdown's dots. Optional: a missing entry just means no category colour. */
    categories?: CategoryWithColor[];
    /**
     * Called with the chosen captain id, the exact crew selection (always an
     * array — empty for "works alone" or an OpenClaw captain), the chosen
     * group (`'workspace'` for Home, else a project id), and the trimmed
     * Name (`''` when left blank).
     */
    onConfirm: (agentId: string, crewAgentIds: string[], projectId: string, title: string) => void;
    onCancel: () => void;
  }

  let { agents, projects = [], categories = [], onConfirm, onCancel }: Props = $props();

  const uid = $props.id();
  const listId = `${uid}-ns-projects`;
  const optId = (i: number) => `${uid}-ns-opt-${i}`;

  // #906: Name and Project. The dropdown always opens on Home.
  let nameInput = $state('');
  let selectedProjectId = $state(HOME_OPTION_ID);
  let pickerOpen = $state(false);
  let projectQuery = $state('');
  let activeIndex = $state(0);
  const allOptions = $derived(buildSessionGroupOptions(projects, categories));
  const shown = $derived(buildSessionGroupOptions(projects, categories, pickerOpen ? projectQuery : ''));
  const selectedProjectLabel = $derived(allOptions.flat.find((o) => o.id === selectedProjectId)?.label ?? HOME_OPTION_LABEL);
  const selectedProjectColor = $derived(allOptions.flat.find((o) => o.id === selectedProjectId)?.color ?? null);
  const indexOfOption = (id: string) => shown.flat.findIndex((o) => o.id === id);

  function openPicker() {
    if (pickerOpen) return;
    projectQuery = '';
    pickerOpen = true;
    const at = allOptions.flat.findIndex((o) => o.id === selectedProjectId);
    activeIndex = at >= 0 ? at : 0;
    void scrollActiveIntoView();
  }
  function closePicker() {
    pickerOpen = false;
    projectQuery = '';
  }
  function pickProject(id: string) {
    selectedProjectId = id;
    closePicker();
  }
  async function scrollActiveIntoView() {
    await tick();
    document.getElementById(optId(activeIndex))?.scrollIntoView?.({ block: 'nearest' });
  }
  function onPickerInput(e: Event) {
    projectQuery = (e.currentTarget as HTMLInputElement).value;
    pickerOpen = true;
    activeIndex = 0;
    void scrollActiveIntoView();
  }
  function onPickerKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!pickerOpen) { openPicker(); return; }
      const last = shown.flat.length - 1;
      if (last < 0) return;
      activeIndex = e.key === 'ArrowDown' ? Math.min(activeIndex + 1, last) : Math.max(activeIndex - 1, 0);
      void scrollActiveIntoView();
    } else if (e.key === 'Enter') {
      if (!pickerOpen) return;
      e.preventDefault();
      const opt = shown.flat[activeIndex];
      if (opt) pickProject(opt.id);
    } else if (e.key === 'Escape') {
      // The list closes first; the sheet's own window handler never sees this
      // key. With the list already closed it falls through and closes the sheet.
      if (pickerOpen) {
        e.preventDefault();
        e.stopPropagation();
        closePicker();
      }
    } else if (e.key === 'Tab') {
      closePicker();
    }
  }
  function onPickerFocusOut(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (!next || !(e.currentTarget as HTMLElement).contains(next)) closePicker();
  }

  let search = $state('');
  let selectedCaptainId = $state(agents.find(a => a.is_default)?.id ?? agents[0]?.id ?? '');
  let selectedCrew = $state<Set<string>>(new Set());
  // §503 round 2, item 2: true from the moment `handleStart` fires until
  // this component unmounts (the parent closes the sheet as soon as
  // `onConfirm` is called — see this component's own header comment).
  // Never reset back to false on success OR failure: once a create has
  // been kicked off, the only two outcomes are "the sheet is about to go
  // away" (success) or "the parent's own catch logs the error and the
  // sheet still goes away" (`SessionsDrawer.handleAgentPicked` sets
  // `agentPickerOpen = false` unconditionally before its `try`) — there is
  // no real-world path where this component stays mounted with
  // `starting` true forever.
  let starting = $state(false);

  let selectedCaptain = $derived(agents.find(a => a.id === selectedCaptainId) ?? null);
  let isOpenClawCaptain = $derived(selectedCaptain?.runtime_type === 'openclaw');

  // #3166 C51/C57: delegates to the shared `matchesSearchQuery`
  // (`$lib/utils/searchMatch.ts`) — extracted FROM this exact function
  // so the image-model picker (Settings.svelte) and the New job
  // dialog's Project/Agent fields (ScheduledPanel.svelte) wire the SAME
  // substring-match logic this component established, rather than each
  // growing its own independent copy.
  function matchesSearch(agent: Agent, q: string): boolean {
    return matchesSearchQuery(agent.name, q);
  }

  // Ruling 3 (Matt, 2026-10-29): no 12-agent threshold — the search field
  // ALWAYS filters both the captain list and the crew pool whenever there
  // is text, full stop.
  let filteredCaptainAgents = $derived(agents.filter(a => matchesSearch(a, search)));
  let captainGroups = $derived(groupAgentsByProvider(filteredCaptainAgents));

  // Crew pool = API agents only, minus the captain (README: "Crew pool:
  // API agents only, minus the captain. OpenClaw captains bring their own
  // crew."). Computed off the FULL roster (not the search-filtered list)
  // so removing the captain from consideration doesn't also get
  // search-filtered twice — search is applied once, below.
  let crewCandidates = $derived(agents.filter(a => a.runtime_type !== 'openclaw' && a.id !== selectedCaptainId));
  let filteredCrewCandidates = $derived(crewCandidates.filter(a => matchesSearch(a, search)));

  function selectCaptain(id: string) {
    selectedCaptainId = id;
    // A captain can never be its own crew member — defensive, mirrors the
    // backend's own crew-pool exclusion.
    selectedCrew.delete(id);
    const agent = agents.find(a => a.id === id);
    if (agent?.runtime_type === 'openclaw') {
      // OpenClaw captains bring their own crew — any prior selection is
      // moot and must not silently resurface if the user picks an API
      // captain again without re-selecting crew.
      selectedCrew = new Set();
    }
  }

  function toggleCrew(id: string) {
    if (isOpenClawCaptain) return; // defensive — UI doesn't render toggles in this state anyway
    const next = new Set(selectedCrew);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedCrew = next;
  }

  let footerText = $derived.by(() => {
    if (!selectedCaptain) return '';
    const group = selectedProjectLabel;
    if (isOpenClawCaptain) return `${group} · ${selectedCaptain.name} · own crew`;
    if (selectedCrew.size === 0) return `${group} · ${selectedCaptain.name} · works alone`;
    return `${group} · ${selectedCaptain.name} + ${selectedCrew.size} crew`;
  });

  function handleStart() {
    // §503 round 2, item 2: checked FIRST, synchronously, before anything
    // else below — a second call to this exact function (real double-
    // click, or a synthetic one reaching it before the `disabled`
    // attribute has repainted) must never reach `onConfirm` twice. This
    // is a plain variable read, not a DOM/paint check, so it can never
    // race the repaint the `disabled` binding itself depends on.
    if (starting) return;
    if (!selectedCaptainId) return; // defensive guard only
    starting = true;
    const crewArr = isOpenClawCaptain ? [] : Array.from(selectedCrew);
    onConfirm(selectedCaptainId, crewArr, selectedProjectId, nameInput.trim());
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      // An open project list closes first (#906); a second Escape closes the sheet.
      if (pickerOpen) { closePicker(); return; }
      onCancel();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="ns-scrim" onclick={onCancel} aria-hidden="true" data-testid="ns-scrim"></div>
<div
  class="ns-sheet"
  role="dialog"
  aria-modal="true"
  aria-label="New session"
  data-testid="ns-sheet"
  onclick={(e) => e.stopPropagation()}
>
  <div class="ns-h">
    <div>
      <h3>New session</h3>
    </div>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <button type="button" class="ns-close" onclick={onCancel} aria-label="Close">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M18 6 6 18" /><path d="m6 6 12 12" />
      </svg>
    </button>
  </div>

  <div class="ns-b">
    <div class="ns-cap-h">
      <span class="ns-eyb">Name</span>
      <span class="ns-hint">Optional. You can rename it later.</span>
    </div>
    <input
      type="text"
      class="ns-field"
      bind:value={nameInput}
      aria-label="Session name"
      autocomplete="off"
      data-testid="ns-name"
    />

    <div class="ns-cap-h ns-sec-gap">
      <span class="ns-eyb">Project</span>
      <span class="ns-hint">Where this session belongs. Fixed once it starts.</span>
    </div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="ns-picker" onfocusout={onPickerFocusOut}>
      <div class="ns-combo" class:ns-combo--open={pickerOpen}>
        <span class="ns-dot" style:background={selectedProjectColor ?? 'var(--fg-3)'} aria-hidden="true"></span>
        <input
          type="text"
          class="ns-combo-in"
          role="combobox"
          aria-label="Project"
          aria-haspopup="listbox"
          aria-expanded={pickerOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={pickerOpen && shown.flat.length > 0 ? optId(activeIndex) : undefined}
          autocomplete="off"
          placeholder={pickerOpen ? 'Search projects' : undefined}
          value={pickerOpen ? projectQuery : selectedProjectLabel}
          onclick={openPicker}
          oninput={onPickerInput}
          onkeydown={onPickerKeydown}
          data-testid="ns-project"
        />
        <svg class="ns-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m7 10 5 5 5-5" />
        </svg>
      </div>
      {#if pickerOpen}
        <div class="ns-list" role="listbox" id={listId} aria-label="Project" data-testid="ns-project-list">
          {#if shown.home}
            {@const i = indexOfOption(shown.home.id)}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              id={optId(i)}
              role="option"
              tabindex="-1"
              class="ns-opt"
              class:ns-opt--active={i === activeIndex}
              aria-selected={shown.home.id === selectedProjectId}
              onmousedown={(e) => e.preventDefault()}
              onclick={() => pickProject(shown.home!.id)}
            >
              <span class="ns-dot" style:background="var(--fg-3)" aria-hidden="true"></span>
              <span class="ns-opt-label">{shown.home.label}</span>
              {#if shown.home.id === selectedProjectId}
                <svg class="ns-tick" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4.5 4.5L19 7" /></svg>
              {/if}
            </div>
          {/if}
          {#each shown.groups as group (group.name)}
            <div role="group" aria-label={group.name}>
              <div class="ns-ag-g ns-opt-g" aria-hidden="true">{group.name}</div>
              {#each group.projects as p (p.id)}
                {@const i = indexOfOption(p.id)}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <div
                  id={optId(i)}
                  role="option"
                  tabindex="-1"
                  class="ns-opt ns-opt--indent"
                  class:ns-opt--active={i === activeIndex}
                  aria-selected={p.id === selectedProjectId}
                  title={p.label}
                  onmousedown={(e) => e.preventDefault()}
                  onclick={() => pickProject(p.id)}
                >
                  <span class="ns-dot" style:background={p.color ?? 'var(--fg-3)'} aria-hidden="true"></span>
                  <span class="ns-opt-label">{p.label}</span>
                  {#if p.id === selectedProjectId}
                    <svg class="ns-tick" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l4.5 4.5L19 7" /></svg>
                  {/if}
                </div>
              {/each}
            </div>
          {/each}
          {#if shown.flat.length === 0}
            <div class="ns-empty">No project matches "{projectQuery}"</div>
          {/if}
        </div>
      {/if}
    </div>
    <p class="ns-cr-help ns-proj-note">A Home session can work in every project. A project session changes things in its project only.</p>

    <div class="ns-cap-h ns-sec-gap">
      <span class="ns-eyb">Captain</span>
      <span class="ns-hint">Runs the session. Fixed once it starts.</span>
    </div>

    <div class="ns-search">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
      </svg>
      <input
        type="text"
        placeholder="Search agents"
        bind:value={search}
        aria-label="Search agents"
        data-testid="ns-search"
      />
    </div>

    <div class="ns-aglist" role="radiogroup" aria-label="Choose a captain">
      {#each captainGroups as [label, groupAgents] (label)}
        <div class="ns-ag-g">
          {label}
          {#if label === 'OpenClaw'}<span>brings its own crew</span>{/if}
        </div>
        {#each groupAgents as agent (agent.id)}
          <button
            type="button"
            class="ns-ag"
            class:ns-ag--on={agent.id === selectedCaptainId}
            role="radio"
            aria-checked={agent.id === selectedCaptainId}
            onclick={() => selectCaptain(agent.id)}
          >
            <span class="ns-rd" aria-hidden="true"></span>
            <span class="ns-av ns-av--cap" class:ns-av--sel={agent.id === selectedCaptainId} aria-hidden="true">{agentInitials(agent.name)}</span>
            <span class="ns-ag-t">
              <b>
                {agent.name}
                {#if agent.is_default}<span class="ns-dflt">{DEFAULT_CAPTAIN_LABEL}</span>{/if}
              </b>
              {#if agent.model}<code>{agent.model}</code>{/if}
            </span>
          </button>
        {/each}
      {/each}
      {#if captainGroups.length === 0}
        <div class="ns-empty">No agents match "{search}"</div>
      {/if}
    </div>

    {#if isOpenClawCaptain}
      <div class="ns-cr-sec ns-cr-sec--oc" data-testid="ns-crew-section-oc">
        <div class="ns-cr-h"><span class="ns-eyb">Crew</span></div>
        <div class="ns-ocnote">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" />
          </svg>
          <span>{selectedCaptain?.name} is an OpenClaw agent and brings its own crew from the gateway.</span>
        </div>
      </div>
    {:else}
      <div class="ns-cr-sec" data-testid="ns-crew-section">
        <div class="ns-cr-h">
          <span class="ns-eyb">Crew <em>(optional)</em></span>
          <span class="ns-cnt2">{selectedCrew.size === 0 ? 'None' : `${selectedCrew.size} selected`}</span>
        </div>
        <p class="ns-cr-help">Agents the captain can hand jobs to. No crew = captain works alone.</p>
        <div class="ns-ccs">
          {#each filteredCrewCandidates as agent (agent.id)}
            <button
              type="button"
              class="ns-cc"
              class:ns-cc--on={selectedCrew.has(agent.id)}
              aria-pressed={selectedCrew.has(agent.id)}
              onclick={() => toggleCrew(agent.id)}
            >
              <span class="ns-av ns-av--sm" aria-hidden="true">{agentInitials(agent.name)}</span>
              {agent.name}
              {#if selectedCrew.has(agent.id)}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              {/if}
            </button>
          {/each}
          {#if filteredCrewCandidates.length === 0}
            <div class="ns-empty">No crew candidates match "{search}"</div>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <div class="ns-f">
    <span class="ns-sum2" class:ns-sum2--mut={!isOpenClawCaptain && selectedCrew.size === 0}>
      <span class="ns-cl">
        {#if selectedCaptain}<span class="ns-av ns-av--cap" aria-hidden="true">{agentInitials(selectedCaptain.name)}</span>{/if}
        {#if !isOpenClawCaptain}
          {#each Array.from(selectedCrew).slice(0, 2) as crewId (crewId)}
            {@const crewAgent = agents.find(a => a.id === crewId)}
            {#if crewAgent}<span class="ns-av ns-av--sm" aria-hidden="true">{agentInitials(crewAgent.name)}</span>{/if}
          {/each}
        {/if}
      </span>
      <span data-testid="ns-footer-text">{footerText}</span>
    </span>
    <button type="button" class="ns-btn-g" onclick={onCancel}>Cancel</button>
    <button type="button" class="ns-btn-p" onclick={handleStart} disabled={starting} data-testid="ns-start-btn">Start session</button>
  </div>
</div>

<style>
  .ns-scrim {
    position: fixed;
    inset: 0;
    z-index: 199;
    background: rgba(5, 5, 7, 0.6);
  }

  .ns-sheet {
    position: fixed;
    z-index: 200;
    left: 50%;
    top: 44px;
    transform: translateX(-50%);
    width: 620px;
    max-height: calc(100vh - 88px);
    overflow-y: auto;
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-pop);
    display: flex;
    flex-direction: column;
  }

  .ns-h {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 16px 14px 12px 22px;
    border-bottom: 1px solid var(--border-faint, var(--border));
  }

  .ns-h > div { flex: 1; }
  .ns-h h3 { font-size: 16px; margin: 0; }

  .ns-close {
    background: transparent;
    border: none;
    color: var(--fg-3);
    cursor: pointer;
    padding: 4px;
    border-radius: 6px;
  }
  .ns-close:hover { background: var(--overlay-hover, rgba(255, 255, 255, 0.06)); color: var(--fg-1); }

  .ns-b {
    padding: 14px 22px 4px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .ns-cap-h { display: flex; align-items: baseline; gap: 10px; }
  .ns-eyb {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--fg-4);
  }
  .ns-eyb em { font-style: normal; text-transform: none; letter-spacing: 0; font-weight: 400; color: var(--fg-4); }
  .ns-hint { font-size: 11.5px; color: var(--fg-4); }

  .ns-sec-gap { margin-top: 10px; }
  .ns-field {
    height: 36px;
    box-sizing: border-box;
    padding: 0 12px;
    border: 1px solid var(--border-faint, var(--border));
    border-radius: 8px;
    background: transparent;
    color: var(--fg-1);
    font-size: 13px;
    outline: none;
  }
  .ns-field:focus { border-color: var(--accent); }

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
    max-height: 240px;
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
  .ns-opt-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ns-tick { flex-shrink: 0; color: var(--accent); }
  .ns-opt-g { padding-top: 10px; }
  .ns-proj-note { margin-top: -2px; color: var(--fg-4); }

  .ns-search {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 11px;
    border: 1px solid var(--border-faint, var(--border));
    border-radius: 8px;
    color: var(--fg-4);
  }
  .ns-search input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--fg-1);
    font-size: 13px;
  }

  .ns-aglist {
    border: 1px solid var(--border-faint, var(--border));
    border-radius: 10px;
    padding: 4px;
    background: var(--surface-2, #121216);
    max-height: 280px;
    overflow-y: auto;
  }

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
  .ns-ag-g span { text-transform: none; letter-spacing: 0; font-weight: 400; font-size: 11px; }

  .ns-ag {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    height: 42px;
    padding: 0 10px;
    border-radius: 7px;
    background: transparent;
    border: none;
    cursor: pointer;
    text-align: left;
  }
  .ns-ag--on { background: var(--accent-soft); }
  /* C15 (#3120 PR 3): the highlighted captain row's model subtitle
     (`.ns-ag-t code`, below) stayed `var(--fg-4)` (`#444444` in the dark
     theme) even when the row's own background lightens to the
     teal-tinted `var(--accent-soft)` above — a muted-gray meant for a
     plain dark surface read as unreadable against the lighter, tinted
     one. `--fg-2` (`#A0A0A0`) is the next step up this file already uses
     for secondary-but-legible text (`.ns-ag-t b` uses `--fg-1`, the name
     itself); scoped to the selected state only — the unselected row's
     `--fg-4` is unaffected. */
  .ns-ag--on .ns-ag-t code { color: var(--fg-2); }

  .ns-rd {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1.5px solid var(--fg-4);
    flex-shrink: 0;
    box-sizing: border-box;
  }
  .ns-ag--on .ns-rd {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 3px var(--accent-soft), inset 0 0 0 7px var(--accent);
  }

  .ns-av {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #26262b;
    color: var(--fg-2);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  /* Captain chip: 22px, 1px teal ring with a 1.5px gap (crew.css: box-shadow
     0 0 0 1.5px <bg>, 0 0 0 2.5px var(--accent) → 2.5 - 1.5 = 1px ring). */
  .ns-av--cap.ns-av--sel,
  .ns-cl .ns-av--cap {
    box-shadow: 0 0 0 1.5px var(--surface-2, #121216), 0 0 0 2.5px var(--accent);
    color: var(--fg-1);
  }
  /* Crew chip: 18px, no ring. */
  .ns-av--sm { width: 18px; height: 18px; font-size: 8px; }

  .ns-ag-t { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ns-ag-t b { font-size: 13.5px; font-weight: 500; color: var(--fg-1); display: flex; align-items: center; gap: 8px; }
  .ns-ag-t code { font-family: var(--font-mono); font-size: 11px; color: var(--fg-4); }

  .ns-dflt {
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--accent);
    background: var(--accent-soft);
    border-radius: 5px;
    padding: 2px 6px;
  }

  .ns-cr-sec {
    padding-top: 12px;
    border-top: 1px solid var(--border-faint, var(--border));
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ns-cnt2 { margin-left: auto; font-size: 11.5px; color: var(--fg-3); }
  .ns-cr-help { margin: 0; font-size: 12px; color: var(--fg-3); }

  /* Chip area cap — the real pinned value in crew.css, not "three rows"
     computed from a row count. */
  .ns-ccs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
    max-height: 102px;
    overflow-y: auto;
    align-content: flex-start;
    padding-right: 4px;
  }

  .ns-cc {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 11px 0 4px;
    border-radius: 15px;
    border: 1px solid var(--border);
    font-size: 12.5px;
    color: var(--fg-2);
    background: transparent;
    cursor: pointer;
  }
  .ns-cc--on {
    border-color: rgba(0, 228, 228, 0.6);
    background: var(--accent-soft);
    color: var(--fg-1);
  }

  .ns-ocnote {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 12.5px;
    color: var(--fg-3);
    padding: 8px 0 4px;
  }
  .ns-ocnote svg { color: var(--fg-4); flex-shrink: 0; }

  .ns-empty { font-size: 12px; color: var(--fg-4); padding: 10px; }

  .ns-f {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 18px 16px 22px;
    border-top: 1px solid var(--border-faint, var(--border));
    margin-top: 14px;
  }
  .ns-sum2 { flex: 1; display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--fg-2); }
  .ns-sum2--mut { color: var(--fg-4); }
  .ns-cl { display: inline-flex; align-items: center; gap: 3px; }

  .ns-btn-g, .ns-btn-p {
    height: 30px;
    padding: 0 12px;
    font-size: 12.5px;
    border-radius: 7px;
    cursor: pointer;
  }
  .ns-btn-g { background: transparent; border: 1px solid var(--border); color: var(--fg-2); }
  .ns-btn-p { background: var(--accent); border: none; color: #04202b; font-weight: 600; }
  /* §503 round 2, item 2: visual state for the new `disabled` binding --
     the guard's own styling, not a separate change. */
  .ns-btn-p:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
