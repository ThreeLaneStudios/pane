<!--
  ConsentCard.svelte — the consent card (§41.9, build PR 4c-2, #553).

  Drawn by Pane from a `connection_consent_requests` row, never from message
  text: ChatPanel mounts this only for a chat row whose `consent_request_id`
  is set, and passes nothing but that id. Every word below is plain Svelte
  text (no `{@html}`, no markdown), and the job title, connection name, and
  tool name are read through `consent_card_get`. The tool name is the stored,
  filtered name (`A-Z a-z 0-9 _ - .`, 64 characters at most). It is shown as a
  readable name Pane makes from it, always with the stored name after it (#1220).

  Five states, each matching an approved frame in
  `docs/design/connections/consent-design.html`:
    2a  change request, waiting: "Allow for <Name>" and "Not now"
    2b  delete request, waiting: no buttons
    2c  delete request after the job's next run ("Earlier run"): no buttons
    3a  after Allow: "Run job again" (once, recurring, heartbeat jobs only)
    3b  after Not now: no buttons
  #1219: a delete request is titled "<Job> was blocked" and its pill reads "Blocked"; after Dismiss
  on the Jobs page the pill reads "Dismissed", with the same lines and no buttons.

  Pane's own words never name a specific agent; they say "your agent".

  Reachable since build PR 4c-3: the job gate writes a card row when it
  refuses a background job's call (`raise_consent_request`).
-->
<script lang="ts">
  import { listen } from '@tauri-apps/api/event';
  import { consentCardGet, consentRequestAllow, consentRequestDismiss, consentRunJobAgain } from '$lib/api';
  import type { ConsentCardData } from '$lib/types';
  import { requestConnectionScreen } from '$lib/stores/settingsDeepLink';
  import { navigateTo } from '$lib/services/navigation';
  import { readableToolName, shownRawToolName } from '$lib/connectionsHelpers';

  interface Props {
    requestId: string;
  }

  let { requestId }: Props = $props();

  // Pane's fixed words for a value that is missing (§41.9; #782 for the
  // tool name: a service whose tool name had no allowed characters).
  const FALLBACK_JOB = 'A background job';
  const FALLBACK_CONNECTION = 'a connection that was removed';
  const FALLBACK_TOOL = 'a tool';

  let card = $state<ConsentCardData | null>(null);
  let loadError = $state('');
  let actionError = $state('');
  let runNote = $state('');
  // #808: once Run job again has been answered, the button stays a disabled label.
  let runAgainLabel = $state('');
  let busy = $state(false);

  let job = $derived(card?.job_title?.trim() || FALLBACK_JOB);
  let name = $derived(card?.connection_name?.trim() || FALLBACK_CONNECTION);
  let rawTool = $derived(shownRawToolName(card?.tool_name?.trim() ?? ''));
  let tool = $derived(rawTool ? readableToolName(rawTool) : FALLBACK_TOOL);
  let isDelete = $derived(card?.reason === 'deletes_in_job');

  // #1219: a delete request has no OK to give, so it never says that it needs one.
  let title = $derived(isDelete ? `${job} was blocked` : `${job} needs your OK`);
  let pill = $derived(
    card?.state === 'allowed'
      ? 'Allowed'
      : card?.state === 'dismissed'
        ? (isDelete ? 'Dismissed' : 'Not now')
        : card?.state === 'superseded'
          ? 'Earlier run'
          : isDelete
            ? 'Blocked'
            : 'Waiting for you'
  );
  let showAllow = $derived(card?.state === 'pending' && card?.reason === 'jobs_may_act_off');
  let showRunAgain = $derived(card?.state === 'allowed' && card?.can_run_again === true);

  async function load() {
    try {
      card = await consentCardGet(requestId);
      loadError = '';
    } catch (e) {
      // A failed re-read (after pane-consent-changed or a button) must not
      // leave the last card on screen with live buttons: the request may be
      // closed or gone. Drop it and show the load error, which has none.
      card = null;
      runNote = '';
      runAgainLabel = '';
      loadError = e instanceof Error ? e.message : String(e);
      console.error('[ConsentCard] consent_card_get failed:', e);
    }
  }

  // Load once, then re-read whenever any request changes: Allow closes every
  // waiting change request for its connection, not only this card's.
  $effect(() => {
    void requestId;
    void load();
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen('pane-consent-changed', () => {
      void load();
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  });

  async function act(run: () => Promise<void>) {
    if (busy) return;
    busy = true;
    actionError = '';
    try {
      await run();
      await load();
    } catch (e) {
      actionError = e instanceof Error ? e.message : String(e);
      console.error('[ConsentCard] action failed:', e);
    } finally {
      busy = false;
    }
  }

  function allow() {
    void act(() => consentRequestAllow(requestId));
  }

  function notNow() {
    void act(() => consentRequestDismiss(requestId));
  }

  function runAgain() {
    void act(async () => {
      const outcome = await consentRunJobAgain(requestId);
      runNote = outcome === 'still_running' ? 'This job is still running.' : 'Running again now.';
      runAgainLabel = outcome === 'still_running' ? 'Still running' : 'Running again now';
    });
  }

  function openConnectionSettings(event: MouseEvent) {
    event.preventDefault();
    requestConnectionScreen(card?.connection_id ?? null);
    void navigateTo({ view: 'settings' });
  }
</script>

{#snippet ownName()}{#if rawTool}{' '}<span class="cc-tool-raw">({rawTool})</span>{/if}{/snippet}

{#if card}
  <div
    class="consent-card"
    class:allowed={card.state === 'allowed'}
    class:closed={card.state === 'dismissed' || card.state === 'superseded'}
    role="group"
    aria-label="Consent request"
    data-testid="consent-card"
    data-state={card.state}
    data-reason={card.reason}
  >
    <div class="cc-head">
      <span class="cc-title" data-testid="consent-card-title">{title}</span>
      <span class="cc-pill" data-testid="consent-card-pill">{pill}</span>
    </div>
    <div class="cc-body" data-testid="consent-card-body">
      {#if card.state === 'allowed'}
        Background jobs can now act on {name}.
      {:else if card.state === 'dismissed' && !isDelete}
        {#if card.repeats}
          Not now. {job} will ask again the next time it runs.
        {:else}
          Not now. {job} has already run and will not run again on its own.
        {/if}
      {:else if isDelete}
        {tool}{@render ownName()} can remove or overwrite things on {name}, so background jobs can't use it. To go ahead, ask your agent for it here.
        <div class="cc-second" data-testid="consent-card-second-line">
          If {tool}{@render ownName()} only adds or changes things, you can change its label in
          <a href="#settings-connections" class="cc-link" data-testid="consent-card-settings-link" onclick={openConnectionSettings}>Settings › Connections</a>.
        </div>
      {:else}
        {job} tried to use <b class="cc-tool">{tool}</b>{@render ownName()} on {name}. Background jobs are not allowed to act there yet.
        <div class="cc-second" data-testid="consent-card-second-line">
          Allow lets all background jobs use the {name} tools you've left on. Review them in
          <a href="#settings-connections" class="cc-link" data-testid="consent-card-settings-link" onclick={openConnectionSettings}>Settings › Connections</a>.
        </div>
      {/if}
    </div>
    {#if showAllow}
      <div class="cc-actions">
        <button type="button" class="cc-btn primary" onclick={allow} disabled={busy}>Allow for {name}</button>
        <button type="button" class="cc-btn" onclick={notNow} disabled={busy}>Not now</button>
      </div>
    {:else if showRunAgain}
      <div class="cc-actions">
        <button type="button" class="cc-btn primary" onclick={runAgain} disabled={busy || runAgainLabel !== ''}>{runAgainLabel || 'Run job again'}</button>
      </div>
    {/if}
    {#if runNote}
      <div class="cc-note" data-testid="consent-card-note">{runNote}</div>
    {/if}
    {#if actionError}
      <div class="cc-error" role="alert" data-testid="consent-card-error">{actionError}</div>
    {/if}
  </div>
{:else if loadError}
  <div class="consent-card closed" role="alert" data-testid="consent-card-load-error">
    {loadError}
  </div>
{/if}

<style>
  .consent-card {
    max-width: 520px;
    background: rgba(245, 158, 11, 0.06);
    border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: 12px;
    padding: 14px 16px;
    margin: 8px 0;
    color: #e8e8ed;
  }

  .consent-card.allowed {
    background: rgba(0, 228, 228, 0.06);
    border-color: rgba(0, 228, 228, 0.3);
  }

  .consent-card.closed {
    background: rgba(255, 255, 255, 0.03);
    border-color: rgba(255, 255, 255, 0.08);
    opacity: 0.85;
  }

  .cc-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }

  .cc-title {
    font-size: 14px;
    font-weight: 600;
  }

  .cc-pill {
    display: inline-block;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 999px;
    background: rgba(245, 158, 11, 0.1);
    border: 1px solid rgba(245, 158, 11, 0.35);
    color: #fcd34d;
    white-space: nowrap;
  }

  .consent-card.allowed .cc-pill {
    background: rgba(0, 228, 228, 0.1);
    border-color: rgba(0, 228, 228, 0.3);
    color: #7df3f3;
  }

  .consent-card.closed .cc-pill {
    background: rgba(255, 255, 255, 0.05);
    border-color: rgba(255, 255, 255, 0.12);
    color: #b4b4be;
  }

  .cc-body {
    font-size: 13px;
    color: #a0a0a0;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .cc-tool {
    color: #e8e8ed;
    font-weight: 600;
  }

  .cc-tool-raw {
    font-family: var(--font-mono);
    font-size: 0.92em;
  }

  .cc-second {
    margin-top: 6px;
  }

  .cc-link {
    color: #7df3f3;
    text-decoration: none;
  }

  .cc-link:hover {
    text-decoration: underline;
  }

  .cc-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 12px;
  }

  .cc-btn {
    padding: 5px 12px;
    font-size: 12px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.05);
    color: #e8e8ed;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .cc-btn.primary {
    border-color: #00e4e4;
    background: #00e4e4;
    color: #0a0a0f;
    font-weight: 600;
  }

  .cc-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }

  /* #808: the disabled "Running again now" label is grey, not dimmed cyan. */
  .cc-btn.primary:disabled {
    border-color: rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.08);
    color: #a0a0a0;
    opacity: 1;
  }

  .cc-note,
  .cc-error {
    margin-top: 8px;
    font-size: 12px;
  }

  .cc-note {
    color: #e8e8ed;
  }

  .cc-error {
    color: #f87171;
  }
</style>
