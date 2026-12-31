<!--
  ConnectionDetail.svelte — Settings › Connections tab, one connection
  (§41.2, §41.6, §41.8, ADR-0071, build PR 2, #553)

  Design screens 3 (connected, tools + activity), 4 (needs_reauth, "Re-
  enter the key"), 5 (error, "Pane couldn't reach X"), 6 (connected, empty
  tools/activity), plus the Edit-address (14) and Disconnect (15) dialogs
  (`connections-design.html`, build PR 2, api_key connections).

  Build PR 3 piece 7, screen 9 (`signin-design.html`, #553): an oauth
  connection's Disconnect confirmation is the SAME `ConfirmDialog` screen
  15 already drives from this same button, branched only on
  `detail.summary.auth_type` for the one paragraph of body copy that
  differs — screen 9's own text names the best-effort RFC 7009
  revocation step (`connection_delete`/`connection_delete_impl`,
  `revoke_tokens_best_effort`, ruling 16) that an api_key connection
  never has. That revocation never errors and is never retried from
  here (ruling 16: a non-2xx reply, a connection failure, or no pinned
  OAuth metadata are all logged and swallowed; ruling 6: no
  `connection_usage_log` row for it) — this dialog's copy accordingly
  never implies a retry step, only describes what Disconnect does.

  Needs_reauth/error (screens 4-5): the design shows ONLY the header +
  switch + banner for these two states, no Tools/Recent-activity section
  below — a genuine tension with ruling 18's text ("the stored tools stay
  listed and their labels and switches stay editable"), flagged as a
  numbered question in the PR body. Resolution shipped here: ruling 18 is
  read as a DATA-layer guarantee (`connection_set_tool_labels`/
  `connection_set_tool_enabled` never gate on `status` — confirmed, they
  don't), not a mandate that this specific Settings screen must render
  the tools editor while the connection is broken; the two design
  screenshots are matched literally. Tools/labels are never deleted and
  stay editable the moment the connection is `Test`ed back to `connected`.

  Screen 4's "Re-enter key" button has no design screen of its own (see
  `connection_rebind_key`'s doc comment in `mcp_connections.rs` for the
  gap this fills) — reuses the Add-connection key-entry step's visual
  shape, retitled, as the least invented option; not one of the 16 named
  baselines.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import {
    connectionDetail,
    connectionTest,
    connectionSetEnabled,
    connectionSetJobsMayAct,
    connectionRename,
    connectionCheckAddressOrigin,
    connectionEditAddress,
    connectionDelete,
    connectionMarkToolsReviewed,
    connectionSetToolLabels,
    connectionSetToolEnabled,
    connectionRebindKey,
    connectionReauthOauth,
  } from '$lib/api';
  import type { ConnectionDetail as ConnectionDetailType, ConnectionToolRow } from '$lib/types';
  import { connectionBadge, lastUsedPhrase, formatDate, activityTimeLabel, filterTools, readableToolName, shownRawToolName, toolNameWithRaw, labelWord, loosensLabel, TOOL_LABELS, quickFilterCounts, oauthMetaLine, oauthNeedsReauthBannerBody, toolListUnreadableBannerTitle, savedSignInUnreadable, type QuickFilter } from '$lib/connectionsHelpers';
  import ConfirmDialog from './ConfirmDialog.svelte';

  interface Props {
    connectionId: string;
    onBack: () => void;
  }
  let { connectionId, onBack }: Props = $props();

  let detail = $state<ConnectionDetailType | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let testing = $state(false);
  let togglingEnabled = $state(false);
  let togglingJobs = $state(false);
  let jobsError = $state('');
  let markingReviewed = $state(false);

  // Tools filter (ruling 19) and "Showing N of M" pagination.
  let toolQuery = $state('');
  let toolFilter = $state<QuickFilter>('all');
  let showAllTools = $state(false);

  // Relabel many (#1220): the ticked tools, by `pane_name`, and the label
  // waiting for the user's OK in the confirm dialog.
  let ticked = $state<string[]>([]);
  let labelToConfirm = $state<string | null>(null);
  let savingLabels = $state(false);
  let labelError = $state('');

  // Rename dialog (ruling 10) — no numbered design screen; follows
  // SecretsPanel.svelte's own Rename dialog shape for consistency.
  let showRename = $state(false);
  let renameName = $state('');
  let renameError = $state<string | null>(null);
  let renameSaving = $state(false);
  let renameInput: HTMLInputElement | null = $state(null);

  // Edit address dialog (screen 14, ruling 20).
  let showEditAddress = $state(false);
  let editAddressValue = $state('');
  let editAddressSameOrigin = $state(true);
  let editAddressError = $state<string | null>(null);
  let editAddressFormError = $state<string | null>(null);
  let editAddressSaving = $state(false);

  // Disconnect confirm (screen 15, ruling 20 — ConfirmDialog, #DC2626).
  let showDisconnect = $state(false);
  let disconnecting = $state(false);
  let disconnectError = $state<string | null>(null);

  // Re-enter key (screen 4's button; no numbered screen of its own).
  let showReenterKey = $state(false);
  let reenterKeyValue = $state('');
  let reenterKeyShowValue = $state(false);
  let reenterKeyError = $state<string | null>(null);
  let reenterKeySaving = $state(false);

  // Sign in again (screen 2's button, oauth connections only). No design
  // screen specifies a waiting/cancel dialog for this flow (unlike the
  // Add-connection flow's own screens 4-6) — the button disables and
  // relabels itself for the one `await`, matching the existing `testing`
  // pattern above, and a failure surfaces inline on this same banner
  // rather than inventing a second dialog.
  let reauthing = $state(false);
  let reauthError = $state<string | null>(null);

  $effect(() => {
    void load();
  });

  async function load() {
    loading = true;
    loadError = '';
    try {
      detail = await connectionDetail(connectionId);
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
      console.error('[ConnectionDetail] load failed:', e);
    } finally {
      loading = false;
    }
  }

  async function runTest() {
    if (testing) return;
    testing = true;
    try {
      await connectionTest(connectionId);
      await load();
    } catch (e) {
      console.error('[ConnectionDetail] connectionTest failed:', e);
      // §41.5 (#817): show the status and reason a failed Test stored.
      await load();
    } finally {
      testing = false;
    }
  }

  async function runReauth() {
    if (reauthing) return;
    reauthing = true;
    reauthError = null;
    try {
      await connectionReauthOauth(connectionId);
      await load();
    } catch (e) {
      reauthError = e instanceof Error ? e.message : String(e);
      console.error('[ConnectionDetail] connectionReauthOauth failed:', e);
      // §41.5 v21 (#811): a failed re-sign-in may have stored a new status
      // and reason, so show those, not what was loaded before.
      await load();
    } finally {
      reauthing = false;
    }
  }

  async function toggleEnabled() {
    if (!detail || togglingEnabled) return;
    togglingEnabled = true;
    const next = !detail.summary.enabled;
    try {
      await connectionSetEnabled(connectionId, next);
      await load();
    } catch (e) {
      console.error('[ConnectionDetail] connectionSetEnabled failed:', e);
    } finally {
      togglingEnabled = false;
    }
  }

  // §41.8 (build PR 4b): "Background jobs may act here". Off by default; a
  // failed call leaves the switch where it was and says so inline.
  async function toggleJobsMayAct() {
    if (!detail || togglingJobs) return;
    togglingJobs = true;
    jobsError = '';
    const next = !detail.summary.jobs_may_act;
    try {
      await connectionSetJobsMayAct(connectionId, next);
      await load();
    } catch (e) {
      console.error('[ConnectionDetail] connectionSetJobsMayAct failed:', e);
      jobsError = `Couldn't change this setting. ${typeof e === 'string' ? e : (e as Error)?.message ?? ''}`.trim();
    } finally {
      togglingJobs = false;
    }
  }

  async function markReviewed() {
    if (markingReviewed) return;
    markingReviewed = true;
    try {
      await connectionMarkToolsReviewed(connectionId);
      if (toolFilter === 'changed') toolFilter = 'all';
      await load();
    } catch (e) {
      console.error('[ConnectionDetail] connectionMarkToolsReviewed failed:', e);
    } finally {
      markingReviewed = false;
    }
  }

  // #838: the banner link opens the Changed filter and brings the list into view.
  function showChangedTools() {
    toolFilter = 'changed';
    toolQuery = '';
    showAllTools = true;
    document.querySelector('[data-testid="tools-list"]')?.scrollIntoView({ block: 'nearest' });
  }

  // ── Rename ───────────────────────────────────────────────────────────
  function openRename() {
    if (!detail) return;
    renameName = detail.summary.name;
    renameError = null;
    renameSaving = false;
    showRename = true;
    void tick().then(() => renameInput?.focus());
  }

  function closeRename() {
    showRename = false;
    renameError = null;
  }

  async function submitRename() {
    if (renameSaving) return;
    const trimmed = renameName.trim();
    if (trimmed.length === 0) {
      renameError = 'A connection needs a name.';
      return;
    }
    renameSaving = true;
    renameError = null;
    try {
      await connectionRename(connectionId, trimmed);
      await load();
      closeRename();
    } catch (e) {
      renameError = e instanceof Error ? e.message : String(e);
    } finally {
      renameSaving = false;
    }
  }

  // ── Edit address (screen 14) ────────────────────────────────────────
  function openEditAddress() {
    if (!detail) return;
    editAddressValue = detail.summary.url;
    editAddressSameOrigin = true;
    editAddressError = null;
    editAddressFormError = null;
    editAddressSaving = false;
    showEditAddress = true;
  }

  function closeEditAddress() {
    showEditAddress = false;
  }

  async function onEditAddressInput() {
    editAddressError = null;
    if (editAddressValue.trim().length === 0) return;
    try {
      const result = await connectionCheckAddressOrigin(connectionId, editAddressValue.trim());
      editAddressSameOrigin = result.same_origin;
    } catch (e) {
      // Address isn't valid yet (mid-typing, or genuinely invalid) —
      // shown on submit, not on every keystroke, same as AddConnectionFlow.
      editAddressSameOrigin = true;
    }
  }

  async function submitEditAddress() {
    if (editAddressSaving) return;
    editAddressSaving = true;
    editAddressError = null;
    editAddressFormError = null;
    try {
      await connectionEditAddress(connectionId, editAddressValue.trim());
      await load();
      closeEditAddress();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      editAddressError = message;
    } finally {
      editAddressSaving = false;
    }
  }

  // ── Disconnect (screen 15) ──────────────────────────────────────────
  function openDisconnect() {
    disconnectError = null;
    disconnecting = false;
    showDisconnect = true;
  }

  async function confirmDisconnect() {
    if (disconnecting) return;
    disconnecting = true;
    disconnectError = null;
    try {
      await connectionDelete(connectionId);
      showDisconnect = false;
      onBack();
    } catch (e) {
      disconnectError = e instanceof Error ? e.message : String(e);
    } finally {
      disconnecting = false;
    }
  }

  // ── Re-enter key (screen 4's button) ────────────────────────────────
  function openReenterKey() {
    reenterKeyValue = '';
    reenterKeyShowValue = false;
    reenterKeyError = null;
    reenterKeySaving = false;
    showReenterKey = true;
  }

  async function submitReenterKey() {
    if (reenterKeySaving) return;
    if (reenterKeyValue.trim().length < 8) {
      reenterKeyError = 'A key must be at least 8 characters.';
      return;
    }
    reenterKeySaving = true;
    reenterKeyError = null;
    try {
      await connectionRebindKey(connectionId, reenterKeyValue.trim());
      await load();
      showReenterKey = false;
    } catch (e) {
      reenterKeyError = e instanceof Error ? e.message : String(e);
    } finally {
      reenterKeySaving = false;
    }
  }

  // ── Tool label/enabled (ruling 18: always editable) ────────────────
  /** Writes one label to the named tools, all or none. On a failure the page
   *  says so and nothing has changed. */
  async function saveLabels(paneNames: string[], label: string): Promise<boolean> {
    if (savingLabels) return false;
    savingLabels = true;
    labelError = '';
    try {
      await connectionSetToolLabels(connectionId, paneNames, label);
      await load();
      return true;
    } catch (e) {
      console.error('[ConnectionDetail] connectionSetToolLabels failed:', e);
      labelError = `Couldn't change the label. ${e instanceof Error ? e.message : String(e)}`;
      // The row that was changed can be far below the line that says why.
      void tick().then(() => document.querySelector('[data-testid="tool-label-error"]')?.scrollIntoView?.({ block: 'nearest' }));
      return false;
    } finally {
      savingLabels = false;
    }
  }

  async function onLabelChange(tool: ConnectionToolRow, select: HTMLSelectElement) {
    if (!(await saveLabels([tool.pane_name], select.value))) select.value = tool.label;
  }

  function toggleTick(paneName: string) {
    ticked = ticked.includes(paneName) ? ticked.filter((n) => n !== paneName) : [...ticked, paneName];
  }

  /** Stricter applies at once. Any looser one asks first (#1220): Pane never
   *  makes a tool less strict without the user seeing its name. */
  function setTickedLabel(label: string) {
    if (tickedTools.some((t) => loosensLabel(t, label))) labelToConfirm = label;
    else void applyTickedLabel(label);
  }

  function loosenMessage(label: string, others: number): string {
    const effect =
      label === 'reads'
        ? 'Background jobs can always use a tool labelled Reads, and so can a chat that has read outside content.'
        : 'Background jobs can use a tool labelled Acts when "Background jobs may act here" is on.';
    if (others === 0) return effect;
    return `${effect} The other ${others === 1 ? 'selected tool gets' : `${others} selected tools get`} this label too.`;
  }

  async function applyTickedLabel(label: string) {
    if (savingLabels) return;
    const names = tickedTools.map((t) => t.pane_name);
    labelToConfirm = null;
    ticked = [];
    await saveLabels(names, label);
  }

  async function onToolEnabledToggle(tool: ConnectionToolRow) {
    try {
      await connectionSetToolEnabled(connectionId, tool.pane_name, !tool.enabled);
      await load();
    } catch (e) {
      console.error('[ConnectionDetail] connectionSetToolEnabled failed:', e);
    }
  }

  function labelColor(label: string): string {
    if (label === 'acts') return '#fcd34d';
    if (label === 'deletes') return '#fca5a5';
    return '#c9c9d2';
  }

  /** #1220: what the service says about this tool, only when Pane knows it
   *  and it differs from the label in use. */
  function serviceSays(tool: ConnectionToolRow): string | null {
    if (!tool.service_label || tool.service_label === tool.label) return null;
    return labelWord(tool.service_label);
  }

  function dialogKeydown(onEnter: () => void, onEscape: () => void) {
    return (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onEnter();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onEscape();
      }
    };
  }

  const filteredTools = $derived(detail ? filterTools(detail.tools, toolQuery, toolFilter) : []);
  const visibleTools = $derived(showAllTools ? filteredTools : filteredTools.slice(0, 6));
  // Only a tool that is ticked AND on screen is ever relabelled, whatever a
  // reload did to the list.
  const tickedTools = $derived(visibleTools.filter((t) => ticked.includes(t.pane_name)));
  const allShownTicked = $derived(visibleTools.length > 0 && tickedTools.length === visibleTools.length);
  const loosenedTools = $derived.by(() => {
    const label = labelToConfirm;
    return label === null ? [] : tickedTools.filter((t) => loosensLabel(t, label));
  });
  const toolsByPaneName = $derived(new Map(detail?.tools.map((t) => [t.pane_name, t])));

  // A tick never outlives the rows it was made on (#1220).
  $effect(() => {
    void toolQuery;
    void toolFilter;
    ticked = [];
  });

  const counts = $derived(detail ? quickFilterCounts(detail.tools) : null);
  const showBanner = $derived(detail ? detail.summary.status === 'needs_reauth' || detail.summary.status === 'error' : false);

  // Design screen 9 (`signin-design.html`, build PR 3 piece 7, #553) vs
  // screen 15 (`connections-design.html`, build PR 2) — same dialog,
  // branched only on auth_type for this one paragraph (see this file's
  // header comment).
  const disconnectMessage = $derived(
    detail && detail.summary.auth_type === 'oauth'
      ? `Agents lose ${detail.summary.name}'s tools right away. Pane asks ${detail.summary.name} to cancel the sign-in, removes it from your system keychain, and deletes your tool choices and activity history for this connection. This can't be undone.`
      : "Agents lose this connection's tools right away. The key is removed from your system keychain, and your tool choices and activity history for this connection are deleted. This can't be undone.",
  );
</script>

<div class="connection-detail" data-testid="connection-detail">
  <button type="button" class="back-link" onclick={onBack} data-testid="back-to-connections">
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"></path></svg>
    All connections
  </button>

  {#if loading}
    <div class="loading-state">Loading…</div>
  {:else if loadError}
    <div class="load-error" role="alert">Couldn't load this connection: {loadError}</div>
  {:else if detail}
    {@const badge = connectionBadge(detail.summary)}
    <div class="header-row">
      <div class="header-text">
        <div class="title-row">
          <h1 class="conn-title">{detail.summary.name}</h1>
          <span class="badge" style:background={badge.bg} style:border-color={badge.border} style:color={badge.color}>{badge.text}</span>
        </div>
        <div class="conn-url">{detail.summary.url}</div>
        <div class="conn-meta">
          {#if detail.summary.auth_type === 'oauth'}
            {oauthMetaLine(detail.summary)}
          {:else}
            {#if detail.summary.secret_name}Key: {detail.summary.secret_name} · {/if}Connected {formatDate(detail.summary.created_at)} · {lastUsedPhrase(detail.summary.last_used_at)}
          {/if}
        </div>
      </div>
      <div class="header-actions">
        <button class="hbtn" onclick={runTest} disabled={testing} data-testid="test-btn">{testing ? 'Testing…' : 'Test'}</button>
        <button class="hbtn" onclick={openRename} data-testid="rename-connection-btn">Rename</button>
        <button class="hbtn" onclick={openEditAddress} data-testid="edit-address-btn">Edit address</button>
        <button class="hbtn danger" onclick={openDisconnect} data-testid="disconnect-btn">Disconnect</button>
      </div>
    </div>

    <div class="enabled-row">
      <div class="min0">
        <div class="enabled-title">Agents can use this connection</div>
        <div class="enabled-desc">Turn off to pause it without losing the key or your tool choices.</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={detail.summary.enabled}
        aria-label="Agents can use this connection"
        class="switch"
        class:on={detail.summary.enabled}
        onclick={toggleEnabled}
        disabled={togglingEnabled}
        data-testid="connection-enabled-switch"
      ><span class="knob"></span></button>
    </div>

    <div class="enabled-row">
      <div class="min0">
        <div class="enabled-title">Background jobs may act here</div>
        <div class="enabled-desc">Off by default. When on, scheduled and other background jobs can make changes on {detail.summary.name}. Background jobs can never use tools labelled Deletes.</div>
        {#if jobsError}<div class="field-error" role="alert" data-testid="connection-jobs-error">{jobsError}</div>{/if}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={detail.summary.jobs_may_act}
        aria-label="Background jobs may act here"
        class="switch"
        class:on={detail.summary.jobs_may_act}
        onclick={toggleJobsMayAct}
        disabled={togglingJobs}
        data-testid="connection-jobs-switch"
      ><span class="knob"></span></button>
    </div>

    {#if showBanner}
      {#if detail.summary.status === 'needs_reauth' && detail.summary.auth_type === 'oauth'}
        <div class="status-banner amber" data-testid="needs-reauth-banner">
          <div class="min0">
            <div class="banner-title amber-text">Sign in again</div>
            <div class="banner-desc amber-sub">{oauthNeedsReauthBannerBody(detail.summary)}</div>
            {#if reauthError}<div class="field-error" role="alert" data-testid="reauth-error">{reauthError}</div>{/if}
          </div>
          <button class="primary-btn" onclick={runReauth} disabled={reauthing} data-testid="sign-in-again-btn">{reauthing ? 'Signing in…' : 'Sign in again'}</button>
        </div>
      {:else if detail.summary.status === 'needs_reauth'}
        <div class="status-banner amber" data-testid="needs-reauth-banner">
          <div class="min0">
            <div class="banner-title amber-text">Re-enter the key</div>
            <div class="banner-desc amber-sub">Pane has no key for this connection on this computer. That happens after restoring a backup, because keys are never in backups. Agents can't use {detail.summary.name} until you add it again. Your tool choices are still saved.</div>
          </div>
          <button class="primary-btn" onclick={openReenterKey} data-testid="reenter-key-btn">Re-enter key</button>
        </div>
      {:else}
        <div class="status-banner red" data-testid="error-banner">
          <div class="min0">
            {#if detail.summary.tool_list_unreadable}
              <!-- #719: the service answered; only the tool list failed. -->
              <div class="banner-title red-text">{toolListUnreadableBannerTitle(detail.summary.name)}</div>
              <div class="banner-desc red-sub">Agents can't use it until a test succeeds. Your key and tool choices are still saved.</div>
            {:else if detail.summary.last_error?.trim()}
              <!-- Spec v20 §41.5 (#811): show the stored reason, never a guess. -->
              <div class="banner-title red-text" data-testid="error-banner-reason">{detail.summary.last_error.trim()}</div>
              <div class="banner-desc red-sub">Agents can't use it until a test succeeds. Your key and tool choices are still saved.</div>
            {:else}
              <div class="banner-title red-text">Pane couldn't reach {detail.summary.name}</div>
              <div class="banner-desc red-sub">The service didn't answer the last time Pane tried. Agents can't use it until a test succeeds. Your key and tool choices are still saved.</div>
            {/if}
            {#if savedSignInUnreadable(detail.summary) && reauthError}<div class="field-error" role="alert" data-testid="reauth-error">{reauthError}</div>{/if}
          </div>
          {#if savedSignInUnreadable(detail.summary)}
            <!-- §41.5 v21 (Matt's ruling 12 on #830): the reason says "Press Sign in again". -->
            <button class="primary-btn" onclick={runReauth} disabled={reauthing} data-testid="error-sign-in-again-btn">{reauthing ? 'Signing in…' : 'Sign in again'}</button>
          {/if}
          <button class="primary-btn" onclick={runTest} disabled={testing} data-testid="test-again-btn">{testing ? 'Testing…' : 'Test again'}</button>
        </div>
      {/if}
    {:else}
      {#if detail.summary.changed_tool_count > 0}
        <div class="changed-banner" data-testid="tools-changed-banner">
          {detail.summary.changed_tool_count} {detail.summary.changed_tool_count === 1 ? 'tool' : 'tools'} changed since you connected.
          <button class="link-btn" onclick={showChangedTools} data-testid="show-changed-tools-btn">Show changed tools</button>
          <button class="link-btn" onclick={markReviewed} disabled={markingReviewed} data-testid="mark-reviewed-btn">Mark as reviewed</button>
        </div>
      {/if}

      <div class="section-header">
        <div class="section-eyebrow">Tools</div>
        <div class="section-desc">What agents may do here. Reads only look. Acts create or change things. Deletes remove or overwrite things, and some services mark every change this way. Labels start from what the service says, and you can change any of them.</div>
      </div>

      {#if detail.tools.length === 0}
        <div class="empty-box">This service didn't list any tools. Press Test to check again.</div>
      {:else if counts}
        <div class="filter-row">
          <label for="tool-filter-input" class="sr-only">Filter tools</label>
          <input
            id="tool-filter-input"
            type="search"
            placeholder={`Filter ${detail.tools.length} tools`}
            bind:value={toolQuery}
            data-testid="tool-filter-input"
          />
          {#each (['all', 'reads', 'acts', 'deletes', 'off', 'changed'] as const) as qf}
            <button
              type="button"
              aria-pressed={toolFilter === qf}
              class="qf-btn"
              class:active={toolFilter === qf}
              onclick={() => (toolFilter = qf)}
              data-testid={`tool-quick-filter-${qf}`}
            >{qf === 'all' ? 'All' : qf.charAt(0).toUpperCase() + qf.slice(1)} {counts[qf]}</button>
          {/each}
        </div>

        <div class="bulk-row" data-testid="bulk-label-bar">
          <label class="select-all">
            <input
              type="checkbox"
              checked={allShownTicked}
              onchange={() => (ticked = allShownTicked ? [] : visibleTools.map((t) => t.pane_name))}
              data-testid="select-all-shown"
            />
            Select all shown
          </label>
          <span class="bulk-count" aria-live="polite">{tickedTools.length} selected</span>
          <span class="bulk-set">Set label:</span>
          {#each TOOL_LABELS as label}
            <button
              type="button"
              class="qf-btn bulk-btn"
              disabled={tickedTools.length === 0 || savingLabels}
              onclick={() => setTickedLabel(label)}
              data-testid={`set-label-${label}`}
            >{labelWord(label)}</button>
          {/each}
        </div>
        {#if labelError}<div class="field-error label-error" role="alert" data-testid="tool-label-error">{labelError}</div>{/if}

        <div class="tools-list" data-testid="tools-list">
          {#each visibleTools as tool (tool.pane_name)}
            <div class="tool-row">
              <input
                type="checkbox"
                class="tool-tick"
                checked={ticked.includes(tool.pane_name)}
                aria-label={`Select ${toolNameWithRaw(tool.remote_name)}`}
                onchange={() => toggleTick(tool.pane_name)}
                data-testid="tool-select"
              />
              <div class="tool-main" class:disabled-tool={!tool.enabled}>
                <div class="tool-name">
                  {readableToolName(tool.remote_name)}
                  {#if tool.changed}<span class="pill amber-pill">Changed</span>{/if}
                </div>
                <div class="tool-raw">{shownRawToolName(tool.remote_name)}</div>
                <div class="tool-desc">{tool.description}</div>
                {#if serviceSays(tool)}<div class="tool-desc" data-testid="tool-service-label">Service says: {serviceSays(tool)}</div>{/if}
              </div>
              <select
                aria-label="Label"
                class="label-select"
                style:color={labelColor(tool.label)}
                value={tool.label}
                onchange={(e) => onLabelChange(tool, e.currentTarget)}
                data-testid="tool-label-select"
              >
                <option value="reads">Reads</option>
                <option value="acts">Acts</option>
                <option value="deletes">Deletes</option>
              </select>
              <button
                type="button"
                role="switch"
                aria-checked={tool.enabled}
                aria-label={`Allow agents to use ${toolNameWithRaw(tool.remote_name)}`}
                class="switch small"
                class:on={tool.enabled}
                onclick={() => onToolEnabledToggle(tool)}
                data-testid="tool-enabled-switch"
              ><span class="knob"></span></button>
            </div>
          {/each}
        </div>

        {#if filteredTools.length > 6 && !showAllTools}
          <div class="showing-row">
            <span>Showing {visibleTools.length} of {filteredTools.length}</span>
            <button class="hbtn" onclick={() => (showAllTools = true)} data-testid="show-all-tools-btn">Show all</button>
          </div>
        {/if}
      {/if}

      <div class="section-spacer"></div>

      <div class="section-header">
        <div class="section-eyebrow">Recent activity</div>
        <div class="section-desc">Every time an agent used this connection in the last 90 days. Pane records which tool and whether it worked, never what was sent or returned.</div>
      </div>

      {#if detail.recent_activity.length === 0}
        <div class="empty-box">No activity yet.</div>
      {:else}
        <div class="activity-list" data-testid="activity-list">
          {#each detail.recent_activity as row, i (i)}
            {@const tool = toolsByPaneName.get(row.pane_name)}
            <div class="activity-row">
              <div class="activity-time">{activityTimeLabel(row.created_at)}</div>
              <div class="activity-tool">
                {#if tool}
                  <div class="activity-name">{readableToolName(tool.remote_name)}</div>
                  <div class="tool-raw">{shownRawToolName(tool.remote_name)}</div>
                {:else}
                  {row.pane_name}
                {/if}
              </div>
              <div class="activity-agent">{row.agent_name ? `${row.agent_name}${row.project_name ? ' · ' + row.project_name : ''}` : '—'}</div>
              <span
                class="pill"
                class:teal-pill={row.outcome === 'ok'}
                class:amber-pill={row.outcome === 'refused'}
                class:red-pill={row.outcome === 'error'}
              >{row.outcome === 'ok' ? 'OK' : row.outcome === 'refused' ? 'Refused' : 'Error'}</span>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  {/if}
</div>

{#if showRename}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={closeRename} onkeydown={() => {}}></div>
  <div role="dialog" aria-label="Rename connection dialog" class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitRename, closeRename)} data-testid="rename-connection-dialog">
    <div class="dialog-title">Rename connection</div>
    <div class="field">
      <label for="conn-rename-name">Name</label>
      <input id="conn-rename-name" type="text" bind:value={renameName} bind:this={renameInput} class:error-input={renameError !== null} data-testid="rename-connection-input" />
      {#if renameError}<div class="field-error" role="alert">{renameError}</div>{/if}
    </div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={renameSaving} onclick={closeRename}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={renameSaving} onclick={submitRename} data-testid="rename-connection-save-btn">{renameSaving ? 'Saving…' : 'Rename'}</button>
    </div>
  </div>
{/if}

{#if showEditAddress}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={closeEditAddress} onkeydown={() => {}}></div>
  <div role="dialog" aria-label="Edit address dialog" class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitEditAddress, closeEditAddress)} data-testid="edit-address-dialog">
    <div class="dialog-title">Edit {detail?.summary.name}'s address</div>
    <div class="field">
      <label for="edit-address-input">Address</label>
      <input
        id="edit-address-input"
        type="url"
        bind:value={editAddressValue}
        oninput={onEditAddressInput}
        class:error-input={editAddressError !== null}
        data-testid="edit-address-input"
      />
      {#if editAddressError}<div class="field-error" role="alert">{editAddressError}</div>{/if}
    </div>
    {#if !editAddressSameOrigin}
      <div class="warning-box" data-testid="edit-address-origin-warning">This is a different service address. Saving removes the stored key, and {detail?.summary.name} stops working until you enter a key for the new address. This can't be undone.</div>
    {/if}
    {#if editAddressFormError}<div class="form-error" role="alert">{editAddressFormError}</div>{/if}
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={editAddressSaving} onclick={closeEditAddress}>Cancel</button>
      <button
        class="dialog-btn"
        class:save-btn={editAddressSameOrigin}
        class:danger-save-btn={!editAddressSameOrigin}
        disabled={editAddressSaving}
        onclick={submitEditAddress}
        data-testid="edit-address-save-btn"
      >{editAddressSaving ? 'Saving…' : editAddressSameOrigin ? 'Save' : 'Save and remove key'}</button>
    </div>
  </div>
{/if}

{#if showReenterKey}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={() => (showReenterKey = false)} onkeydown={() => {}}></div>
  <div role="dialog" aria-label="Re-enter key dialog" class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitReenterKey, () => (showReenterKey = false))} data-testid="reenter-key-dialog">
    <div class="dialog-title">Re-enter the key for {detail?.summary.name}</div>
    <div class="field">
      <label for="reenter-key-input">Key</label>
      <div class="value-row">
        <input id="reenter-key-input" type={reenterKeyShowValue ? 'text' : 'password'} bind:value={reenterKeyValue} class:error-input={reenterKeyError !== null} data-testid="reenter-key-input" />
        <button type="button" aria-pressed={reenterKeyShowValue} class="show-btn" onclick={() => (reenterKeyShowValue = !reenterKeyShowValue)}>{reenterKeyShowValue ? 'Hide' : 'Show'}</button>
      </div>
      {#if reenterKeyError}<div class="field-error" role="alert">{reenterKeyError}</div>{/if}
    </div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={reenterKeySaving} onclick={() => (showReenterKey = false)}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={reenterKeySaving} onclick={submitReenterKey} data-testid="reenter-key-save-btn">{reenterKeySaving ? 'Saving…' : 'Save and test'}</button>
    </div>
  </div>
{/if}

{#if showDisconnect && detail}
  <ConfirmDialog
    title={`Disconnect ${detail.summary.name}?`}
    message={disconnectMessage}
    confirmLabel={disconnecting ? 'Disconnecting…' : 'Disconnect'}
    confirmColor="#DC2626"
    error={disconnectError}
    onConfirm={confirmDisconnect}
    onCancel={() => (showDisconnect = false)}
  />
{/if}

{#if labelToConfirm !== null}
  {@const label = labelToConfirm}
  <ConfirmDialog
    title={`Make ${loosenedTools.length} ${loosenedTools.length === 1 ? 'tool' : 'tools'} less strict?`}
    message={loosenMessage(label, tickedTools.length - loosenedTools.length)}
    confirmLabel={`Set to ${labelWord(label)}`}
    confirmColor="#DC2626"
    onConfirm={() => void applyTickedLabel(label)}
    onCancel={() => (labelToConfirm = null)}
  >
    {#snippet body()}
      <ul class="loosen-list" data-testid="loosen-list">
        {#each loosenedTools as tool (tool.pane_name)}
          <li>
            <div class="loosen-names">
              <div class="tool-name">{readableToolName(tool.remote_name)}</div>
              <div class="tool-raw">{shownRawToolName(tool.remote_name)}</div>
            </div>
            <div class="loosen-change">{labelWord(tool.label) ?? 'Unknown'} to {labelWord(label)}</div>
          </li>
        {/each}
      </ul>
    {/snippet}
  </ConfirmDialog>
{/if}

<style>
  .connection-detail {
    max-width: 860px;
    margin: 0 auto;
  }

  .back-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: #A0A0A0;
    text-decoration: none;
    margin-bottom: 16px;
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 0;
    font-family: inherit;
  }

  .loading-state,
  .load-error {
    font-size: 13px;
    color: #A0A0A0;
    padding: 24px 0;
  }

  .load-error {
    color: #fca5a5;
  }

  .header-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    flex-wrap: wrap;
    margin-bottom: 20px;
  }

  .header-text {
    flex: 1 1 380px;
    min-width: 0;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .conn-title {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
  }

  .badge {
    display: inline-block;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 999px;
    border: 1px solid;
    white-space: nowrap;
  }

  .conn-url {
    font-size: 13px;
    color: #A0A0A0;
    margin-top: 6px;
  }

  .conn-meta {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 4px;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .hbtn {
    padding: 7px 16px;
    font-size: 13px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.05);
    color: #e8e8ed;
    white-space: nowrap;
    cursor: pointer;
  }

  .hbtn:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .hbtn.danger {
    border: 1px solid rgba(255, 68, 68, 0.2);
    background: rgba(255, 68, 68, 0.1);
    color: #ff6b6b;
  }

  .min0 {
    min-width: 0;
  }

  .enabled-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 16px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    margin-bottom: 20px;
  }

  /* Frames 1a/1b: two stacked rows sit 12px apart. */
  .enabled-row:has(+ .enabled-row) {
    margin-bottom: 12px;
  }

  .enabled-title {
    font-size: 13px;
    font-weight: 600;
  }

  .enabled-desc {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 2px;
  }

  .switch {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    border: none;
    background: rgba(255, 255, 255, 0.15);
    padding: 0;
    flex-shrink: 0;
    cursor: pointer;
  }

  .switch.on {
    background: #00E4E4;
  }

  .switch .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #e8e8ed;
    transition: left 0.1s ease;
  }

  .switch.on .knob {
    left: 18px;
    background: #0a0a0f;
  }

  .switch.small {
    width: 38px;
    height: 22px;
  }

  .status-banner {
    padding: 16px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }

  .status-banner.amber {
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.3);
  }

  .status-banner.red {
    background: rgba(239, 68, 68, 0.08);
    border: 1px solid rgba(239, 68, 68, 0.25);
  }

  .banner-title {
    font-size: 14px;
    font-weight: 600;
  }

  .amber-text {
    color: #fcd34d;
  }

  .red-text {
    color: #fca5a5;
  }

  .banner-desc {
    font-size: 13px;
    line-height: 1.5;
    margin-top: 4px;
  }

  .amber-sub {
    color: #e8d9b0;
  }

  .red-sub {
    color: #f0c4c4;
  }

  .primary-btn {
    padding: 7px 16px;
    font-size: 13px;
    font-weight: 600;
    border-radius: 6px;
    border: 1px solid #00E4E4;
    background: #00E4E4;
    color: #0a0a0f;
    white-space: nowrap;
    cursor: pointer;
  }

  .changed-banner {
    padding: 10px 12px;
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: 6px;
    font-size: 12px;
    color: #fcd34d;
    line-height: 1.5;
    margin-bottom: 20px;
  }

  .link-btn {
    background: none;
    border: none;
    padding: 0;
    margin-left: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #fcd34d;
    text-decoration: underline;
    cursor: pointer;
  }

  .section-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }

  .section-eyebrow {
    font-size: 12px;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.5);
    text-transform: uppercase;
    letter-spacing: 0.8px;
    margin-bottom: 10px;
  }

  .section-desc {
    font-size: 13px;
    color: #A0A0A0;
    line-height: 1.5;
  }

  .empty-box {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    padding: 28px 24px;
    text-align: center;
    font-size: 13px;
    color: #A0A0A0;
  }

  .section-spacer {
    height: 36px;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }

  .filter-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }

  .filter-row input {
    flex: 1 1 220px;
    box-sizing: border-box;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 6px;
    padding: 8px 12px;
    font-size: 13px;
    color: #e8e8ed;
    font-family: inherit;
    outline: none;
  }

  .qf-btn {
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: transparent;
    color: rgba(255, 255, 255, 0.5);
    cursor: pointer;
    white-space: nowrap;
  }

  .qf-btn.active {
    background: rgba(255, 255, 255, 0.12);
    color: #e8e8ed;
  }

  .bulk-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 0 17px; /* a row's 16px and the list's 1px border, so the checkboxes line up */
    margin-bottom: 10px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .select-all {
    display: inline-flex;
    align-items: center;
    gap: 14px;
    cursor: pointer;
  }

  /* #1420: drawn by Pane, like a note's task checkbox. The system's own control is a black square on Linux. */
  .select-all input,
  .tool-tick {
    -webkit-appearance: none;
    appearance: none;
    position: relative;
    box-sizing: border-box;
    flex-shrink: 0;
    width: 14px;
    height: 14px;
    margin: 0;
    border: 1.5px solid rgba(255, 255, 255, 0.4);
    border-radius: 3px;
    background: transparent;
    cursor: pointer;
  }

  .select-all input:checked,
  .tool-tick:checked {
    background: var(--accent);
    border-color: var(--accent);
  }

  .select-all input:checked::after,
  .tool-tick:checked::after {
    content: '';
    position: absolute;
    left: 3px;
    top: 0;
    width: 3px;
    height: 7px;
    border: solid #0a0a0f;
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }

  .bulk-count {
    flex: 1 1 auto;
  }

  .bulk-btn {
    color: var(--text-primary);
  }

  .bulk-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .label-error {
    margin: 0 0 10px;
  }

  .loosen-list {
    list-style: none;
    margin: 0 0 16px;
    padding: 0;
    max-height: 40vh;
    overflow-y: auto;
    border: 1px solid var(--border-color);
    border-radius: 6px;
    color: var(--text-primary);
  }

  .loosen-list li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px;
  }

  .loosen-list li + li {
    border-top: 1px solid var(--border-color);
  }

  .loosen-names {
    flex: 1 1 auto;
    min-width: 0;
  }

  .loosen-change {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .tools-list {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    overflow: hidden;
  }

  .tool-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }

  .tools-list .tool-row:last-child {
    border-bottom: none;
  }

  .tool-main {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tool-main.disabled-tool {
    opacity: 0.55;
  }

  .tool-name {
    font-size: 13px;
    font-weight: 600;
  }

  /* The tool's own identifier. It wraps and is never cut short. */
  .tool-raw {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 400;
    color: var(--text-secondary);
    margin-top: 2px;
    overflow-wrap: anywhere;
  }

  .tool-desc {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pill {
    display: inline-block;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 999px;
    border: 1px solid;
    white-space: nowrap;
    margin-left: 6px;
  }

  .amber-pill {
    background: rgba(245, 158, 11, 0.1);
    border-color: rgba(245, 158, 11, 0.35);
    color: #fcd34d;
  }

  .teal-pill {
    background: rgba(0, 228, 228, 0.1);
    border-color: rgba(0, 228, 228, 0.3);
    color: #7df3f3;
  }

  .red-pill {
    background: rgba(239, 68, 68, 0.1);
    border-color: rgba(239, 68, 68, 0.35);
    color: #fca5a5;
  }

  .label-select {
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 6px;
    padding: 4px 8px;
    font-size: 12px;
    font-weight: 600;
  }

  .showing-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 10px;
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
  }

  .activity-list {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    overflow: hidden;
  }

  .activity-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    font-size: 12px;
  }

  .activity-list .activity-row:last-child {
    border-bottom: none;
  }

  .activity-time {
    flex: 0 0 120px;
    color: rgba(255, 255, 255, 0.5);
  }

  .activity-tool {
    flex: 1 1 auto;
    min-width: 0;
    font-weight: 600;
  }

  .activity-agent {
    flex: 0 0 150px;
    color: rgba(255, 255, 255, 0.5);
  }

  /* ── Dialogs (same shape as SecretsPanel.svelte's) ─────────────────── */

  .dialog-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    z-index: 10000;
    cursor: default;
  }

  .dialog {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 400px;
    box-sizing: border-box;
    background: #1a1a24;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    z-index: 10001;
    color: #e8e8ed;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif;
  }

  .dialog-title {
    font-size: 16px;
    font-weight: 600;
  }

  .field label {
    display: block;
    font-size: 12px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.7);
    margin-bottom: 6px;
  }

  .field input {
    width: 100%;
    box-sizing: border-box;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 6px;
    padding: 8px 12px;
    font-size: 13px;
    color: #e8e8ed;
    font-family: inherit;
    outline: none;
  }

  .field input.error-input {
    border: 1px solid rgba(239, 68, 68, 0.6);
  }

  .value-row {
    display: flex;
    gap: 8px;
  }

  .value-row input {
    width: 100%;
  }

  .show-btn {
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.05);
    color: #e8e8ed;
    white-space: nowrap;
    cursor: pointer;
  }

  .field-error {
    font-size: 12px;
    color: #fca5a5;
    line-height: 1.5;
    margin-top: 6px;
  }

  .warning-box {
    padding: 10px 12px;
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: 6px;
    font-size: 12px;
    color: #fcd34d;
    line-height: 1.5;
  }

  .form-error {
    padding: 8px 12px;
    background: rgba(239, 68, 68, 0.08);
    border: 1px solid rgba(239, 68, 68, 0.25);
    border-radius: 6px;
    font-size: 12px;
    color: #fca5a5;
    line-height: 1.5;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  .dialog-btn {
    padding: 7px 16px;
    font-size: 13px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.05);
    color: #e8e8ed;
    white-space: nowrap;
    cursor: pointer;
  }

  .dialog-btn:disabled {
    background: rgba(255, 255, 255, 0.03);
    color: rgba(255, 255, 255, 0.5);
    cursor: default;
  }

  .save-btn {
    font-weight: 600;
    border: 1px solid #00E4E4;
    background: #00E4E4;
    color: #0a0a0f;
  }

  .save-btn:disabled {
    border: 1px solid rgba(0, 228, 228, 0.3);
    background: rgba(0, 228, 228, 0.18);
    color: rgba(255, 255, 255, 0.75);
  }

  .danger-save-btn {
    font-weight: 600;
    border: 1px solid #DC2626;
    background: #DC2626;
    color: #ffffff;
  }

  .danger-save-btn:disabled {
    opacity: 0.6;
  }
</style>
