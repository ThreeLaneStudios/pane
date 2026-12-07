<!--
  SecretsPanel.svelte — Settings › Connections tab, Secrets list
  (§41.1, §41.8, ADR-0071, build PR 1, #553)

  Self-contained child component mounted inside Settings.svelte's new
  `{#if activeTab === 'connections'}` block — same shape as
  ProviderConnectionsPanel.svelte (§4.2 of Reed's PR 1 scope): a standalone
  component, not markup inlined into Settings.svelte, with its own scoped
  styles (not reliant on Settings.svelte's `.seg-btn`/`.btn` classes, same
  reasoning ProviderConnectionCard.svelte's own module comment gives for
  doing the same).

  Every colour/size/spacing value below is copied verbatim from the
  approved design (`docs/design/connections/secrets-list-design.html`,
  11 screens, itself copied from live Settings at main 605cc1f). The copy
  on each screen is the copy this component ships, verbatim.

  Write-only, mirroring the backend (§41.1): no value a user typed is ever
  sent anywhere except the one `secrets_add`/`secrets_replace` call that
  stores it, and nothing this component holds in memory after a successful
  save is ever displayed again — `addValue`/`replaceValue` are cleared
  immediately on dialog close either way.

  PR 1 scope note, corrected in piece 7 (#553, signin-design.html screen
  1): PR 1 rendered the fixed strings "Not used by a connection yet" and
  "Last used: never" on every row, literally, because every secret PR 1
  could create was in exactly that state. Build PR 2 (Reed's PR 2 scope
  audit §1.3) derived "Used by <connection>" from `connection_name`/
  `bound_origin` once real binding existed, but its own "Last used" line
  was left as the literal PR 1 string — confirmed wrong against BOTH
  `connections-design.html` (line 100: "Last used: 2 hours ago" for a
  bound, used secret) and `signin-design.html` ("Last used: Nov 30,
  2026"/"Last used: 2 hours ago") by direct read of both files, not
  assumed. Fixed here: derived from `secret.last_used_at` via the same
  `lastUsedLabel` every connection screen already uses (relative under
  24h, absolute beyond — secrets section always prefixes "Last used: ",
  unlike the connections list's own colon-only-for-never convention;
  confirmed by reading every occurrence in both design files, not
  assumed). `connections-design.html`'s OWN already-committed baseline
  (`01-connections-and-secrets-webkit-darwin.png`, PR 2) still shows the
  old, wrong "never" text and needs regenerating to match its own design
  now that this is fixed — flagged in this session's handoff, not
  silently left stale.
-->

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { secretsList, secretsAdd, secretsReplace, secretsRename, secretsDelete } from '$lib/api';
  import type { SecretSummary } from '$lib/types';
  import { lastUsedLabel } from '$lib/connectionsHelpers';
  import ConfirmDialog from './ConfirmDialog.svelte';

  const SHORT_VALUE_ERROR = 'A secret must be at least 8 characters.';
  const MIN_SECRET_LENGTH = 8;

  let secrets = $state<SecretSummary[]>([]);
  let loading = $state(true);
  let loadError = $state('');

  // ── Add dialog ──────────────────────────────────────────────────────────
  let showAdd = $state(false);
  let addName = $state('');
  let addValue = $state('');
  let addShowValue = $state(false);
  let addNameError = $state<string | null>(null);
  let addValueError = $state<string | null>(null);
  let addFormError = $state<string | null>(null); // generic failure (design screen 8)
  let addSaving = $state(false);
  let addNameInput: HTMLInputElement | null = $state(null);

  // ── Replace dialog ──────────────────────────────────────────────────────
  let replaceTarget = $state<SecretSummary | null>(null);
  let replaceValue = $state('');
  let replaceShowValue = $state(false);
  let replaceValueError = $state<string | null>(null);
  let replaceFormError = $state<string | null>(null);
  let replaceSaving = $state(false);
  let replaceValueInput: HTMLInputElement | null = $state(null);

  // ── Rename dialog ────────────────────────────────────────────────────────
  let renameTarget = $state<SecretSummary | null>(null);
  let renameName = $state('');
  let renameNameError = $state<string | null>(null);
  let renameFormError = $state<string | null>(null);
  let renameSaving = $state(false);
  let renameNameInput: HTMLInputElement | null = $state(null);

  // ── Delete confirm ───────────────────────────────────────────────────────
  let deleteTarget = $state<SecretSummary | null>(null);
  let deleteSaving = $state(false);
  let deleteError = $state<string | null>(null);

  onMount(() => {
    void loadSecrets();
  });

  async function loadSecrets() {
    loading = true;
    loadError = '';
    try {
      // Design ruling 4: newest first — the backend already orders by
      // created_at DESC; no re-sort needed here.
      secrets = await secretsList();
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
      console.error('[SecretsPanel] loadSecrets failed:', e);
    } finally {
      loading = false;
    }
  }

  // Piece 7 (#553, signin-design.html screen 1): a sign-in (oauth)
  // secret's own list-row label reads "Sign-in," not "OAuth" — the
  // literal shipped copy ("Sign-in · Used by Riverside ·
  // https://mcp.riverside.com"). Corrects the placeholder text an
  // earlier PR 3 piece shipped before this screen existed to check it
  // against.
  function kindLabel(kind: string): string {
    return kind === 'oauth' ? 'Sign-in' : 'API key';
  }

  function formatDate(iso: string): string {
    const d = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function nameCollides(name: string, excludeId: string | null): boolean {
    const lower = name.trim().toLowerCase();
    return secrets.some((s) => s.id !== excludeId && s.name.toLowerCase() === lower);
  }

  // ── Add dialog ──────────────────────────────────────────────────────────

  function openAdd() {
    addName = '';
    addValue = '';
    addShowValue = false;
    addNameError = null;
    addValueError = null;
    addFormError = null;
    addSaving = false;
    showAdd = true;
    // Design ruling 7: Add opens focused on Name.
    void tick().then(() => addNameInput?.focus());
  }

  function closeAdd() {
    showAdd = false;
    addName = '';
    addValue = '';
    addNameError = null;
    addValueError = null;
    addFormError = null;
  }

  /** Local, synchronous validation against the already-loaded list — lets
   *  both a name collision AND a short value be shown at once (design
   *  screen 4), instead of only discovering the collision after a round
   *  trip. Returns true if the form is valid enough to submit. */
  function validateAddForm(): boolean {
    const trimmedName = addName.trim();
    const trimmedValue = addValue.trim();

    addNameError = trimmedName.length === 0
      ? 'A secret needs a name.'
      : nameCollides(trimmedName, null)
        ? `A secret named "${trimmedName}" already exists.`
        : null;

    addValueError = trimmedValue.length < MIN_SECRET_LENGTH ? SHORT_VALUE_ERROR : null;

    return addNameError === null && addValueError === null;
  }

  async function submitAdd() {
    if (addSaving) return;
    if (!validateAddForm()) return;

    addFormError = null;
    addSaving = true;
    try {
      const created = await secretsAdd(addName.trim(), addValue.trim());
      secrets = [created, ...secrets];
      closeAdd();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // The backend's own validation (ruling 5.6) is the real gate; the
      // local pre-check above is best-effort immediate feedback. Route a
      // backend error back to the right field when recognizable, else
      // show it as the generic inline failure box (design screen 8).
      if (message === SHORT_VALUE_ERROR) {
        addValueError = message;
      } else if (/^A secret named ".*" already exists\.$/.test(message)) {
        addNameError = message;
      } else {
        addFormError = message;
      }
      console.error('[SecretsPanel] secrets_add failed:', e);
    } finally {
      addSaving = false;
    }
  }

  // ── Replace dialog ───────────────────────────────────────────────────────

  function openReplace(secret: SecretSummary) {
    replaceTarget = secret;
    replaceValue = '';
    replaceShowValue = false;
    replaceValueError = null;
    replaceFormError = null;
    replaceSaving = false;
    // Design ruling 7: Replace opens focused on the value field.
    void tick().then(() => replaceValueInput?.focus());
  }

  function closeReplace() {
    replaceTarget = null;
    replaceValue = '';
    replaceValueError = null;
    replaceFormError = null;
  }

  async function submitReplace() {
    if (!replaceTarget || replaceSaving) return;
    const trimmedValue = replaceValue.trim();
    if (trimmedValue.length < MIN_SECRET_LENGTH) {
      replaceValueError = SHORT_VALUE_ERROR;
      return;
    }
    replaceValueError = null;
    replaceFormError = null;
    replaceSaving = true;
    try {
      await secretsReplace(replaceTarget.id, trimmedValue);
      // Only updated_at is observable from the frontend; refresh from the
      // server so the row's displayed timestamp is authoritative.
      await loadSecrets();
      closeReplace();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message === SHORT_VALUE_ERROR) {
        replaceValueError = message;
      } else {
        replaceFormError = message;
      }
      console.error('[SecretsPanel] secrets_replace failed:', e);
    } finally {
      replaceSaving = false;
    }
  }

  // ── Rename dialog ─────────────────────────────────────────────────────────

  function openRename(secret: SecretSummary) {
    renameTarget = secret;
    renameName = secret.name;
    renameNameError = null;
    renameFormError = null;
    renameSaving = false;
    // Design ruling 7: Rename opens focused on Name.
    void tick().then(() => renameNameInput?.focus());
  }

  function closeRename() {
    renameTarget = null;
    renameName = '';
    renameNameError = null;
    renameFormError = null;
  }

  async function submitRename() {
    if (!renameTarget || renameSaving) return;
    const trimmedName = renameName.trim();
    if (trimmedName.length === 0) {
      renameNameError = 'A secret needs a name.';
      return;
    }
    if (nameCollides(trimmedName, renameTarget.id)) {
      renameNameError = `A secret named "${trimmedName}" already exists.`;
      return;
    }
    renameNameError = null;
    renameFormError = null;
    renameSaving = true;
    try {
      await secretsRename(renameTarget.id, trimmedName);
      await loadSecrets();
      closeRename();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/^A secret named ".*" already exists\.$/.test(message)) {
        renameNameError = message;
      } else {
        renameFormError = message;
      }
      console.error('[SecretsPanel] secrets_rename failed:', e);
    } finally {
      renameSaving = false;
    }
  }

  // ── Delete confirm ───────────────────────────────────────────────────────

  function openDelete(secret: SecretSummary) {
    deleteTarget = secret;
    deleteError = null;
    deleteSaving = false;
  }

  function closeDelete() {
    deleteTarget = null;
    deleteError = null;
  }

  async function confirmDelete() {
    if (!deleteTarget || deleteSaving) return;
    deleteSaving = true;
    deleteError = null;
    try {
      await secretsDelete(deleteTarget.id);
      secrets = secrets.filter((s) => s.id !== deleteTarget?.id);
      closeDelete();
    } catch (e) {
      deleteError = e instanceof Error ? e.message : String(e);
      console.error('[SecretsPanel] secrets_delete failed:', e);
    } finally {
      deleteSaving = false;
    }
  }

  // ── Shared dialog keyboard handling (design ruling 7) ────────────────────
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

<div class="secrets-panel" data-testid="secrets-panel">
  <div class="header-row">
    <div class="header-text">
      <div class="eyebrow">Secrets</div>
      <div class="description">
        Keys your agents' tools use to act on other services. Stored in your system keychain.
        Once saved, a value can't be viewed again, only replaced or deleted.
      </div>
    </div>
    {#if secrets.length > 0}
      <button class="add-btn" onclick={openAdd} data-testid="add-secret-btn">Add secret</button>
    {/if}
  </div>

  {#if loading}
    <div class="loading-state">Loading…</div>
  {:else if loadError}
    <div class="load-error" role="alert">Couldn't load secrets: {loadError}</div>
  {:else if secrets.length === 0}
    <div class="empty-state" data-testid="secrets-empty-state">
      <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"></circle><path d="M10.8 12.2 20 3"></path><path d="m17 6 2.5 2.5"></path><path d="m14 9 2 2"></path></svg>
      <div class="empty-title">No secrets yet</div>
      <div class="empty-desc">Add a key or token here, and your agents' tools can use it without ever seeing it.</div>
      <button class="add-btn empty-add-btn" onclick={openAdd} data-testid="add-secret-btn-empty">Add secret</button>
    </div>
  {:else}
    <div class="secrets-list" data-testid="secrets-list">
      {#each secrets as secret (secret.id)}
        <div class="secret-row" data-testid="secret-row">
          <div class="secret-main">
            <div class="secret-name" title={secret.name}>{secret.name}</div>
            <!-- Build PR 2 (Reed's PR 2 scope audit §1.3): a real bound_to
                 value for the first time — PR 1 only ever had
                 connection_id === null rows to show, so the fixed
                 "Not used by a connection yet" string was always true
                 then. A bound secret now shows "Used by <connection> ·
                 <origin>" (design screen 1), matching ConnectionsPanel's
                 own copy register. -->
            <div class="secret-meta">
              {kindLabel(secret.kind)} ·
              {#if secret.connection_name}
                Used by {secret.connection_name}{secret.bound_origin ? ` · ${secret.bound_origin}` : ''}
              {:else}
                Not used by a connection yet
              {/if}
            </div>
          </div>
          <div class="secret-dates">
            <div>Added {formatDate(secret.created_at)}</div>
            <div>Last used: {secret.last_used_at ? lastUsedLabel(secret.last_used_at) : 'never'}</div>
          </div>
          <div class="secret-actions">
            <button class="action-btn" onclick={() => openRename(secret)} data-testid="rename-secret-btn">Rename secret</button>
            {#if secret.kind !== 'oauth'}
              <!-- Piece 7 (#553, signin-design.html screen 1): a sign-in
                   secret's own row shows Rename/Delete only, no Replace
                   — confirmed by direct read of the design HTML (the
                   Riverside sign-in row has two buttons, the GitHub
                   token row has three). There is no "paste a new value"
                   action for a sign-in; replacing happens through
                   "Sign in again" on the connection itself. -->
              <button class="action-btn" onclick={() => openReplace(secret)} data-testid="replace-secret-btn">Replace</button>
            {/if}
            <button class="action-btn delete-btn" onclick={() => openDelete(secret)} data-testid="delete-secret-btn">Delete</button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <div class="backup-note">Secrets are never included in backups. After restoring Pane on another computer, you add them again.</div>
</div>

{#if showAdd}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={closeAdd} onkeydown={() => {}}></div>
  <div
    role="dialog"
    aria-label="Add secret dialog"
    class="dialog"
    tabindex="-1"
    onkeydown={dialogKeydown(submitAdd, closeAdd)}
    data-testid="add-secret-dialog"
  >
    <div class="dialog-title">Add secret</div>
    <div class="field">
      <label for="secret-add-name">Name</label>
      <input
        id="secret-add-name"
        type="text"
        bind:value={addName}
        bind:this={addNameInput}
        placeholder="GitHub token"
        class:error-input={addNameError !== null}
        data-testid="add-secret-name-input"
      />
      {#if addNameError}
        <div class="field-error" role="alert">{addNameError}</div>
      {:else}
        <div class="field-hint">A label only you see.</div>
      {/if}
    </div>
    <div class="field">
      <label for="secret-add-value">Value</label>
      <div class="value-row">
        <input
          id="secret-add-value"
          type={addShowValue ? 'text' : 'password'}
          bind:value={addValue}
          class:error-input={addValueError !== null}
          data-testid="add-secret-value-input"
        />
        <button type="button" aria-pressed={addShowValue} class="show-btn" onclick={() => (addShowValue = !addShowValue)}>
          {addShowValue ? 'Hide' : 'Show'}
        </button>
      </div>
      {#if addValueError}
        <div class="field-error" role="alert">{addValueError}</div>
      {:else}
        <div class="field-hint">At least 8 characters. You can show it while typing. After saving it can't be viewed again.</div>
      {/if}
    </div>
    {#if addFormError}
      <div class="form-error" role="alert" data-testid="add-secret-form-error">{addFormError}</div>
    {/if}
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={addSaving} onclick={closeAdd}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={addSaving} onclick={submitAdd} data-testid="add-secret-save-btn">
        {addSaving ? 'Saving…' : 'Save secret'}
      </button>
    </div>
  </div>
{/if}

{#if replaceTarget}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={closeReplace} onkeydown={() => {}}></div>
  <div
    role="dialog"
    aria-label="Replace secret dialog"
    class="dialog"
    tabindex="-1"
    onkeydown={dialogKeydown(submitReplace, closeReplace)}
    data-testid="replace-secret-dialog"
  >
    <div class="dialog-title">Replace "{replaceTarget.name}"</div>
    <div class="dialog-sub">The old value is removed as soon as you save. This can't be undone.</div>
    <div class="field">
      <label for="secret-replace-value">New value</label>
      <div class="value-row">
        <input
          id="secret-replace-value"
          type={replaceShowValue ? 'text' : 'password'}
          bind:value={replaceValue}
          bind:this={replaceValueInput}
          class:error-input={replaceValueError !== null}
          data-testid="replace-secret-value-input"
        />
        <button type="button" aria-pressed={replaceShowValue} class="show-btn" onclick={() => (replaceShowValue = !replaceShowValue)}>
          {replaceShowValue ? 'Hide' : 'Show'}
        </button>
      </div>
      {#if replaceValueError}
        <div class="field-error" role="alert">{replaceValueError}</div>
      {:else}
        <div class="field-hint">At least 8 characters. You can show it while typing. After saving it can't be viewed again.</div>
      {/if}
    </div>
    {#if replaceFormError}
      <div class="form-error" role="alert" data-testid="replace-secret-form-error">{replaceFormError}</div>
    {/if}
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={replaceSaving} onclick={closeReplace}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={replaceSaving} onclick={submitReplace} data-testid="replace-secret-save-btn">
        {replaceSaving ? 'Saving…' : 'Replace'}
      </button>
    </div>
  </div>
{/if}

{#if renameTarget}
  <div class="dialog-backdrop" role="button" tabindex="-1" onclick={closeRename} onkeydown={() => {}}></div>
  <div
    role="dialog"
    aria-label="Rename secret dialog"
    class="dialog"
    tabindex="-1"
    onkeydown={dialogKeydown(submitRename, closeRename)}
    data-testid="rename-secret-dialog"
  >
    <div class="dialog-title">Rename "{renameTarget.name}"</div>
    <div class="field">
      <label for="secret-rename-name">Name</label>
      <input
        id="secret-rename-name"
        type="text"
        bind:value={renameName}
        bind:this={renameNameInput}
        class:error-input={renameNameError !== null}
        data-testid="rename-secret-name-input"
      />
      {#if renameNameError}
        <div class="field-error" role="alert">{renameNameError}</div>
      {:else}
        <div class="field-hint">Only the label changes. The saved value stays the same.</div>
      {/if}
    </div>
    {#if renameFormError}
      <div class="form-error" role="alert" data-testid="rename-secret-form-error">{renameFormError}</div>
    {/if}
    <div class="dialog-actions">
      <button class="dialog-btn cancel-btn" disabled={renameSaving} onclick={closeRename}>Cancel</button>
      <button class="dialog-btn save-btn" disabled={renameSaving} onclick={submitRename} data-testid="rename-secret-save-btn">
        {renameSaving ? 'Saving…' : 'Rename'}
      </button>
    </div>
  </div>
{/if}

{#if deleteTarget}
  <!-- Design ruling 8 (PR 1) + screen 16 (PR 2, ruling 13): deleting a
       secret a connection USES is allowed — the connection becomes
       needs_reauth, not blocked. Same ConfirmDialog/#DC2626, different
       copy depending on whether a connection is bound. -->
  <ConfirmDialog
    title={`Delete "${deleteTarget.name}"?`}
    message={deleteTarget.connection_name
      ? `${deleteTarget.connection_name} uses this secret. Deleting it removes it from your system keychain, and ${deleteTarget.connection_name} stops working until you enter a new key. It can't be recovered.`
      : "This removes the secret from your system keychain. It can't be recovered."}
    confirmLabel={deleteSaving ? 'Deleting…' : 'Delete'}
    confirmColor="#DC2626"
    error={deleteError}
    onConfirm={confirmDelete}
    onCancel={closeDelete}
  />
{/if}

<style>
  .secrets-panel {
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
    max-width: 420px;
  }

  .empty-add-btn {
    margin-top: 6px;
  }

  .secrets-list {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    overflow: hidden;
  }

  .secret-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding: 14px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }

  .secret-row:last-child {
    border-bottom: none;
  }

  .secret-main {
    flex: 1 1 260px;
    min-width: 0;
  }

  .secret-name {
    font-size: 14px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .secret-meta {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    margin-top: 3px;
  }

  .secret-dates {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    line-height: 1.5;
  }

  .secret-actions {
    display: flex;
    gap: 8px;
  }

  .action-btn {
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.05);
    color: #e8e8ed;
    cursor: pointer;
  }

  .delete-btn {
    border: 1px solid rgba(255, 68, 68, 0.2);
    background: rgba(255, 68, 68, 0.1);
    color: #ff6b6b;
  }

  .backup-note {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.5);
    line-height: 1.5;
    margin-top: 12px;
  }

  /* ── Dialogs ──────────────────────────────────────────────────────────── */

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

  .dialog-sub {
    font-size: 13px;
    color: #A0A0A0;
    line-height: 1.5;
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
</style>
