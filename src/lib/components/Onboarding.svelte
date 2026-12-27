<script lang="ts">
  /**
   * First-run setup, #1305, spec `docs/spec/onboarding.md` §6.1.4 to §6.6: Welcome, then Connect,
   * then the Pane Help session. This file holds Welcome, the backup restore, and the hand-off.
   * `OnboardingConnect.svelte` holds the provider, key, and model, and `OnboardingOpenClaw.svelte`
   * holds the gateway pairing.
   */
  import { invoke } from '@tauri-apps/api/core';
  import * as api from '$lib/api';
  import { openHelpTour } from '$lib/services/openHelpTour';
  import { refreshHelpTour } from '$lib/stores/helpTour';
  import OnboardingConnect from './OnboardingConnect.svelte';

  let { onComplete }: { onComplete: () => void } = $props();

  /** `checking` draws nothing, so no screen flashes by before the first one is known. */
  let screen = $state<'checking' | 'welcome' | 'connect'>('checking');
  /** Only a fresh install gets Welcome: a restore replaces everything, so it is never offered over data. */
  let isFresh = $state(false);

  $effect(() => {
    void openFirstScreen();
  });

  async function openFirstScreen() {
    try {
      isFresh = await invoke<boolean>('check_fresh_install');
    } catch (e) {
      console.error('[ONBOARD] Failed to check for a fresh install, so no restore is offered:', e);
      isFresh = false;
    }
    screen = isFresh ? 'welcome' : 'connect';
  }

  // ── Hand-off ───────────────────────────────────────────────────────────────

  let starting = $state(false);
  let startError = $state('');

  /**
   * Starts the tour and opens it. `hold` starts it but stays on the screen, and calling again without
   * `hold` lands: a start that has run returns the same tour. Resolves false when it failed.
   */
  async function start(runtimeType: string, model: string, hold = false): Promise<boolean> {
    if (starting) return false;
    starting = true;
    startError = '';
    try {
      const tour = await api.helpTourStart(runtimeType, model);
      // An existing install gets no tour and no flags, so setup is marked complete here, or it would return at every launch.
      if (!tour) await invoke('set_ai_setting', { key: 'onboarding_completed', value: 'true' });
      if (hold) return true;
      if (tour) await openHelpTour(tour);
      // ChatSidebar's greeting. It skips a tour, whose start has set `greeting_sent`.
      window.dispatchEvent(new CustomEvent('pane-onboarding-complete'));
      onComplete();
      return true;
    } catch (e) {
      console.error('[ONBOARD] Could not start Pane Help:', e);
      startError = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      starting = false;
    }
  }

  // ── Restore (§6.1.4) ───────────────────────────────────────────────────────

  let restoreInProgress = $state(false);
  let restoreError = $state('');
  let restoreStatus = $state<'idle' | 'schema-older' | 'schema-too-new' | 'error'>('idle');
  let pendingRestorePath = $state('');

  async function restore(command: 'restore_backup_from_file' | 'restore_backup_confirmed_cmd') {
    restoreError = '';
    restoreInProgress = true;
    try {
      const summary = await invoke<{ warnings?: Array<{ message: string }> } | null>(command, { backupPath: pendingRestorePath });
      if (summary?.warnings?.length) {
        console.log('[RESTORE] Completed with warnings:', summary.warnings.map((w) => w.message).join('\n'));
      }
      await invoke('set_ai_setting', { key: 'onboarding_completed', value: 'true' });
      // The backup may hold a tour, or none. Nothing else reads it again after launch.
      await refreshHelpTour();
      onComplete();
    } catch (e) {
      const message = String(e);
      console.error('[RESTORE] Error:', message);
      if (message.includes('SCHEMA_TOO_NEW')) {
        restoreStatus = 'schema-too-new';
        restoreError = 'This backup was created with a newer version of Pane. Please update Pane first.';
      } else if (message.includes('SCHEMA_OLDER') && command === 'restore_backup_from_file') {
        restoreStatus = 'schema-older';
        restoreError = 'This backup was created with an older version of Pane. Restore anyway?';
      } else {
        restoreStatus = 'error';
        restoreError = `Restore failed: ${message.replace(/^(DB_FAILED|UUID_FAILED):\s*/, '')}`;
      }
    } finally {
      restoreInProgress = false;
    }
  }

  async function pickBackup() {
    cancelRestore();
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const file = await open({ filters: [{ name: 'Pane Backup', extensions: ['panebackup'] }], multiple: false });
      if (!file) return;
      pendingRestorePath = file;
    } catch (e) {
      console.error('[RESTORE] The file picker did not open:', e);
      restoreStatus = 'error';
      restoreError = `Restore failed: ${e}`;
      return;
    }
    await restore('restore_backup_from_file');
  }

  function cancelRestore() {
    restoreStatus = 'idle';
    restoreError = '';
    pendingRestorePath = '';
  }

  function startFresh() {
    cancelRestore();
    screen = 'connect';
  }
