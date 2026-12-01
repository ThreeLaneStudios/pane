<!--
  AddConnectionFlow.svelte — Settings › Connections tab, Add connection
  (§41.2, §41.6, §41.8, ADR-0071, build PR 2, #553)

  Design screens 7 (name+address), 8 (errors), 9 (checking the address —
  same step-1 template, a grey status line in the error line's position
  per ruling 15, dialog height unchanged), 10 (paste a key), 11 (use a
  saved secret, ruling 5), 12 (key rejected), 13 (connected). The API-key
  branch only — OAuth (a "Sign in" button on this same screen) is PR 3's
  addition; ruling 14's inline sign-in-not-supported line stands in for
  it here, on step 1, never a separate screen.

  Ruling 4: the key header/scheme (`Authorization: Bearer`) is fixed, not
  editable — the "How the key is sent" disclosure states this, it is
  never a form field.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import { connectionCheckNameAndAddress, connectionProbeAddress, connectionCreate, connectionDetail } from '$lib/api';
  import type { SecretSummary, ConnectionSummary, ProbeOutcome } from '$lib/types';
  import { normalizeConnectionName, autoKeyNamePreview } from '$lib/connectionsHelpers';

  interface Props {
    existingNames: string[];
    unboundSecrets: SecretSummary[];
    allSecretNames?: string[];
    onDone: (created: ConnectionSummary, opts: { reviewTools: boolean }) => void;
    onCancel: () => void;
  }
  let { existingNames, unboundSecrets, allSecretNames = [], onDone, onCancel }: Props = $props();

  type Step = 'name' | 'key' | 'done';
  let step = $state<Step>('name');
  let checking = $state(false);

  let name = $state('');
  let address = $state('');
  let nameError = $state<string | null>(null);
  let addressError = $state<string | null>(null);
  let oauthNotice = $state(false);
  let nameInput: HTMLInputElement | null = $state(null);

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
    oauthNotice = false;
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
          // Ruling 14: one inline line, nothing saved, no separate screen.
          oauthNotice = true;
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

  async function finishCreate(keySource: { kind: 'None' } | { kind: 'NewKey'; value: string } | { kind: 'ExistingSecret'; secret_id: string }) {
    creating = true;
    keyError = null;
    try {
      const summary = await connectionCreate(name.trim(), address.trim(), keySource);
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
        // Screen 13 still shows a sensible total even if the breakdown
        // fetch itself fails — never block "connected" on a second call.
        createdToolStats = { reads: 0, acts: 0, deletes: 0, total: summary.tool_count };
        console.error('[AddConnectionFlow] connectionDetail (for tool breakdown) failed:', detailErr);
      }
      step = 'done';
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
    {#if oauthNotice}
      <div class="form-notice" data-testid="oauth-notice">This service uses sign-in, which Pane doesn't support yet.</div>
    {/if}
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
{:else if step === 'done' && created}
  <div role="dialog" aria-label="Add connection, connected" class="dialog" tabindex="-1" data-testid="add-connection-done-dialog">
    <div>
      <div class="step-label">Step 3 of 3</div>
      <div class="dialog-title">{created.name} is connected</div>
    </div>
    <div class="success-notice">The key worked. Pane found {createdToolStats.total} {createdToolStats.total === 1 ? 'tool' : 'tools'}.</div>
    <div class="stats-row">
      <div class="stat-card"><div class="stat-num">{createdToolStats.reads}</div><div class="stat-label">Reads</div></div>
      <div class="stat-card"><div class="stat-num amber-text">{createdToolStats.acts}</div><div class="stat-label">Acts</div></div>
      <div class="stat-card"><div class="stat-num red-text">{createdToolStats.deletes}</div><div class="stat-label">Deletes</div></div>
    </div>
    <div class="section-desc">All {createdToolStats.total} are on. Any agent in any session can use them. You can turn tools off or change their labels at any time.</div>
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
