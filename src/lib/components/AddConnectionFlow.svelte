<!--
  AddConnectionFlow.svelte — Settings › Connections tab, Add connection
  (§41.2, §41.6, §41.8, ADR-0071, build PR 2 + build PR 3 piece 7, #553)

  Design screens 7 (name+address), 8 (errors), 9 (checking the address —
  same step-1 template, a grey status line in the error line's position
  per ruling 15, dialog height unchanged), 10 (paste a key), 11 (use a
  saved secret, ruling 5), 12 (key rejected), 13 (connected) — those
  numbers are `connections-design.html`'s own. The API-key branch.

  Build PR 3 piece 7 adds `signin-design.html` screens 4-8, the OAuth
  sub-flow entered from THIS SAME step 1 the moment `connection_probe_
  address` answers `OAuthRequired`: 4 (consent + "Sign in with your
  browser"), 5 (waiting on `connection_oauth_sign_in_start`'s own long
  await), 6 (that same call's failure — same template as 4, plus
  whatever message it returned), 7 (ruling 12's `RequiresPastedClientId`
  pause), 8 (`Signed` — shares this file's `done` step/markup with the
  api_key path, branched only on `created.auth_type` for the one line of
  copy that differs). Ruling 14's old inline "doesn't support yet" notice
  (build PR 2) is gone — replaced by this real flow, now that the three
  commands it needs actually exist.

  Ruling 4: the key header/scheme (`Authorization: Bearer`) is fixed, not
  editable — the "How the key is sent" disclosure states this, it is
  never a form field.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import {
    connectionCheckNameAndAddress,
    connectionProbeAddress,
    connectionCreate,
    connectionDetail,
    connectionOauthSignInStart,
    connectionOauthSignInCancel,
    connectionOauthSignInSubmitPastedClientId,
  } from '$lib/api';
  import type { SecretSummary, ConnectionSummary, ProbeOutcome, OAuthSignInOutcome, OAuthSubmitOutcome } from '$lib/types';
  import { normalizeConnectionName, autoKeyNamePreview, signedInToolListUnreadableNotice, signedInErrorNotice } from '$lib/connectionsHelpers';

  interface Props {
    existingNames: string[];
    unboundSecrets: SecretSummary[];
    allSecretNames?: string[];
    onDone: (created: ConnectionSummary, opts: { reviewTools: boolean }) => void;
    onCancel: () => void;
  }
  let { existingNames, unboundSecrets, allSecretNames = [], onDone, onCancel }: Props = $props();

  type Step = 'name' | 'key' | 'oauth-consent' | 'oauth-waiting' | 'oauth-error' | 'oauth-client-id' | 'done';
  let step = $state<Step>('name');
  let checking = $state(false);

  let name = $state('');
  let address = $state('');
  let nameError = $state<string | null>(null);
  let addressError = $state<string | null>(null);
  let nameInput: HTMLInputElement | null = $state(null);

  // Step 2 (oauth sign-in, design screens 4-8, build PR 3 piece 7, #553).
  // `oauthConnectionId` is set once a sign-in reaches ruling 12's
  // RequiresPastedClientId pause (screen 7) — the SAME provisional
  // connection id every later submit/retry on that screen reuses.
  // `connectionOauthSignInStart` itself never reuses an id — every call
  // inserts a brand-new row (ruling 2).
  let oauthConnectionId = $state<string | null>(null);
  let oauthStarting = $state(false);
  let oauthError = $state<string | null>(null);
  let oauthClientId = $state('');
  let oauthClientSecret = $state('');
  let oauthClientSecretShow = $state(false);
  let oauthClientIdError = $state<string | null>(null);
  let oauthSubmitting = $state(false);
  // Ruling 2's static, port-less redirect address (`PANE_STATIC_
  // REDIRECT_URI`, `mcp_oauth.rs`) — screen 7's displayed value is this
  // exact constant, never the live ephemeral-port address, by design
  // (RFC 8252 §7.3's loopback port-wildcard matching).
  const OAUTH_STATIC_REDIRECT_URI = 'http://127.0.0.1/callback';

  // Step 2 (key).
  let keySourceKind = $state<'new' | 'existing'>('new');
  let newKeyValue = $state('');
  let newKeyShowValue = $state(false);
  let existingSecretId = $state('');
  let keyError = $state<string | null>(null);
  let creating = $state(false);

  // Step 3 (done).
  let created = $state<ConnectionSummary | null>(null);
  let createdToolStats = $state({ reads: 0, acts: 0, deletes: 0, total: 0 });

  $effect(() => {
    if (unboundSecrets.length > 0 && !existingSecretId) {
      existingSecretId = unboundSecrets[0].id;
    }
  });

  void tick().then(() => nameInput?.focus());

  const autoKeyName = $derived(autoKeyNamePreview(name.trim() || 'Connection', allSecretNames));

  function localValidate(): boolean {
    const nameCheck = normalizeConnectionName(name);
    if (!nameCheck.ok) {
      nameError = nameCheck.error;
    } else if (existingNames.some((n) => n.toLowerCase() === nameCheck.value.toLowerCase())) {
      nameError = `A connection named "${nameCheck.value}" already exists.`;
    } else {
      nameError = null;
    }

    const trimmedAddress = address.trim();
    if (!trimmedAddress.startsWith('https://')) {
      addressError = 'Pane only connects to https addresses on the public internet.';
    } else {
      addressError = null;
    }

    return nameError === null && addressError === null;
  }

  async function submitNameAddress() {
    if (checking) return;
    if (!localValidate()) return;

    checking = true;
    try {
      await connectionCheckNameAndAddress(name.trim(), address.trim());
    } catch (e) {
      checking = false;
      const message = e instanceof Error ? e.message : String(e);
      if (/already exists\.$/.test(message)) {
        nameError = message;
      } else {
        addressError = message;
      }
      return;
    }

    try {
      const outcome: ProbeOutcome = await connectionProbeAddress(address.trim());
      checking = false;
      switch (outcome) {
        case 'NoAuthNeeded':
          await finishCreate({ kind: 'None' });
          break;
        case 'ApiKeyRequired':
          step = 'key';
          keyError = null;
          creating = false;
          break;
        case 'OAuthRequired':
          // Build PR 3 piece 7 (#553): screen 4, the real sub-flow —
          // ruling 14's old inline notice (build PR 2) only ever stood in
          // for this until the sign-in commands existed.
          step = 'oauth-consent';
          break;
        case 'Unreachable':
          addressError = "Pane couldn't reach this address.";
          break;
        case 'TimedOut':
          addressError = 'This address took too long to respond.';
          break;
        case 'Moved':
          addressError = 'This address has moved. Update it and try again.';
          break;
        case 'NotMcp':
          addressError = "This address didn't answer like an MCP service.";
          break;
      }
    } catch (e) {
      checking = false;
      addressError = e instanceof Error ? e.message : String(e);
    }
  }

  /** Shared by the api_key path's `connection_create` (screen 13) and
   *  the oauth path's `Signed`/pasted-client-id completions (screen 8) —
   *  one function, not two copies of the same tool-stats fetch. */
  async function completeWithSummary(summary: ConnectionSummary) {
    created = summary;
    try {
      const detail = await connectionDetail(summary.id);
      createdToolStats = {
        reads: detail.tools.filter((t) => t.label === 'reads').length,
        acts: detail.tools.filter((t) => t.label === 'acts').length,
        deletes: detail.tools.filter((t) => t.label === 'deletes').length,
        total: detail.tools.length,
      };
    } catch (detailErr) {
      // Screen 8/13 still shows a sensible total even if the breakdown
      // fetch itself fails — never block "connected"/"is connected" on a
      // second call.
      createdToolStats = { reads: 0, acts: 0, deletes: 0, total: summary.tool_count };
      console.error('[AddConnectionFlow] connectionDetail (for tool breakdown) failed:', detailErr);
    }
    step = 'done';
  }

  async function finishCreate(keySource: { kind: 'None' } | { kind: 'NewKey'; value: string } | { kind: 'ExistingSecret'; secret_id: string }) {
    creating = true;
    keyError = null;
    try {
      const summary = await connectionCreate(name.trim(), address.trim(), keySource);
      await completeWithSummary(summary);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (step === 'key') {
        keyError = message;
      } else {
        addressError = message;
      }
    } finally {
      creating = false;
    }
  }

  /** Screen 4's "Sign in with your browser" AND screen 6's "Try again" —
   *  the same call, re-driven from scratch (`connection_oauth_sign_in_
   *  start` always inserts a brand-new provisional row, ruling 2; there
   *  is nothing from a prior failed attempt to resume here). Screen 5 is
   *  shown for this whole call's duration — it is one long await, not a
   *  polled status. */
  async function startOauthSignIn() {
    if (oauthStarting) return;
    oauthStarting = true;
    oauthError = null;
    step = 'oauth-waiting';
    try {
      const outcome: OAuthSignInOutcome = await connectionOauthSignInStart(name.trim(), address.trim());
      if (outcome.kind === 'Signed') {
        await completeWithSummary(outcome.connection);
      } else {
        // Ruling 12: not a failure — screen 7, same provisional connection.
        oauthConnectionId = outcome.connection_id;
        oauthClientId = '';
        oauthClientSecret = '';
        oauthClientSecretShow = false;
        oauthClientIdError = null;
        step = 'oauth-client-id';
      }
    } catch (e) {
      // Ruling 14's five strings, or ruling 4's discovery-failure copy —
      // already the exact user-facing text (`SignInError::user_message`/
      // `OAuthDiscoveryError::user_message`), never reformatted here.
      oauthError = e instanceof Error ? e.message : String(e);
      step = 'oauth-error';
    } finally {
      oauthStarting = false;
    }
  }

  /** Screen 5's Cancel. Fire-and-forget on purpose: the outstanding
   *  `startOauthSignIn` await above is the one source of truth for the
   *  step transition — it resolves with `SignInError::Cancelled`'s own
   *  message and lands on screen 6 through that same catch block, never
   *  a second, racing transition fired from here. */
  async function cancelOauthSignIn() {
    try {
      await connectionOauthSignInCancel();
    } catch (e) {
      console.error('[AddConnectionFlow] connectionOauthSignInCancel failed:', e);
    }
  }

  function backToName() {
    step = 'name';
    oauthError = null;
  }

  function backToOauthConsent() {
    step = 'oauth-consent';
    oauthClientIdError = null;
  }

  function resetOauthState() {
    oauthConnectionId = null;
    oauthError = null;
    oauthClientId = '';
    oauthClientSecret = '';
    oauthClientSecretShow = false;
    oauthClientIdError = null;
    oauthStarting = false;
  }

  /** Screen 7's "Continue to sign-in" (ruling 12's pasted route).
   *
   *  Reads `OAuthSubmitOutcome` (ruling 2, screens follow-up round,
   *  #553, 2026-12-03) — the structured outcome replaces the OLD plain
   *  `ConnectionSummary`-on-success / bare-error-string-on-failure shape
   *  this function used to pattern-match, including the removed
   *  `"Connection not found."` text-sniffing workaround that used to
   *  stand in for "did this submit roll the connection back" (see this
   *  piece's own prior handoff). `retryable` and `connection_survived`
   *  are two independent facts (session A mutation-tested their
   *  independence specifically — a failure that is not retryable can
   *  still report `connection_survived: true`) — each is read for its
   *  own purpose below, never inferred from the other. */
  async function submitOauthClientId() {
    if (oauthSubmitting || !oauthConnectionId) return;
    oauthSubmitting = true;
    oauthClientIdError = null;
    try {
      const outcome: OAuthSubmitOutcome = await connectionOauthSignInSubmitPastedClientId(
        oauthConnectionId,
        oauthClientId.trim(),
        oauthClientSecret.trim() ? oauthClientSecret.trim() : null,
      );
      if (outcome.kind === 'Signed') {
        await completeWithSummary(outcome.connection);
      } else if (outcome.retryable) {
        // Ruling 1 (previous round, #553, 2026-12-03): a rejected or
        // mistyped client id stays on screen 7, retryable, against the
        // SAME connection — never rolled back to screen 1. `retryable`
        // alone governs this screen's routing; every failure the backend
        // marks retryable also reports `connection_survived: true`, but
        // this branch is keyed on `retryable` itself, not derived from
        // `connection_survived`. `outcome.message` is already the ruled
        // copy — shown verbatim, never reformatted.
        oauthClientIdError = outcome.message;
      } else {
        // Not retryable — this exact submit against this exact connection
        // has nothing left to retry against, whether or not the row
        // itself survived (`connection_survived` distinguishes a genuine
        // rollback from a defensive-only "this row was never going to
        // work" case — see `connection_oauth_sign_in_submit_pasted_client_id_via`'s
        // own doc comment — but either way there is no in-place retry to
        // offer here, so both land back on screen 1). `outcome.message`
        // is the ruled copy, shown verbatim.
        resetOauthState();
        addressError = outcome.message;
        step = 'name';
      }
    } catch (e) {
      // Whatever's left after `OAuthSubmitOutcome` covers every named
      // sign-in failure above — a genuinely unexpected error (e.g. a DB
      // failure), not a sign-in outcome at all.
      oauthClientIdError = e instanceof Error ? e.message : String(e);
    } finally {
      oauthSubmitting = false;
    }
  }

  async function submitKey() {
    if (creating) return;
    if (keySourceKind === 'new') {
      if (newKeyValue.trim().length < 8) {
        keyError = 'A key must be at least 8 characters.';
        return;
      }
      await finishCreate({ kind: 'NewKey', value: newKeyValue.trim() });
    } else {
      if (!existingSecretId) {
        keyError = 'Choose a secret.';
        return;
      }
      await finishCreate({ kind: 'ExistingSecret', secret_id: existingSecretId });
    }
  }

  function backFromKey() {
    step = 'name';
    keyError = null;
  }

  function addressOrigin(raw: string): string {
    try {
      const u = new URL(raw);
      return `${u.protocol}//${u.host}`;
    } catch {
      return raw || 'this address';
    }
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
</script>

<div class="dialog-backdrop" role="button" tabindex="-1" onclick={onCancel} onkeydown={() => {}}></div>

{#if step === 'name'}
  <div role="dialog" aria-label="Add connection, name and address" class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitNameAddress, onCancel)} data-testid="add-connection-dialog">
    <div>
      <div class="step-label">Step 1 of 3</div>
      <div class="dialog-title">Add connection</div>
    </div>
    <div class="field">
      <label for="add-conn-name">Name</label>
      <input id="add-conn-name" type="text" placeholder="GitHub" bind:value={name} bind:this={nameInput} class:error-input={nameError !== null} data-testid="add-connection-name-input" />
      {#if nameError}
        <div class="field-error" role="alert">{nameError}</div>
      {:else}
        <div class="field-hint">What you and your agents call it.</div>
      {/if}
    </div>
    <div class="field">
      <label for="add-conn-address">Address</label>
      <input id="add-conn-address" type="url" placeholder="https://" bind:value={address} class:error-input={addressError !== null} data-testid="add-connection-address-input" />
      {#if checking}
        <div class="field-status" role="status">Checking what this service needs…</div>
      {:else if addressError}
        <div class="field-error" role="alert">{addressError}</div>
      {:else}
        <div class="field-hint">The service's MCP address. It must start with https.</div>
      {/if}
    </div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={checking} onclick={onCancel}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={checking} onclick={submitNameAddress} data-testid="add-connection-continue-btn">{checking ? 'Checking…' : 'Continue'}</button>
    </div>
  </div>
{:else if step === 'key'}
  <div role="dialog" aria-label={`Add connection, ${keySourceKind === 'new' ? 'paste a key' : 'use a saved secret'}`} class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitKey, backFromKey)} data-testid="add-connection-key-dialog">
    <div>
      <div class="step-label">Step 2 of 3</div>
      <div class="dialog-title">{name} needs a key</div>
    </div>
    <div class="form-notice">Pane sends this only to {addressOrigin(address)}. That service can act as you within whatever this key allows.</div>
    <div class="radio-group">
      <label class="radio-label">
        <input type="radio" name="key-source" checked={keySourceKind === 'new'} onchange={() => (keySourceKind = 'new')} />
        Paste a new key
      </label>
      <label class="radio-label">
        <input type="radio" name="key-source" checked={keySourceKind === 'existing'} onchange={() => (keySourceKind = 'existing')} />
        Use a secret I already saved
      </label>
    </div>
    {#if keySourceKind === 'new'}
      <div class="field">
        <label for="add-conn-key">Key</label>
        <div class="value-row">
          <input id="add-conn-key" type={newKeyShowValue ? 'text' : 'password'} bind:value={newKeyValue} class:error-input={keyError !== null} data-testid="add-connection-key-input" />
          <button type="button" aria-pressed={newKeyShowValue} class="show-btn" onclick={() => (newKeyShowValue = !newKeyShowValue)}>{newKeyShowValue ? 'Hide' : 'Show'}</button>
        </div>
        {#if keyError}
          <div class="field-error" role="alert" data-testid="add-connection-key-error">{keyError}</div>
        {:else}
          <div class="field-hint">Saved to your system keychain as a secret named "{autoKeyName}". After saving it can't be viewed again.</div>
        {/if}
      </div>
    {:else}
      <div class="field">
        <label for="add-conn-secret">Secret</label>
        <select id="add-conn-secret" bind:value={existingSecretId} data-testid="add-connection-secret-select">
          {#each unboundSecrets as s (s.id)}
            <option value={s.id}>{s.name}</option>
          {/each}
        </select>
        <div class="field-hint">Only secrets not used by another connection are listed. Once chosen, this secret works for {name} and nowhere else.</div>
        {#if keyError}<div class="field-error" role="alert">{keyError}</div>{/if}
      </div>
    {/if}
    <details class="how-sent">
      <summary>How the key is sent</summary>
      <div class="how-sent-body">The standard way: the header <span class="mono">Authorization: Bearer</span>. Services that need a different way aren't supported yet.</div>
    </details>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={creating} onclick={backFromKey}>Back</button>
      <button class="dialog-btn save-btn" disabled={creating} onclick={submitKey} data-testid="add-connection-save-btn">{creating ? 'Connecting…' : 'Save and test'}</button>
    </div>
  </div>
{:else if step === 'oauth-consent'}
  <!-- Design screen 4 (signin-design.html), build PR 3 piece 7, #553. -->
  <div role="dialog" aria-label="Add connection, sign in" class="dialog" tabindex="-1" onkeydown={dialogKeydown(startOauthSignIn, backToName)} data-testid="add-connection-oauth-consent-dialog">
    <div>
      <div class="step-label">Step 2 of 3</div>
      <div class="dialog-title">{name} uses sign-in</div>
    </div>
    <div class="form-notice">Pane sends your sign-in only to {address.trim()}. That service can act as you within whatever you approve on its page.</div>
    <div class="section-desc">Your browser opens {name}'s own sign-in page. You sign in there and approve what Pane may do. Pane never sees your password.</div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" onclick={backToName} data-testid="add-connection-oauth-back-btn">Back</button>
      <button class="dialog-btn save-btn" onclick={startOauthSignIn} data-testid="add-connection-oauth-start-btn">Sign in with your browser</button>
    </div>
  </div>
{:else if step === 'oauth-waiting'}
  <!-- Design screen 5. Matt's ruling 1 (screens follow-up round 2,
       #553, 2026-12-03) drops "Open the sign-in page again" rather than
       building it — it had no backend command behind it (none of
       connection_oauth_sign_in_start/_cancel/_submit_pasted_client_id
       re-opens anything) and was rendered inert, flagged in piece 7's
       own handoff. signin-design.html's own screen 5 image is updated
       to match (the button is gone there too, not just here). -->
  <div role="dialog" aria-label="Add connection, waiting for sign-in" class="dialog" tabindex="-1" onkeydown={dialogKeydown(() => {}, cancelOauthSignIn)} data-testid="add-connection-oauth-waiting-dialog">
    <div>
      <div class="step-label">Step 2 of 3</div>
      <div class="dialog-title">Finish signing in to {name}</div>
    </div>
    <div class="status-notice" role="status">Waiting for you to finish in your browser…</div>
    <div class="section-desc">When you approve on {name}'s page, this window continues by itself. The wait ends after 5 minutes.</div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" onclick={cancelOauthSignIn} data-testid="add-connection-oauth-cancel-btn">Cancel</button>
      <button class="dialog-btn save-btn" disabled data-testid="add-connection-oauth-waiting-btn">Waiting…</button>
    </div>
  </div>
{:else if step === 'oauth-error'}
  <!-- Design screen 6 — screen 4's own template, plus whichever message
       connection_oauth_sign_in_start rejected with (ruling 14's five
       strings, or ruling 4's discovery-failure copy), verbatim. -->
  <div role="dialog" aria-label="Add connection, sign-in did not finish" class="dialog" tabindex="-1" onkeydown={dialogKeydown(startOauthSignIn, backToName)} data-testid="add-connection-oauth-error-dialog">
    <div>
      <div class="step-label">Step 2 of 3</div>
      <div class="dialog-title">{name} uses sign-in</div>
    </div>
    <div class="form-notice">Pane sends your sign-in only to {address.trim()}. That service can act as you within whatever you approve on its page.</div>
    <div class="error-notice" role="alert" data-testid="add-connection-oauth-error">{oauthError}</div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" onclick={backToName} data-testid="add-connection-oauth-back-btn">Back</button>
      <button class="dialog-btn save-btn" onclick={startOauthSignIn} data-testid="add-connection-oauth-retry-btn">Try again</button>
    </div>
  </div>
{:else if step === 'oauth-client-id'}
  <!-- Design screen 7, ruling 12's pasted route. A rejected/mistyped id
       (ruling 1) re-renders this SAME screen with `oauthClientIdError`
       set — there is no separate design image for that state; screen 7's
       own baseline is this screen's default (no-error) render. -->
  <div role="dialog" aria-label="Add connection, paste an app ID" class="dialog" tabindex="-1" onkeydown={dialogKeydown(submitOauthClientId, backToOauthConsent)} data-testid="add-connection-oauth-client-id-dialog">
    <div>
      <div class="step-label">Step 2 of 3</div>
      <div class="dialog-title">{name} needs an app ID first</div>
    </div>
    <div class="section-desc">This service doesn't let Pane introduce itself automatically. Create an app in the service's developer settings, then paste what it gives you.</div>
    {#if oauthClientIdError}
      <div class="error-notice" role="alert" data-testid="add-connection-oauth-client-id-error">{oauthClientIdError}</div>
    {/if}
    <div class="field">
      <label for="add-conn-oauth-client-id">Client ID</label>
      <input id="add-conn-oauth-client-id" type="text" placeholder="From the service's developer settings" bind:value={oauthClientId} data-testid="add-connection-oauth-client-id-input" />
    </div>
    <div class="field">
      <label for="add-conn-oauth-client-secret">Client secret (if the service gave you one)</label>
      <div class="value-row">
        <input id="add-conn-oauth-client-secret" type={oauthClientSecretShow ? 'text' : 'password'} bind:value={oauthClientSecret} data-testid="add-connection-oauth-client-secret-input" />
        <button type="button" aria-pressed={oauthClientSecretShow} class="show-btn" onclick={() => (oauthClientSecretShow = !oauthClientSecretShow)}>{oauthClientSecretShow ? 'Hide' : 'Show'}</button>
      </div>
      <div class="field-hint">Saved to your system keychain. After saving it can't be viewed again.</div>
    </div>
    <div class="field">
      <label for="add-conn-oauth-redirect">Return address to enter there</label>
      <input id="add-conn-oauth-redirect" type="text" readonly value={OAUTH_STATIC_REDIRECT_URI} data-testid="add-connection-oauth-redirect-input" />
      <div class="field-hint">Copy this into the service's settings where it asks for a redirect or callback address.</div>
    </div>
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={oauthSubmitting} onclick={backToOauthConsent} data-testid="add-connection-oauth-client-id-back-btn">Back</button>
      <button class="dialog-btn save-btn" disabled={oauthSubmitting} onclick={submitOauthClientId} data-testid="add-connection-oauth-client-id-submit-btn">{oauthSubmitting ? 'Connecting…' : 'Continue to sign-in'}</button>
    </div>
  </div>
{:else if step === 'done' && created}
  <div role="dialog" aria-label="Add connection, connected" class="dialog" tabindex="-1" data-testid="add-connection-done-dialog">
    <div>
      <div class="step-label">Step 3 of 3</div>
      <div class="dialog-title">{created.tool_list_unreadable || created.status === 'error' ? `${created.name} is signed in` : `${created.name} is connected`}</div>
    </div>
    {#if created.tool_list_unreadable}
      <!-- #719: sign-in worked but the tool list could not be read. Not
           "found 0 tools", and no counters, which would read as zero. -->
      <div class="error-notice" role="status" data-testid="add-connection-tool-list-unreadable">{signedInToolListUnreadableNotice(created.name)}</div>
    {:else if created.status === 'error'}
      <!-- §41.5 v21 (#811): signed in, but left in error for another
           reason. The stored reason, no counters. -->
      <div class="error-notice" role="status" data-testid="add-connection-signed-in-error">{signedInErrorNotice(created)}</div>
    {:else}
      <!-- Design screen 8 (oauth) vs screen 13 (api_key) differ in this
           ONE line only — branched on `created.auth_type`, never a second
           copy of the stats row/section-desc below, which are identical
           text in both design images. -->
      <div class="success-notice">{created.auth_type === 'oauth' ? `You're signed in. Pane found ${createdToolStats.total} ${createdToolStats.total === 1 ? 'tool' : 'tools'}.` : `The key worked. Pane found ${createdToolStats.total} ${createdToolStats.total === 1 ? 'tool' : 'tools'}.`}</div>
      <div class="stats-row">
        <div class="stat-card"><div class="stat-num">{createdToolStats.reads}</div><div class="stat-label">Reads</div></div>
        <div class="stat-card"><div class="stat-num amber-text">{createdToolStats.acts}</div><div class="stat-label">Acts</div></div>
        <div class="stat-card"><div class="stat-num red-text">{createdToolStats.deletes}</div><div class="stat-label">Deletes</div></div>
      </div>
      <div class="section-desc">All {createdToolStats.total} are on. Any agent in any session can use them. You can turn tools off or change their labels at any time.</div>
    {/if}
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" onclick={() => onDone(created!, { reviewTools: true })} data-testid="add-connection-review-tools-btn">Review tools</button>
      <button class="dialog-btn save-btn" onclick={() => onDone(created!, { reviewTools: false })} data-testid="add-connection-done-btn">Done</button>
    </div>
  </div>
{/if}

<style>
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
    width: 440px;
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

  .step-label {
    font-size: 11px;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.5);
    text-transform: uppercase;
    letter-spacing: 0.8px;
  }

  .dialog-title {
    font-size: 16px;
    font-weight: 600;
    margin-top: 4px;
  }

  .field label {
    display: block;
    font-size: 12px;
    font-weight: 500;
    color: rgba(255, 255, 255, 0.7);
    margin-bottom: 6px;
  }

  .field input,
  .field select {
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

  .field select {
    background-color: var(--bg-secondary);
    border: 1px solid var(--border-color);
    border-radius: 8px;
    padding: 10px 32px 10px 12px;
    font-size: 14px;
    color: var(--text-primary);
  }

  .field select:focus {
    border-color: var(--accent);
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

  .field-hint {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    line-height: 1.5;
    margin-top: 6px;
  }

  .field-error {
    font-size: 12px;
    color: #fca5a5;
    line-height: 1.5;
    margin-top: 6px;
  }

  .field-status {
    font-size: 12px;
    color: #A0A0A0;
    line-height: 1.5;
    margin-top: 6px;
  }

  .form-notice {
    padding: 10px 12px;
    background: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: 6px;
    font-size: 12px;
    color: #fcd34d;
    line-height: 1.5;
  }

  /* Design screen 6's alert box (also reused, unstyled difference, for
     screen 7's ruling-1 error state — no separate design image for
     that). */
  .error-notice {
    padding: 10px 12px;
    background: rgba(239, 68, 68, 0.08);
    border: 1px solid rgba(239, 68, 68, 0.25);
    border-radius: 6px;
    font-size: 12px;
    color: #fca5a5;
    line-height: 1.5;
  }

  /* Design screen 5's grey "waiting" status box. */
  .status-notice {
    padding: 10px 12px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 6px;
    font-size: 12px;
    color: #c9c9d2;
    line-height: 1.5;
  }

  .success-notice {
    padding: 10px 12px;
    background: rgba(0, 228, 228, 0.07);
    border: 1px solid rgba(0, 228, 228, 0.25);
    border-radius: 6px;
    font-size: 12px;
    color: #7df3f3;
    line-height: 1.5;
  }

  .stats-row {
    display: flex;
    gap: 8px;
  }

  .stat-card {
    flex: 1 1 0;
    padding: 12px;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 8px;
  }

  .stat-num {
    font-size: 20px;
    font-weight: 600;
    color: #e8e8ed;
  }

  .amber-text {
    color: #fcd34d;
  }

  .red-text {
    color: #fca5a5;
  }

  .stat-label {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 2px;
  }

  .section-desc {
    font-size: 13px;
    color: #A0A0A0;
    line-height: 1.5;
  }

  .radio-group {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .radio-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: #e8e8ed;
  }

  .radio-label input {
    accent-color: #00E4E4;
    margin: 0;
  }

  .how-sent {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
  }

  .how-sent summary {
    cursor: pointer;
  }

  .how-sent-body {
    margin-top: 8px;
    line-height: 1.5;
  }

  .mono {
    color: #e8e8ed;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
    flex-wrap: wrap;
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
</style>