</script>

<div class="onboarding-overlay">
  <div class="ob-column">
    {#if screen === 'welcome'}
      <h1>Welcome to Pane</h1>
      <p class="ob-subtitle">The open-source app for running AI agents you own.</p>
      <button class="ob-primary" onclick={startFresh} disabled={restoreInProgress}>Start fresh</button>
      <p class="ob-hint">One step to connect a model, then Guide shows you around.</p>
      <div class="restore-row">
        Moving from another machine?
        <button class="ob-link" onclick={pickBackup} disabled={restoreInProgress}>
          {restoreInProgress ? 'Restoring...' : 'Restore from a backup'}
        </button>
      </div>

      {#if restoreStatus !== 'idle'}
        <div class="ob-notice" role="alert">
          <p>{restoreError}</p>
          <div class="ob-actions">
            {#if restoreStatus === 'schema-older'}
              <button class="ob-primary" onclick={() => restore('restore_backup_confirmed_cmd')} disabled={restoreInProgress}>
                {restoreInProgress ? 'Restoring...' : 'Restore'}
              </button>
              <button class="ob-ghost" onclick={cancelRestore} disabled={restoreInProgress}>Cancel</button>
            {:else if restoreStatus === 'schema-too-new'}
              <button class="ob-ghost" onclick={cancelRestore}>OK</button>
            {:else}
              <button class="ob-ghost" onclick={pickBackup} disabled={restoreInProgress}>Try again</button>
            {/if}
          </div>
        </div>
      {/if}
    {:else if screen === 'connect'}
      <OnboardingConnect onBack={isFresh ? openFirstScreen : undefined} onStart={start} {starting} bind:startError />
    {/if}
  </div>
</div>

<style>
  .onboarding-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: flex;
    overflow-y: auto;
    padding: 40px 24px;
    background: #0a0a0f;
    color: #fafafa;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
  }
  .ob-column { width: 100%; max-width: 520px; margin: auto; }
  .restore-row { margin-top: 24px; padding-top: 18px; border-top: 1px solid #27272a; font-size: 14px; color: #8b8b94; }

  /* Shared by the three setup components. */
  .onboarding-overlay :global(h1) { margin: 0 0 10px; font-size: 32px; font-weight: 700; color: #fafafa; }
  .onboarding-overlay :global(.ob-subtitle) { margin: 0 0 26px; font-size: 16px; line-height: 1.5; color: #a1a1aa; }
  .onboarding-overlay :global(.ob-hint) { margin: 8px 0 0; font-size: 13px; line-height: 1.5; color: #8b8b94; }
  .onboarding-overlay :global(.ob-field) { margin-bottom: 20px; }
  .onboarding-overlay :global(.ob-label) { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px; font-weight: 600; }
  .onboarding-overlay :global(.ob-input),
  .onboarding-overlay :global(.model-input) {
    width: 100%;
    box-sizing: border-box;
    height: 46px;
    padding: 0 14px;
    background: #1c1c20;
    border: 1px solid #3a3a42;
    border-radius: 8px;
    color: #fafafa;
    font: inherit;
    font-size: 15px;
  }
  .onboarding-overlay :global(.ob-input:focus) { outline: none; border-color: #00e4e4; }
  .onboarding-overlay :global(.ob-input:disabled) { opacity: 0.5; cursor: not-allowed; }
  .onboarding-overlay :global(.ob-connected) { color: #34d399; }
  .onboarding-overlay :global(.ob-error) { margin: 8px 0; font-size: 13px; line-height: 1.5; color: #f87171; }
  .onboarding-overlay :global(.ob-notice) { margin: 12px 0 20px; padding: 14px 16px; border: 1px solid #3a3a42; border-radius: 8px; background: #18181b; font-size: 14px; line-height: 1.5; }
  .onboarding-overlay :global(.ob-notice p) { margin: 0 0 10px; }
  .onboarding-overlay :global(.ob-actions) { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .onboarding-overlay :global(.ob-primary),
  .onboarding-overlay :global(.ob-ghost) { height: 44px; padding: 0 22px; border-radius: 8px; font: inherit; font-size: 15px; cursor: pointer; }
  .onboarding-overlay :global(.ob-primary) { border: none; background: #00e4e4; color: #0a0a0f; font-weight: 600; }
  .onboarding-overlay :global(.ob-ghost) { border: 1px solid #3a3a42; background: transparent; color: #fafafa; }
  .onboarding-overlay :global(.ob-grow) { flex: 1; }
  .onboarding-overlay :global(button:disabled) { opacity: 0.5; cursor: not-allowed; }
  .onboarding-overlay :global(.ob-link) { padding: 0; border: none; background: none; font: inherit; color: #00e4e4; text-decoration: underline; cursor: pointer; }
  .onboarding-overlay :global(code) { padding: 1px 5px; border-radius: 4px; background: #27272a; font-size: 12px; word-break: break-all; }
</style>
