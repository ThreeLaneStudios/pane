<!--
  ConnectionsPanel.svelte — Settings › Connections tab, connections list
  (§41.2, §41.8, ADR-0071, build PR 2, #553)

  Mounted above `<SecretsPanel />` in Settings.svelte's existing
  `{#if activeTab === 'connections'}` block (§41.8: "build PR 2 adds the
  connections list above it"). Design screens 1-6, 14, 15: this component
  owns the list (screens 1-2) and, once a connection is selected, renders
  `<ConnectionDetail>` in its place (screens 3-6 + the Edit-address/
  Disconnect dialogs, 14-15) — a single-page swap, not real routing,
  matching the "All connections" back-link's own behavior in the design.

  Every colour/size/spacing value below is copied verbatim from
  `docs/design/connections/connections-design.html` (16 screens, approved
  by Matt 2026-12-01). The copy on each screen is the copy this component
  ships, verbatim.
-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { connectionsList, secretsList } from '$lib/api';
  import type { ConnectionSummary, SecretSummary } from '$lib/types';
  import { connectionBadge, lastUsedPhrase, needsReauthListNotice } from '$lib/connectionsHelpers';
  import ConnectionDetail from './ConnectionDetail.svelte';
  import AddConnectionFlow from './AddConnectionFlow.svelte';
  import { settingsDeepLink } from '$lib/stores/settingsDeepLink';

  let connections = $state<ConnectionSummary[]>([]);
  let loading = $state(true);
  let loadError = $state('');
  let selectedId = $state<string | null>(null);
  let showAddFlow = $state(false);
  // Passed to AddConnectionFlow for ruling 5's "use a saved secret" picker
  // (only secrets not bound to a connection) and ruling 12's name-collision
  // preview — loaded alongside connections so the dialog never needs its
  // own extra round trip just to open.
  let unboundSecrets = $state<SecretSummary[]>([]);
  let allSecretNames = $state<string[]>([]);

  onMount(() => {
    void loadAll();
  });

  // §41.9 (build PR 4c-2, #553): the consent card's "Settings › Connections"
  // link names a connection. Once the list has loaded, open that connection's
  // screen, or the list when it is gone, then clear the one-shot request.
  $effect(() => {
    const link = $settingsDeepLink;
    if (!link || link.tab !== 'connections' || loading) return;
    const known = link.connectionId !== null && connections.some((c) => c.id === link.connectionId);
    showAddFlow = false;
    selectedId = known ? link.connectionId : null;
    settingsDeepLink.set(null);
  });

  async function loadAll() {
    loading = true;
    loadError = '';
    try {
      const [conns, secrets] = await Promise.all([connectionsList(), secretsList()]);
      // Reed finding 3 (#574 fix session 2): `connectionsList()`'s
      // `Promise<ConnectionSummary[]>` return type is compile-time only —
      // nothing at runtime stops a malformed IPC response (backend bug, a
      // mismatched build, or an unstubbed test double) from *resolving*
      // instead of rejecting. Without this check, a non-array `conns`
      // used to sail past this `try` (no throw at assignment time) and
      // crash later inside the template's `{#if connections.length > 0}`
      // — an uncaught render-time exception that aborted the Svelte
      // update before it could swap away from the `loading-state` markup,
      // leaving "Loading…" on screen forever with no visible error.
      // Validating the shape here routes that same failure through the
      // existing, correct terminal state below instead.
      if (!Array.isArray(conns)) {
        throw new Error('connections_list returned an unexpected response');
      }
      if (!Array.isArray(secrets)) {
        throw new Error('secrets_list returned an unexpected response');
      }
      connections = conns;
      unboundSecrets = secrets.filter((s) => s.connection_id === null);
      allSecretNames = secrets.map((s) => s.name);
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
      console.error('[ConnectionsPanel] loadAll failed:', e);
    } finally {
      loading = false;
    }
  }

  function openDetail(id: string) {
    selectedId = id;
  }

  function backToList() {
    selectedId = null;
    void loadAll();
  }

  function openAddFlow() {
    showAddFlow = true;
  }

  async function onConnectionCreated(createdConnection: ConnectionSummary, opts: { reviewTools: boolean }) {
    showAddFlow = false;
    await loadAll();
    if (opts.reviewTools) {
      selectedId = createdConnection.id;
    }
  }
</script>

{#if selectedId}
  <ConnectionDetail connectionId={selectedId} onBack={backToList} />
{:else}
  <div class="connections-panel" data-testid="connections-panel">
    <div class="header-row">
      <div class="header-text">
        <div class="eyebrow">Connections</div>
        <div class="description">
          Services your agents can use, like GitHub or Riverside. Only you can add, change, or remove a connection. Agents can't.
        </div>
      </div>
      {#if connections.length > 0}
        <button class="add-btn" onclick={openAddFlow} data-testid="add-connection-btn">Add connection</button>
      {/if}
    </div>

    {#if loading}
      <div class="loading-state">Loading…</div>
    {:else if loadError}
      <div class="load-error" role="alert">Couldn't load connections: {loadError}</div>
    {:else if connections.length === 0}
      <div class="empty-state" data-testid="connections-empty-state">
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2v6"></path><path d="M15 2v6"></path><path d="M6 8h12v4a6 6 0 0 1-12 0z"></path><path d="M12 18v4"></path></svg>
        <div class="empty-title">No connections yet</div>
        <div class="empty-desc">Connect a service and your agents can use its tools. You need the service's address, and a key if it asks for one.</div>
        <button class="add-btn" onclick={openAddFlow} data-testid="add-connection-btn-empty">Add connection</button>
      </div>
    {:else}
      <div class="connections-list" data-testid="connections-list">
        {#each connections as c (c.id)}
          {@const badge = connectionBadge(c)}
          <button type="button" class="connection-row" onclick={() => openDetail(c.id)} data-testid="connection-row">
            <div class="connection-main">
              <div class="connection-title">
                <span class="connection-name">{c.name}</span>
                <span class="badge" style:background={badge.bg} style:border-color={badge.border} style:color={badge.color}>{badge.text}</span>
              </div>
              <div class="connection-url">{c.url}</div>
              <div class="connection-meta">{c.tool_count} tools · {lastUsedPhrase(c.last_used_at)}</div>
              {#if c.enabled && c.status === 'needs_reauth'}
                <div class="connection-notice">{needsReauthListNotice(c)}</div>
              {:else if c.enabled && c.status === 'connected' && c.changed_tool_count > 0}
                <div class="connection-notice">{c.changed_tool_count} {c.changed_tool_count === 1 ? 'tool' : 'tools'} changed since you connected</div>
              {/if}
            </div>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"></path></svg>
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

{#if showAddFlow}
  <AddConnectionFlow
    existingNames={connections.map((c) => c.name)}
    {unboundSecrets}
    {allSecretNames}
    onDone={onConnectionCreated}
    onCancel={() => (showAddFlow = false)}
  />
{/if}

<style>
  .connections-panel {
    max-width: 860px;
    margin: 0 auto;
  }

  .header-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }

  .header-text {
    flex: 1 1 420px;
    min-width: 0;
  }

  .eyebrow {
    font-size: 12px;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.5);
    text-transform: uppercase;
    letter-spacing: 0.8px;
    margin-bottom: 10px;
  }

  .description {
    font-size: 13px;
    color: #A0A0A0;
    line-height: 1.5;
  }

  .add-btn {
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

  .loading-state,
  .load-error {
    font-size: 13px;
    color: #A0A0A0;
    padding: 24px 0;
  }

  .load-error {
    color: #fca5a5;
  }

  .empty-state {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    padding: 48px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    text-align: center;
  }

  .empty-title {
    font-size: 14px;
    font-weight: 600;
  }

  .empty-desc {
    font-size: 13px;
    color: #A0A0A0;
    line-height: 1.5;
    max-width: 440px;
  }

  .empty-state .add-btn {
    margin-top: 6px;
  }

  .connections-list {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    overflow: hidden;
  }

  .connection-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 14px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    width: 100%;
    box-sizing: border-box;
    background: transparent;
    border-left: none;
    border-right: none;
    border-top: none;
    color: #e8e8ed;
    text-align: left;
    cursor: pointer;
    font-family: inherit;
  }

  .connections-list .connection-row:last-child {
    border-bottom: none;
  }

  .connection-main {
    flex: 1 1 auto;
    min-width: 0;
  }

  .connection-title {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .connection-name {
    font-size: 14px;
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

  .connection-url {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 3px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .connection-meta {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 3px;
  }

  .connection-notice {
    font-size: 12px;
    color: #fcd34d;
    margin-top: 6px;
  }
</style>
