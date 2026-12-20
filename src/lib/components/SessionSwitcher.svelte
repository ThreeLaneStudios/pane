<script lang="ts">
  /**
   * SessionSwitcher.svelte: #905 piece 905b (part of #799), spec
   * `docs/spec/home-views.md` §42.8 (ADR-0072).
   *
   * The one session switcher, in the composer. Closed, it is one line: the
   * open session's captain (initials in the agent's ring), its name and group,
   * a crew chip, and "+ New session". Open, it is a list grouped by Home and
   * then each project, with search, a Hidden list per group, and each row's
   * "..." menu (Rename and Hide, or Unhide in a Hidden list). No move between
   * groups, no delete.
   *
   * The closed line reads `openSessionRecord`, never the list: a job session
   * is open but is in no list. The list comes from `sessionGroups` (#903) and
   * is not filtered again here. The store is subscribed only while the list
   * is open, so a closed switcher costs no backend call.
   *
   * Picking a row sends `switch_session`, clears `jobSessionBackTarget`, then
   * hands the session to `openSessionInChat` (#904): one open path. "+ New
   * session" opens the New session window, which always opens on Home; what it
   * returns (the chosen group and the optional Name) goes through
   * `createSessionInGroup` (#906).
   *
   * Hide is disabled on the open row and on a group's only visible session.
   * `SessionRow` owns the disabled item's tooltip and takes the reason from
   * here; a note under the open row says the same.
   */
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import SessionRow from '$lib/components/SessionRow.svelte';
  import NewSessionSheet from '$lib/components/NewSessionSheet.svelte';
  import EditCrewPopover from '$lib/components/EditCrewPopover.svelte';
  import {
    sessionGroups,
    sessionGroupsFailed,
    refreshSessionGroups,
    HOME_PROJECT_ID,
    RECOVERED_PROJECT_ID,
    type SessionGroup,
  } from '$lib/stores/sessionGroups';
  import { openSessionRecord } from '$lib/stores/openSessionRecord';
  import { sessionStore, getSessionDisplayTitle } from '$lib/stores/sessionStore';
  import { projects, jobSessionBackTarget } from '$lib/stores/app';
  import * as api from '$lib/api';
  import { openSessionInChat } from '$lib/services/openInChat';
  import { createSessionInGroup } from '$lib/services/createSessionInGroup';
  import { isJobSessionOrigin } from '$lib/services/jobSessionBack';
  import { agentInitials, capCrewChips, filterConnectedAgents, parseCrewAgentIds } from '$lib/utils/agentDisplay';
  import { matchesSearchQuery } from '$lib/utils/searchMatch';
  import type { Agent, CategoryWithColor, Session, SessionListItem } from '$lib/types';

  /** What the arrow keys step through: the search box, group heads, and rows. */
  const NAV_SELECTOR = '[data-ss-nav], .session-row';

  // ─── State ───────────────────────────────────────────────────────────────

  let open = $state(false);
  let query = $state('');
  let groupList = $state<SessionGroup[]>([]);
  let expandedByUser = $state<Record<string, boolean>>({});
  let hiddenOpen = $state<Record<string, boolean>>({});
  let agents = $state<Agent[]>([]);
  let errorMsg = $state<string | null>(null);
  let busy = false;

  let triggerEl: HTMLButtonElement | null = $state(null);
  let panelEl: HTMLElement | null = $state(null);
  let searchEl: HTMLInputElement | null = $state(null);
  let crewBtnEl: HTMLButtonElement | null = $state(null);

  let sheetOpen = $state(false);
  let pickerAgents = $state<Agent[]>([]);
  let categories = $state<CategoryWithColor[]>([]);
  let editCrewOpen = $state(false);
  let editCrewTop = $state(0);
  let editCrewLeft = $state(0);

  // ─── The open session ────────────────────────────────────────────────────

  const record = $derived($openSessionRecord);
  const openId = $derived(record?.id ?? null);
  const isJobSession = $derived(isJobSessionOrigin(record?.origin ?? null));
  const openTitle = $derived(record ? getSessionDisplayTitle(record) : '');
  const captain = $derived(record ? (agents.find((a) => a.id === record.agent_id) ?? null) : null);
  const captainIsGateway = $derived(captain?.runtime_type === 'openclaw');
  const crewIds = $derived(parseCrewAgentIds(record?.crew_agent_ids));
  const crewAgents = $derived(
    crewIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a),
  );
  const crewPool = $derived(
    captain ? agents.filter((a) => a.runtime_type !== 'openclaw' && a.id !== captain!.id) : [],
  );
  const cappedCrew = $derived(capCrewChips(crewAgents));

  /** Home for the home and recovered scopes, otherwise the project's own name. */
  function groupName(projectId: string): string {
    if (projectId === HOME_PROJECT_ID || projectId === RECOVERED_PROJECT_ID) return 'Home';
    return $projects.find((p) => p.id === projectId)?.name ?? '';
  }
  function groupColor(projectId: string): string {
    if (projectId === HOME_PROJECT_ID) return '#A0A0A0';
    return $projects.find((p) => p.id === projectId)?.color ?? '#3DD6DC';
  }

  /** The open session's group. A recovered session belongs to Home. */
  const openGroupId = $derived(
    !record || record.project_id === RECOVERED_PROJECT_ID ? HOME_PROJECT_ID : record.project_id,
  );
  const openGroupName = $derived(groupName(openGroupId));
  /** The label's two parts: the name leads, the group follows and drops first. */
  const nameText = $derived(record ? openTitle : 'Choose a session');
  const groupText = $derived(record ? openGroupName : '');
  /** The same words for the tooltip and the accessible name. */
  const labelText = $derived(groupText ? `${nameText} \u00b7 ${groupText}` : nameText);

  // ─── Agents ──────────────────────────────────────────────────────────────

  const askedForAgent = new Set<string>();
  async function loadAgents(): Promise<void> {
    try {
      agents = await api.getAgents();
    } catch (e) {
      console.error('[SESSION-SWITCHER] failed to load agents:', e);
    }
  }
  onMount(() => { void loadAgents(); });
  // A session bound to an agent created after the roster loaded: ask once more.
  $effect(() => {
    const id = record?.agent_id;
    if (id && agents.length > 0 && !agents.some((a) => a.id === id) && !askedForAgent.has(id)) {
      askedForAgent.add(id);
      void loadAgents();
    }
  });

  // ─── The list: subscribed only while open ────────────────────────────────

  $effect(() => {
    if (!open) return;
    return sessionGroups.subscribe((g) => { groupList = g; });
  });

  // Focus the search box when the list opens.
  $effect(() => {
    if (open && searchEl) searchEl.focus();
  });

  // Outside click closes the list.
  $effect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t || sheetOpen || editCrewOpen) return;
      if (panelEl?.contains(t) || triggerEl?.contains(t)) return;
      // The row menu is fixed-position and lives inside the panel's rows.
      closePanel(false);
    };
    document.addEventListener('click', onDocClick, true);
    return () => document.removeEventListener('click', onDocClick, true);
  });

  function togglePanel() {
    if (open) closePanel(false);
    else { errorMsg = null; open = true; }
  }
  function closePanel(returnFocus: boolean) {
    open = false;
    query = '';
    if (returnFocus) triggerEl?.focus();
  }

  // ─── Derived rows ────────────────────────────────────────────────────────

  const searching = $derived(query.trim() !== '');
  const shownGroups = $derived(
    groupList
      .map((g) => {
        const visible = g.visible.filter((s) => matchesSearchQuery(getSessionDisplayTitle(s), query));
        const hidden = g.hidden.filter((s) => matchesSearchQuery(getSessionDisplayTitle(s), query));
        return { projectId: g.projectId, visible, hidden, totalVisible: g.visible.length };
      })
      .filter((g) => {
        if (searching) return g.visible.length > 0 || g.hidden.length > 0;
        return g.projectId === HOME_PROJECT_ID || g.visible.length > 0 || g.hidden.length > 0;
      }),
  );

  function isExpanded(projectId: string): boolean {
    if (searching) return true;
    return expandedByUser[projectId] ?? (projectId === HOME_PROJECT_ID || projectId === openGroupId);
  }
  function toggleGroup(projectId: string) {
    expandedByUser = { ...expandedByUser, [projectId]: !isExpanded(projectId) };
  }
  function hiddenShown(projectId: string): boolean {
    return searching || hiddenOpen[projectId] === true;
  }

  /** A row for `SessionRow`: the open session shows as active, whatever the backend's per-group flag says. */
  function asRow(item: SessionListItem): Session {
    return { ...item, is_active: item.id === openId } as Session;
  }

  function projectOf(sessionId: string): string {
    for (const g of groupList) {
      if (g.visible.some((s) => s.id === sessionId) || g.hidden.some((s) => s.id === sessionId)) return g.projectId;
    }
    return HOME_PROJECT_ID;
  }
  /** The scope the session store loads for a session's group. Recovered rows live under their own id. */
  function storeScope(sessionId: string): string {
    const item = groupList.flatMap((g) => [...g.visible, ...g.hidden]).find((s) => s.id === sessionId);
    return item?.project_id ?? projectOf(sessionId);
  }

  // ─── Actions ─────────────────────────────────────────────────────────────

  async function pick(id: string): Promise<void> {
    if (busy) return;
    closePanel(false);
    if (id === openId) return;
    busy = true;
    errorMsg = null;
    console.log('[SESSION-SWITCHER] Switching to session:', id);
    try {
      const target = await api.switchSession(id);
      jobSessionBackTarget.set(null);
      await openSessionInChat(target);
    } catch (e) {
      console.error('[SESSION-SWITCHER] switch failed:', e);
      errorMsg = 'Could not open that session.';
    } finally {
      busy = false;
    }
  }

  /**
   * The store actions reload one group's list, which can put another group's
   * session in `sessionStore.activeSession` (the old header reads it). Put the
   * open session back.
   */
  function restoreOpenSession(): void {
    const rec = get(openSessionRecord);
    if (rec && get(sessionStore).activeSession?.id !== rec.id) sessionStore.setActiveSessionFromSwitch(rec);
  }

  async function rowAction(label: string, run: () => Promise<void>): Promise<void> {
    errorMsg = null;
    try {
      await run();
    } catch (e) {
      console.error(`[SESSION-SWITCHER] ${label} failed:`, e);
      errorMsg = `Could not ${label} that session.`;
    } finally {
      restoreOpenSession();
    }
  }
  const hideRow = (id: string) => rowAction('hide', () => sessionStore.hideSession(id, storeScope(id)));
  const unhideRow = (id: string) => rowAction('unhide', () => sessionStore.unhideSession(id, storeScope(id)));
  const renameRow = (id: string, title: string) => {
    // The open record takes the new title only once the backend has saved it,
    // so a failed rename leaves the closed line on the saved name.
    return rowAction('rename', async () => {
      await sessionStore.renameSession(id, title, storeScope(id));
      openSessionRecord.update((r) => (r && r.id === id ? { ...r, title } : r));
    });
  };

  async function startNew(): Promise<void> {
    closePanel(false);
    errorMsg = null;
    try {
      const [all, connections, cats] = await Promise.all([
        api.getAgents(),
        api.listRuntimeConnections(),
        // Category colours are decoration: a failure here must not stop the window.
        api.listCategories().catch((e) => {
          console.error('[SESSION-SWITCHER] failed to load categories for New session:', e);
          return [] as CategoryWithColor[];
        }),
      ]);
      categories = cats;
      agents = all;
      pickerAgents = filterConnectedAgents(all, connections);
    } catch (e) {
      console.error('[SESSION-SWITCHER] failed to load agents for New session:', e);
      pickerAgents = [];
    }
    if (pickerAgents.length === 0) {
      errorMsg = 'No agent is available to start a session.';
      return;
    }
    sheetOpen = true;
  }

  async function confirmNew(agentId: string, crew: string[], projectId: string, title: string): Promise<void> {
    sheetOpen = false;
    try {
      await createSessionInGroup(projectId, agentId, crew, title);
    } catch (e) {
      console.error('[SESSION-SWITCHER] create failed:', e);
      errorMsg = 'Could not start a new session.';
    }
  }

  function openEditCrew() {
    if (!crewBtnEl || !captain || captainIsGateway) return;
    const rect = crewBtnEl.getBoundingClientRect();
    // The line sits at the bottom of the chat, so the popover opens above it.
    editCrewTop = Math.max(8, rect.top - 300);
    editCrewLeft = rect.left;
    editCrewOpen = true;
  }

  async function saveCrew(ids: string[]): Promise<void> {
    editCrewOpen = false;
    const rec = get(openSessionRecord);
    if (!rec) return;
    try {
      const updated = await sessionStore.updateSessionCrew(rec.id, ids, rec.project_id);
      if (get(openSessionRecord)?.id === updated.id) openSessionRecord.set(updated);
      if (get(sessionStore).activeSession?.id !== updated.id) sessionStore.setActiveSessionFromSwitch(updated);
    } catch (e) {
      console.error('[SESSION-SWITCHER] updateSessionCrew failed:', e);
      errorMsg = 'Could not change the crew.';
    }
  }

  // ─── Keyboard ────────────────────────────────────────────────────────────

  function onKeydown(e: KeyboardEvent) {
    if (!open || sheetOpen || editCrewOpen) return;
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return; // the rename box already took it
      e.stopPropagation();
      closePanel(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const cur = document.activeElement as HTMLElement | null;
    if (cur && cur.tagName === 'INPUT' && !cur.hasAttribute('data-ss-nav')) return; // the rename box
    if (cur?.closest('[role="menu"]')) return;
    if (!panelEl) return;
    const stops = Array.from(panelEl.querySelectorAll<HTMLElement>(NAV_SELECTOR));
    if (stops.length === 0) return;
    const at = cur ? stops.findIndex((s) => s === cur || s.contains(cur)) : -1;
    const next = at === -1 ? 0 : Math.min(stops.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
    e.preventDefault();
    stops[next].focus();
  }

  const OPEN_ROW_HIDE_REASON = 'This session is open. Switch to another session to hide it.';

  function retry() { void refreshSessionGroups(); }
</script>

<div class="session-switcher" data-testid="session-switcher" onkeydown={onKeydown} role="presentation">
  <div class="ss-line">
    <button
      bind:this={triggerEl}
      type="button"
      class="ss-trigger"
      data-testid="ss-trigger"
      aria-label={record ? `Switch session. Open: ${labelText}${isJobSession ? '. Job session' : ''}` : 'Switch session'}
      title={record ? labelText : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      onclick={togglePanel}
    >
      {#if captain}
        <span class="ss-ring" aria-hidden="true">{agentInitials(captain.name)}</span>
      {/if}
      <span class="ss-name">{nameText}</span>
      {#if groupText}<span class="ss-group">&middot; {groupText}</span>{/if}
      {#if isJobSession}
        <span class="ss-job-cue" data-testid="ss-job-cue" title="This is a job's own session, not one of your regular sessions">Job session</span>
      {/if}
      <svg class="ss-chev" class:ss-chev--open={open} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 14l5-5 5 5"/></svg>
    </button>

    {#if captain}
      {#if captainIsGateway}
        <span class="ss-own-crew" data-testid="ss-own-crew">own crew</span>
      {:else if crewAgents.length === 0}
        <button type="button" class="ss-crew ss-crew--add" bind:this={crewBtnEl} onclick={openEditCrew} data-testid="ss-crew-add-btn" aria-label="Add crew to this session">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          <span class="ss-crew-label">Crew</span>
        </button>
      {:else}
        <button type="button" class="ss-crew" bind:this={crewBtnEl} onclick={openEditCrew} title={cappedCrew.tooltipText} data-testid="ss-crew-btn" aria-label="Edit this session's crew">
          {#each cappedCrew.shown as member (member.id)}
            <span class="ss-av" aria-hidden="true">{agentInitials(member.name)}</span>
          {/each}
          {#if cappedCrew.overflowCount > 0}<span class="ss-av ss-av--more" aria-hidden="true">+{cappedCrew.overflowCount}</span>{/if}
        </button>
      {/if}
    {/if}

    <button type="button" class="ss-new ss-new--line" data-testid="ss-new-line" onclick={startNew}>+{" "}<span class="ss-new-text">New session</span></button>
  </div>

  {#if errorMsg}
    <p class="ss-error" role="alert">{errorMsg}</p>
  {/if}

  {#if open}
    <div class="ss-panel" bind:this={panelEl} role="dialog" aria-label="Sessions" data-testid="ss-panel">
      <div class="ss-head">
        <span class="ss-title">SESSIONS</span>
      </div>
      <input
        bind:this={searchEl}
        bind:value={query}
        type="search"
        class="ss-search"
        data-ss-nav
        aria-label="Search sessions"
        placeholder="Search sessions…"
      />

      {#if $sessionGroupsFailed}
        <div class="ss-failed" data-testid="ss-failed" role="status">
          <span>Could not refresh the session list.</span>
          <button type="button" class="ss-retry" data-ss-nav onclick={retry}>Try again</button>
        </div>
      {/if}

      <div class="ss-scroll">
        {#each shownGroups as g (g.projectId)}
          {@const name = groupName(g.projectId)}
          <div role="group" aria-label={name} class="ss-section">
            <button
              type="button"
              class="ss-group-head"
              data-ss-nav
              aria-expanded={isExpanded(g.projectId)}
              aria-label={`${name}, ${g.visible.length} ${g.visible.length === 1 ? 'session' : 'sessions'}`}
              onclick={() => toggleGroup(g.projectId)}
            >
              <span class="ss-dot" style="background:{groupColor(g.projectId)}" aria-hidden="true"></span>
              <span class="ss-group-name">{name}</span>
              <span class="ss-count">{g.visible.length}</span>
              <span class="ss-spacer"></span>
              <svg class="ss-group-chev" class:ss-group-chev--open={isExpanded(g.projectId)} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
            </button>

            {#if isExpanded(g.projectId)}
              {#each g.visible as item (item.id)}
                <div class="ss-row" role="presentation">
                  <SessionRow
                    session={asRow(item)}
                    allAgents={agents}
                    compact={true}
                    isLastVisible={item.id === openId || g.totalVisible === 1}
                    hideDisabledReason={item.id === openId ? OPEN_ROW_HIDE_REASON : undefined}
                    onSwitch={(s) => pick(s.id)}
                    onHide={hideRow}
                    onRename={renameRow}
                  />
                  {#if item.id === openId}
                    <p class="ss-open-note" data-testid="ss-open-note">Open now. Switch to another session to hide it.</p>
                  {/if}
                </div>
              {/each}

              {#if g.hidden.length > 0}
                {#if !searching}
                  <button
                    type="button"
                    class="ss-hidden-toggle"
                    data-ss-nav
                    aria-expanded={hiddenShown(g.projectId)}
                    onclick={() => { hiddenOpen = { ...hiddenOpen, [g.projectId]: !hiddenOpen[g.projectId] }; }}
                  >Hidden ({g.hidden.length})</button>
                {/if}
                {#if hiddenShown(g.projectId)}
                  {#each g.hidden as item (item.id)}
                    <div class="ss-row" role="presentation">
                      <SessionRow
                        session={asRow(item)}
                        allAgents={agents}
                        compact={true}
                        onSwitch={(s) => pick(s.id)}
                        onUnhide={unhideRow}
                        onRename={renameRow}
                      />
                    </div>
                  {/each}
                {/if}
              {/if}
            {/if}
          </div>
        {/each}

        {#if searching && shownGroups.length === 0}
          <p class="ss-empty">No sessions match "{query}"</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if sheetOpen}
    <NewSessionSheet
      agents={pickerAgents}
      projects={$projects}
      {categories}
      onConfirm={confirmNew}
      onCancel={() => { sheetOpen = false; }}
    />
  {/if}

  {#if editCrewOpen && captain}
    <EditCrewPopover
      {captain}
      crew={crewAgents}
      {crewPool}
      top={editCrewTop}
      left={editCrewLeft}
      onSave={saveCrew}
      onCancel={() => { editCrewOpen = false; }}
    />
  {/if}
</div>

<style>
  /* The switcher's parts are items of the composer's row (ChatPanel's
     `.composer-row`): the trigger, the crew chip, and "+ New session" sit
     between attach and Send. The list is positioned against the composer box
     (`.composer-box`, `position: relative`), so it opens above the whole box. */
  .session-switcher,
  .ss-line {
    display: contents;
  }
  .ss-trigger {
    /* The trigger does not shrink until the last level (see the shrink order
       below), so none of its parts can paint outside it. At that level it may
       shrink, but never below ~96px (80px once tightened), so it cannot
       collapse to a bare caret. */
    min-width: var(--ss-trigger-min, 96px);
    flex: 0 0 auto;
    height: 44px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: none;
    color: var(--fg-1, #f0ede8);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .ss-trigger:hover,
  .ss-trigger[aria-expanded='true'] {
    background: rgba(255, 255, 255, 0.04);
  }
  .ss-trigger:focus-visible,
  .ss-new:focus-visible,
  .ss-crew:focus-visible,
  .ss-group-head:focus-visible,
  .ss-hidden-toggle:focus-visible,
  .ss-retry:focus-visible,
  .ss-search:focus-visible {
    outline: 2px solid var(--accent, #00e4e4);
    outline-offset: 1px;
  }
  .ss-ring {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 1.5px solid #3dd6dc;
    background: rgba(255, 255, 255, 0.06);
    font-size: 10px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .ss-name {
    min-width: 3ch;
    /* The one cap on the name's width: past it the name truncates by itself,
       so a very long title cannot squeeze the other controls. */
    max-width: 32ch;
    flex: 0 0 auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* `.ss-section` is the panel's group wrapper. It is not `.ss-group`: the row's compaction rule below hides that name. */
  .ss-group,
  .ss-section {
    flex-shrink: 0;
    white-space: nowrap;
    font-size: 12px;
    color: var(--fg-3, #8b8b90);
  }
  .ss-job-cue {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--accent, #00e4e4);
    border: 1px solid rgba(0, 228, 228, 0.4);
    border-radius: 999px;
    padding: 1px 8px;
  }
  .ss-chev {
    flex-shrink: 0;
    color: #a0a0a0;
    transition: transform 0.12s ease;
  }
  .ss-chev--open { transform: rotate(180deg); }

  .ss-crew {
    flex-shrink: 0;
    height: 32px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    border-radius: 8px;
    border: 1px dashed rgba(255, 255, 255, 0.18);
    background: none;
    color: var(--fg-2, #a0a0a0);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .ss-crew:hover { color: var(--fg-1, #f0ede8); background: rgba(255, 255, 255, 0.04); }
  .ss-av {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #26262b;
    color: var(--fg-2, rgba(255, 255, 255, 0.7));
    font-size: 8px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .ss-av--more {
    background: transparent;
    border: 1px solid rgba(255, 255, 255, 0.15);
    width: auto;
    min-width: 18px;
    padding: 0 4px;
    border-radius: 9px;
  }
  .ss-own-crew {
    flex-shrink: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 12px;
    color: var(--fg-3, #8b8b90);
  }

  .ss-new {
    height: 44px;
    padding: 0 10px;
    border-radius: 10px;
    border: 0;
    background: none;
    color: #a0a0a0;
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
    flex: none;
    position: relative;
    cursor: pointer;
  }
  .ss-new:hover { color: var(--fg-1, #f0ede8); }

  /* Narrow composer. The row measures its own content (`fitComposerRow` in
     ChatPanel), parts inside each item included, and sets `data-compact` on
     it: a step applies only when the steps before it were not enough, never
     from a window or box width. The name leads the label and is the last
     thing to give way:
       1  the group is dropped
       2  "+ New session" gives way to a "+" (its text stays for screen readers)
       3  the crew chip compacts
       4  Send and Stop (in ChatPanel) drop to the icon alone
       5  the trigger tightens
       6  the captain ring and the job tag hide
       7  the name may truncate, down to its floor (the trigger's floor
          drops with it)
     Every rule keyed on `data-compact` is `:global`: Svelte drops a scoped
     rule for an attribute the template never writes. */
  :global(.composer-row:is([data-compact='1'], [data-compact='2'], [data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-group { display: none; }
  :global(.composer-row:is([data-compact='2'], [data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-new--line {
    width: 36px;
    padding: 0;
    font-size: 18px;
    line-height: 1;
  }
  :global(.composer-row:is([data-compact='2'], [data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-new--line .ss-new-text {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  :global(.composer-row:is([data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-crew { max-width: 44px; overflow: hidden; }
  :global(.composer-row:is([data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-crew .ss-crew-label { display: none; }
  :global(.composer-row:is([data-compact='3'], [data-compact='4'], [data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-own-crew { max-width: 3.5rem; }
  :global(.composer-row:is([data-compact='5'], [data-compact='6'], [data-compact='7'])) .ss-trigger { --ss-trigger-min: 80px; padding: 0 8px; gap: 6px; }
  :global(.composer-row:is([data-compact='6'], [data-compact='7'])) .ss-job-cue { display: none; }
  :global(.composer-row:is([data-compact='6'], [data-compact='7'])) .ss-ring { display: none; }
  :global(.composer-row[data-compact='7']) .ss-trigger { flex-shrink: 1; --ss-trigger-min: 64px; }
  :global(.composer-row[data-compact='7']) .ss-name { flex-shrink: 1; }

  .ss-error {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: calc(100% + 4px);
    margin: 0;
    font-size: 12px;
    color: #f0a0a0;
  }

  /* The list opens above the composer, inside the chat's width. */
  .ss-panel {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(100% + 4px);
    max-width: 420px;
    max-height: min(60vh, 520px);
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px;
    background: #16161c;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 14px;
    box-shadow: 0 18px 60px rgba(0, 0, 0, 0.6);
    z-index: 200;
  }
  .ss-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 6px 6px;
  }
  .ss-title {
    font-size: 11px;
    letter-spacing: 0.14em;
    color: #a0a0a0;
  }
  .ss-search {
    height: 40px;
    box-sizing: border-box;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(255, 255, 255, 0.04);
    color: var(--fg-1, #f0ede8);
    font: inherit;
    font-size: 13px;
    padding: 0 12px;
    margin-bottom: 6px;
    flex-shrink: 0;
  }
  .ss-failed {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    margin-bottom: 4px;
    border-radius: 8px;
    background: rgba(240, 160, 160, 0.08);
    color: #f0a0a0;
    font-size: 12px;
    flex-shrink: 0;
  }
  .ss-retry {
    background: none;
    border: 1px solid rgba(240, 160, 160, 0.5);
    color: inherit;
    border-radius: 6px;
    padding: 3px 8px;
    font: inherit;
    cursor: pointer;
  }
  .ss-scroll {
    overflow-y: auto;
    min-height: 0;
  }
  .ss-group-head {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 40px;
    padding: 0 8px;
    border: 0;
    background: none;
    color: #d8d5d0;
    font: inherit;
    cursor: pointer;
  }
  .ss-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .ss-group-name {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ss-count { font-size: 12px; color: #8b8b90; }
  .ss-spacer { flex: 1; }
  .ss-group-chev { color: #8b8b90; transition: transform 0.12s ease; flex-shrink: 0; }
  .ss-group-chev--open { transform: rotate(90deg); }
  .ss-hidden-toggle {
    display: block;
    margin: 2px 0 2px 24px;
    padding: 4px 6px;
    border: 0;
    background: none;
    color: #8b8b90;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .ss-open-note {
    margin: 0 0 4px 22px;
    font-size: 11px;
    color: #8b8b90;
  }
  .ss-empty {
    margin: 8px;
    font-size: 12px;
    color: #8b8b90;
  }
</style>
