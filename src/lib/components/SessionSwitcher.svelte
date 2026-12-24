<script lang="ts">
  /**
   * SessionSwitcher.svelte: #905 piece 905b (part of #799), spec
   * `docs/spec/home-views.md` §42.8 (ADR-0072).
   *
   * The one session switcher, in the chat's band (ChatHeader, #1215). Closed,
   * it is the band's own parts: the picker (the open session's name), a Job
   * tag on a job's session, Crew, and New session (not on a job's session).
   * The band draws the place, so nothing here repeats it. Open, it is a list of
   * the current place's sessions and then Home's (on Home, Home's, then those of
   * the project on the Desk, or a "New session in <project>" row when it has none; #1215, #1255),
   * with search, a Hidden list per group, each row's "..." menu (Rename and
   * Hide, or Unhide in a Hidden list), and "New session in <place>" last. The
   * sessions of the Jobs page's Active jobs are one group, "Jobs", under them,
   * closed until opened (#1254). No
   * move between groups, no delete. The current place is the open session's
   * own, never the page on the Desk. The Desk only adds that second project on Home.
   *
   * The closed picker reads `openSessionRecord`, never the list. The list comes
   * from `sessionGroups` (#903), through `groupsForPlace`. The store is subscribed only while the list
   * is open, so a closed switcher costs no backend call.
   *
   * Picking a row sends `switch_session`, clears `jobSessionBackTarget`, then
   * hands the session to `openSessionInChat` (#904): one open path. A job's
   * session (in the Jobs group, with no menu) is a visit, so it sets the back target
   * instead. New session opens the New session window on the current place; the
   * window stays open if the chat moves, and the list and crew box close. What it
   * returns (the chosen group and the optional Name) goes through
   * `createSessionInGroup` (#906).
   *
   * Hide is disabled on the open row and on a group's only visible session.
   * `SessionRow` owns the disabled item's tooltip and takes the reason from
   * here; a note under the open row says the same.
   */
  import { onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import SessionRow from '$lib/components/SessionRow.svelte';
  import NewSessionSheet from '$lib/components/NewSessionSheet.svelte';
  import EditCrewPopover from '$lib/components/EditCrewPopover.svelte';
  import {
    sessionGroups,
    sessionGroupsFailed,
    sessionGroupsLoaded,
    refreshSessionGroups,
    HOME_PROJECT_ID,
    groupsForPlace,
    placeOf,
    splitJobSessions,
    type SessionGroup,
  } from '$lib/stores/sessionGroups';
  import { jobs, refreshJobs, type JobsState } from '$lib/stores/jobs';
  import { partitionScheduledJobs } from '$lib/scheduledPanel';
  import { canvasState } from '$lib/stores/canvas';
  import { deskProjectForStamp } from '$lib/utils/deskStamp';
  import { isOfferedProject } from '$lib/utils/sessionGroupOptions';
  import { openSessionRecord } from '$lib/stores/openSessionRecord';
  import { sessionStore, getSessionDisplayTitle } from '$lib/stores/sessionStore';
  import { projects, jobSessionBackTarget } from '$lib/stores/app';
  import * as api from '$lib/api';
  import { openSessionInChat } from '$lib/services/openInChat';
  import { createSessionInGroup } from '$lib/services/createSessionInGroup';
  import { isJobSessionOrigin, recordJobSessionEntry } from '$lib/services/jobSessionBack';
  import { capCrewChips, filterConnectedAgents, parseCrewAgentIds } from '$lib/utils/agentDisplay';
  import { matchesSearchQuery } from '$lib/utils/searchMatch';
  import type { Agent, CategoryWithColor, Session, SessionListItem } from '$lib/types';

  interface Props {
    /** A project's dot colour, from the band (its category's). Undefined draws the uncategorized grey. */
    placeColor?: (projectId: string) => string | undefined;
  }
  let { placeColor }: Props = $props();

  /** What the arrow keys step through: the search box, group heads, and rows. */
  const NAV_SELECTOR = '[data-ss-nav], .session-row';

  // ─── State ───────────────────────────────────────────────────────────────

  let open = $state(false);
  let query = $state('');
  let groupList = $state<SessionGroup[]>([]);
  let expandedByUser = $state<Record<string, boolean>>({});
  let hiddenOpen = $state<Record<string, boolean>>({});
  let jobsOpenByUser = $state(false);
  let jobsState = $state<JobsState | null>(null);
  let agents = $state<Agent[]>([]);
  let errorMsg = $state<string | null>(null);
  let busy = false;

  let triggerEl: HTMLButtonElement | null = $state(null);
  let panelEl: HTMLElement | null = $state(null);
  let searchEl: HTMLInputElement | null = $state(null);
  let crewBtnEl: HTMLButtonElement | null = $state(null);

  let sheetOpen = $state(false);
  let sheetProjectId = $state(HOME_PROJECT_ID);
  /** #1255: the Desk project whose own row opened the New session window, else null. */
  let sheetRowProject: string | null = null;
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
  const crewNames = $derived(capCrewChips(crewAgents).tooltipText);

  /** Home for the home and recovered scopes, otherwise the project's own name. */
  function groupName(projectId: string): string {
    if (placeOf(projectId) === HOME_PROJECT_ID) return 'Home';
    return $projects.find((p) => p.id === projectId)?.name ?? '';
  }
  /** The open session's group. A recovered session belongs to Home. */
  const openGroupId = $derived(placeOf(record?.project_id));
  const openGroupName = $derived(groupName(openGroupId));
  const nameText = $derived(record ? openTitle : 'Choose a session');
  /** The accessible name carries the place too: on a narrow chat the band shows it only as a dot. */
  const labelText = $derived(openGroupName ? `${nameText} \u00b7 ${openGroupName}` : nameText);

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
  // #1254: the same store as the menu's count and the Jobs page.
  $effect(() => {
    if (!open) return;
    return untrack(() => jobs.subscribe((s) => { jobsState = s; }));
  });

  // #1215: the chat moved. The list and the crew box were the old session's; the New session window stays.
  $effect(() => {
    void openId;
    untrack(() => {
      closePanel(false);
      editCrewOpen = false;
    });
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
  /** #1255: the project on the Desk, when the chat is Home's. */
  const beside = $derived.by(() => {
    const id = openGroupId === HOME_PROJECT_ID ? deskProjectForStamp($canvasState) : null;
    return $projects.some((p) => p.id === id && isOfferedProject(p)) ? id : null;
  });
  const activeJobIds = $derived(new Set(partitionScheduledJobs(jobsState?.rows ?? []).active.map((r) => r.session_id)));
  const split = $derived(splitJobSessions(groupsForPlace(groupList, openGroupId, beside), activeJobIds, openId));
  const titleMatches = (s: SessionListItem) => matchesSearchQuery(getSessionDisplayTitle(s), query);
  const shownGroups = $derived(
    split.groups
      .map((g) => ({
        projectId: g.projectId,
        visible: g.visible.filter(titleMatches),
        hidden: g.hidden.filter(titleMatches),
        lastVisible: g.visible.length === 1,
      }))
      .filter((g) => {
        if (searching) return g.visible.length > 0 || g.hidden.length > 0;
        return g.projectId === HOME_PROJECT_ID || g.visible.length > 0 || g.hidden.length > 0;
      }),
  );
  /** #1255: that project, once the list is read and has no session of it, shown or hidden. */
  const newBeside = $derived(
    !searching && $sessionGroupsLoaded
      ? (split.groups.find((g) => g.projectId === beside && g.visible.length === 0 && g.hidden.length === 0)?.projectId ?? null)
      : null,
  );
  const shownJobs = $derived(split.jobs.filter(titleMatches));
  const jobsExpanded = $derived(searching || jobsOpenByUser);

  function isExpanded(projectId: string): boolean {
    if (searching) return true;
    return expandedByUser[projectId] ?? (projectId === HOME_PROJECT_ID || projectId === openGroupId || projectId === beside);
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
      const from = openId;
      const target = await api.switchSession(id);
      if (isJobSessionOrigin(target.origin)) recordJobSessionEntry(from, id);
      else jobSessionBackTarget.set(null);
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

  async function startNew(projectId: string, fromRow = false): Promise<void> {
    closePanel(false);
    sheetProjectId = projectId;
    sheetRowProject = fromRow ? projectId : null;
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
      await createSessionInGroup(projectId, agentId, crew, title, { keepDesk: projectId === sheetRowProject });
    } catch (e) {
      console.error('[SESSION-SWITCHER] create failed:', e);
      errorMsg = 'Could not start a new session.';
    }
  }

  function openEditCrew() {
    if (!crewBtnEl || !captain || captainIsGateway) return;
    editCrewTop = (crewBtnEl.closest('.chat-band') ?? crewBtnEl).getBoundingClientRect().bottom;
    editCrewLeft = crewBtnEl.getBoundingClientRect().left;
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

  function retry() {
    void refreshSessionGroups();
    void refreshJobs();
  }
</script>

{#snippet crewGlyph()}
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="3"/><path d="M3.5 19a5.5 5.5 0 0111 0"/><circle cx="17" cy="10" r="2.3"/><path d="M16 15.2a4.5 4.5 0 015 3.8"/></svg>
{/snippet}

<div class="session-switcher" data-testid="session-switcher" onkeydown={onKeydown} role="presentation">
  <button
    bind:this={triggerEl}
    type="button"
    class="desk-btn ss-trigger"
    data-testid="ss-trigger"
    aria-label={record ? `Switch session. Open: ${labelText}${isJobSession ? '. Job session' : ''}` : 'Switch session'}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={togglePanel}
  >
    <span class="ss-name">{nameText}</span>
    <svg class="ss-chev" class:ss-chev--open={open} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>
  </button>
  {#if isJobSession}
    <span class="ss-job-cue" data-testid="ss-job-cue" title="This is a job's own session, not one of your regular sessions">Job</span>
  {/if}

  <div class="ss-actions">
    {#if captain}
      {#if captainIsGateway}
        <span class="ss-own-crew" data-testid="ss-own-crew">own crew</span>
      {:else if crewAgents.length === 0}
        <button type="button" class="desk-btn btn--outline ss-crew" bind:this={crewBtnEl} onclick={openEditCrew} title="Add crew" data-testid="ss-crew-add-btn" aria-label="Add crew to this session">
          {@render crewGlyph()}<span class="ss-word">Crew</span>
        </button>
      {:else}
        <button type="button" class="desk-btn btn--outline ss-crew" bind:this={crewBtnEl} onclick={openEditCrew} title={crewNames} data-testid="ss-crew-btn" aria-label={`Edit this session's crew (${crewAgents.length})`}>
          {@render crewGlyph()}<span class="ss-word">Crew</span><span class="ss-crew-count">{crewAgents.length}</span>
        </button>
      {/if}
    {/if}
    {#if !isJobSession}
      <button type="button" class="desk-btn btn--primary ss-new" title="New session" data-testid="ss-new-line" onclick={() => startNew(openGroupId)}>
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M7 2V12M2 7H12"/></svg><span class="ss-word">New session</span>
      </button>
    {/if}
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

      {#if $sessionGroupsFailed || jobsState?.loadFailed}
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
              <span class="ss-dot" class:ss-dot--home={g.projectId === HOME_PROJECT_ID} style:background-color={placeColor?.(g.projectId)} aria-hidden="true"></span>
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
                    isLastVisible={item.id === openId || g.lastVisible}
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

        {#if newBeside}
          <button type="button" class="ss-new-here ss-new-beside" data-ss-nav data-testid="ss-new-beside" onclick={() => startNew(newBeside, true)}>New session in {groupName(newBeside)}</button>
        {/if}

        {#if shownJobs.length > 0}
          <div role="group" aria-label="Jobs" class="ss-section">
            <button
              type="button"
              class="ss-group-head"
              data-ss-nav
              aria-expanded={jobsExpanded}
              aria-label={`Jobs, ${shownJobs.length} ${shownJobs.length === 1 ? 'session' : 'sessions'}`}
              onclick={() => { if (!searching) jobsOpenByUser = !jobsExpanded; }}
            >
              <span class="ss-dot" aria-hidden="true"></span>
              <span class="ss-group-name">Jobs</span>
              <span class="ss-count">{shownJobs.length}</span>
              <span class="ss-spacer"></span>
              <svg class="ss-group-chev" class:ss-group-chev--open={jobsExpanded} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
            </button>
            {#if jobsExpanded}
              {#each shownJobs as item (item.id)}
                <div class="ss-row" role="presentation">
                  <SessionRow session={asRow(item)} allAgents={agents} compact={true} isJob={true} onSwitch={(s) => pick(s.id)} />
                </div>
              {/each}
            {/if}
          </div>
        {/if}

        {#if searching && shownGroups.length === 0 && shownJobs.length === 0}
          <p class="ss-empty">No sessions match "{query}"</p>
        {/if}
      </div>
      <button type="button" class="ss-new-here" data-ss-nav data-testid="ss-new-here" onclick={() => startNew(openGroupId)}>New session in {openGroupName}</button>
    </div>
  {/if}

  {#if sheetOpen}
    <NewSessionSheet
      agents={pickerAgents}
      projects={$projects}
      initialProjectId={sheetProjectId}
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
  /* #1215 band: start */
  /* The switcher's closed parts are items of the chat's band (ChatHeader), and what it opens is placed
     against the band. Every number here is a token; the shrink order is in chatBandFit.ts. */
  .session-switcher {
    display: contents;
  }
  .ss-trigger {
    flex: none;
    gap: var(--chat-band-session-gap);
    padding: 0 var(--chat-band-session-pad-x);
    border-color: var(--border);
    background: transparent;
    color: var(--fg-1);
  }
  .ss-trigger:hover,
  .ss-trigger[aria-expanded='true'] {
    background: var(--overlay-hover);
  }
  .ss-trigger[aria-expanded='true'] {
    border-color: var(--accent-light-border);
  }
  .ss-name {
    min-width: 0;
    /* The one cap on the name's width: past it the name truncates by itself. */
    max-width: 32ch;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: var(--chat-band-line-height);
  }
  .ss-chev {
    flex: none;
    color: var(--fg-2);
    transition: transform var(--dur-fast) var(--ease);
  }
  .ss-chev--open { transform: rotate(180deg); }
  .ss-job-cue {
    flex: none;
    font-size: var(--jobs-font-pill);
    letter-spacing: var(--chat-band-tag-spacing);
    text-transform: uppercase;
    color: var(--accent);
    border: 1px solid var(--accent-light-border);
    border-radius: var(--radius-pill);
    padding: var(--jobs-pill-pad);
  }
  .ss-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--desk-band-gap);
    margin-left: auto;
  }
  .ss-crew,
  .ss-new {
    position: relative;
  }
  .ss-own-crew {
    white-space: nowrap;
    font-size: var(--due-font-meta);
    color: var(--fg-2);
  }

  /* Level 1: Crew and New session are icons. Their words are clipped, not removed, for screen readers, and the
     number of crew sits in its button's corner. `:global` on the band: Svelte drops a scoped rule for an
     attribute the template never writes. */
  :global(.chat-band:is([data-compact='1'], [data-compact='2'], [data-compact='3'], [data-compact='4'])) .ss-crew,
  :global(.chat-band:is([data-compact='1'], [data-compact='2'], [data-compact='3'], [data-compact='4'])) .ss-new { width: var(--desk-control-h); padding: 0; }
  :global(.chat-band:is([data-compact='1'], [data-compact='2'], [data-compact='3'], [data-compact='4'])) .ss-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  :global(.chat-band:is([data-compact='1'], [data-compact='2'], [data-compact='3'], [data-compact='4'])) .ss-crew-count { position: absolute; top: var(--chat-band-count-inset); right: var(--chat-band-count-inset); font-size: var(--chat-band-count-font); }
  /* Level 2: the session name may shorten, down to the picker's floor. At level 3 the place's name may too. */
  :global(.chat-band:is([data-compact='2'], [data-compact='3'], [data-compact='4'])) .ss-trigger { flex: 0 2 auto; min-width: var(--chat-band-session-min); }
  /* Level 4, and a job's session at every width: the place is its dot, so the session name leads. */
  :global(.chat-band[data-compact='4']) .ss-actions { gap: var(--chat-band-gap-tight); }
  :global(.chat-band[data-compact='4']) .ss-trigger { min-width: var(--chat-band-session-min-last); }
  :global(.chat-band[data-compact='4']) .ss-name,
  :global(.chat-band--lead) .ss-name { font-size: var(--chat-band-name-size); font-weight: var(--chat-band-name-weight); }

  .ss-error {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + var(--chat-band-drop));
    z-index: 2;
    margin: 0;
    padding: var(--due-row-pad-y) var(--chat-band-pad-x);
    border-radius: var(--radius-md);
    background: var(--surface-2);
    font-size: var(--due-font-meta);
    color: var(--error-color);
  }
  /* #1215 band: end */
  .ss-trigger:focus-visible,
  .ss-new:focus-visible,
  .ss-crew:focus-visible,
  .ss-group-head:focus-visible,
  .ss-hidden-toggle:focus-visible,
  .ss-new-here:focus-visible,
  .ss-retry:focus-visible,
  .ss-search:focus-visible {
    outline: 2px solid var(--accent, #00e4e4);
    outline-offset: 1px;
  }
  .ss-section {
    flex-shrink: 0;
    white-space: nowrap;
    font-size: 12px;
    color: var(--fg-3, #8b8b90);
  }

  /* The list opens under the band, inside the chat's width. */
  .ss-panel {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + var(--chat-band-drop));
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
    background: var(--fg-4);
  }
  .ss-dot--home { background: var(--place-home-dot); }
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
  /* The list's last row, under the scroll box: the place's name may be long, so it is cut. */
  .ss-new-here {
    flex: none;
    margin-top: var(--due-row-pad-y);
    padding: var(--due-row-pad-y) var(--chat-band-session-pad-x);
    border: 0;
    border-top: 1px solid var(--border);
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--due-font-meta);
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .ss-new-here:hover { background: var(--overlay-hover); }
  /* #1255: the Desk project's row sits where its group would, in the scroll box. */
  .ss-new-beside { display: block; width: 100%; }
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
