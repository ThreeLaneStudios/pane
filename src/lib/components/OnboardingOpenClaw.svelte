<script lang="ts">
  /**
   * OpenClaw pairing in first-run setup, #1305, spec `docs/spec/onboarding.md` §6.6.3: the gateway's
   * address, then the fingerprint review with the pairing code, then the import. The steps
   * themselves are the shared ceremony (`$lib/services/ocPairingCeremony.ts`).
   */
  import { invoke } from '@tauri-apps/api/core';
  import { normalizeOcGatewayUrl, runOcPairingExchange, runOcImportPhase, parseGatewayError, type AgentCollision } from '$lib/services/ocPairingCeremony';
  import ConfirmDialog from './ConfirmDialog.svelte';

  interface Props {
    /** True past the first step, when the Connect screen's provider picker is hidden. */
    pairing: boolean;
    onBack?: () => void;
    onStart: (runtimeType: string, model: string, hold?: boolean) => Promise<boolean>;
    starting: boolean;
    startError: string;
  }
  let { pairing = $bindable(), onBack, onStart, starting, startError }: Props = $props();

  let step = $state<'url' | 'verify' | 'import'>('url');
  $effect(() => { pairing = step !== 'url'; });

  let url = $state('');
  let fingerprint = $state('');
  let certPem = '';
  let code = $state('');
  let token = '';
  let busy = $state(false);
  let error = $state('');
  let errorCode = $state<string | null>(null);
  let versionWarning = $state('');
  let declined = $state(false);
  /** The agents are in. A failed start after this is retried on its own, never with a second import. */
  let imported = $state(false);
  /** The tour has started and waits on Continue, so a version warning can be read. */
  let held = $state(false);

  let collisions = $state<AgentCollision[] | null>(null);
  let answerRepair: ((proceed: boolean) => void) | null = null;

  function backToUrl() {
    step = 'url';
    fingerprint = '';
    certPem = '';
    code = '';
    error = '';
  }

  function backToVerify() {
    step = 'verify';
    code = '';
    error = '';
    errorCode = null;
    declined = false;
  }

  async function fetchFingerprint() {
    if (busy) return;
    console.log('[OC-PAIR] Reading the gateway fingerprint');
    busy = true;
    error = '';
    try {
      // The address the user typed is the one reviewed and used from here on. The health answer is
      // unauthenticated, so nothing in it may change that address.
      url = normalizeOcGatewayUrl(url);
      const health = await invoke<{ tls_fingerprint?: string; cert_pem?: string }>('gateway_fetch_fingerprint', { url });
      if (!health.tls_fingerprint || !health.cert_pem) throw new Error('Invalid response');
      fingerprint = health.tls_fingerprint;
      certPem = health.cert_pem;
      step = 'verify';
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message.includes('Cannot reach')) {
        error = "Can't reach that address. Check the URL and make sure Pane Gateway and Tailscale are running.";
      } else if (/Invalid response|No tls_(fingerprint|cert_pem)/.test(message)) {
        error = "Something responded but it doesn't look like a Pane Gateway.";
      } else {
        error = message;
      }
    } finally {
      busy = false;
    }
  }

  async function pair() {
    if (busy || !code.trim()) return;
    console.log('[OC-PAIR] Exchanging the pairing code');
    busy = true;
    error = '';
    const outcome = await runOcPairingExchange({ url, code, fingerprint, certPem });
    busy = false;
    if (!outcome.ok) {
      error = outcome.errorMessage;
      return;
    }
    token = outcome.token;
    versionWarning = outcome.versionWarning ?? '';
    step = 'import';
    await importAgents();
  }

  /** Also the Retry: a pairing code works once, so a retry never goes back to it. */
  async function importAgents() {
    if (busy) return;
    console.log('[OC-PAIR] Importing agents');
    busy = true;
    error = '';
    errorCode = null;
    declined = false;
    try {
      // #1327: saved first, so a quit before the tour is saved shows setup again (§6.5.1).
      await invoke('set_ai_setting', { key: 'onboarding_completed', value: 'false' });
      // No time limit here: the backend has its own, and the user may be reading the re-pair question.
      const outcome = await runOcImportPhase({
        url,
        token,
        confirmCollision: (found) => new Promise((resolve) => {
          collisions = found;
          answerRepair = resolve;
        }),
      });
      if (!outcome.ok) {
        errorCode = outcome.errorCode;
        error = outcome.errorMessage;
        return;
      }
      if (outcome.declined) {
        declined = true;
        return;
      }
      if (outcome.isFirstPair && outcome.importedAgentNames.length === 0) {
        error = 'The gateway sent no agents. Check that OpenClaw has an agent, then press Retry.';
        return;
      }
      imported = true;
      // In the same step as the import. A quit before the tour is saved shows setup again.
      await startTour();
    } catch (e) {
      ({ code: errorCode, message: error } = parseGatewayError(e instanceof Error ? e.message : String(e)));
    } finally {
      busy = false;
    }
  }

  async function startTour() {
    const hold = !!versionWarning && !held;
    if (await onStart('openclaw', '', hold)) held = hold;
  }

  function settleRepair(proceed: boolean) {
    collisions = null;
    answerRepair?.(proceed);
    answerRepair = null;
  }
</script>

{#if step === 'url'}
  <div class="ob-field">
    <label class="ob-label" for="ob-gateway">Gateway URL</label>
    <input
      id="ob-gateway"
      class="ob-input"
      type="text"
      data-testid="oc-url-input"
      placeholder="https://100.x.x.x:18789"
      bind:value={url}
      onkeydown={(e) => { if (e.key === 'Enter') void fetchFingerprint(); }}
    />
    {#if error}<p class="ob-error" role="alert">{error}</p>{/if}
    <p class="ob-hint">Pairing enables automatic two-way sync. The gateway receives supported Pane agent workspace context—including identity, instructions, memory, tools, and logs—and may update local allowlisted agent files.</p>
    <p class="ob-hint">There is no model to pick here. Your OpenClaw setup chooses it, and your main OpenClaw agent runs the Pane Help session.</p>
  </div>
  <div class="ob-actions">
    {#if onBack}<button class="ob-ghost" onclick={onBack}>Back</button>{/if}
    <button class="ob-primary ob-grow" onclick={fetchFingerprint} disabled={busy || !url.trim()}>{busy ? 'Connecting...' : 'Continue'}</button>
  </div>
{:else if step === 'verify'}
  <h1>Verify & Connect</h1>
  <p class="ob-subtitle">Confirm the fingerprint, then enter your pairing code.</p>
  <div class="ob-field">
    <div class="ob-label">TLS Fingerprint</div>
    <div class="fingerprint" data-testid="oc-fingerprint">{fingerprint}</div>
    <p class="ob-hint">Compare the fingerprint shown above against the one Pane Gateway emitted to its terminal on startup (on the OC machine). If they match, enter the pairing code below.</p>
    <button class="ob-link mismatch" onclick={backToUrl} disabled={busy}>Fingerprint doesn't match</button>
  </div>
  <div class="ob-field">
    <label class="ob-label" for="ob-code">Pairing code</label>
    <input
      id="ob-code"
      class="ob-input"
      type="text"
      data-testid="oc-pairing-code-input"
      placeholder="00000000"
      maxlength="8"
      inputmode="numeric"
      bind:value={code}
      onkeydown={(e) => { if (e.key === 'Enter') void pair(); }}
    />
    {#if error}<p class="ob-error" role="alert">{error}</p>{/if}
    <p class="ob-hint">Enter the 8-digit code from Pane Gateway's terminal on the OC machine. Codes expire after 5 minutes. If expired, run: <code>pane-gateway pairing-code</code></p>
  </div>
  <div class="ob-actions">
    <button class="ob-ghost" onclick={backToUrl} disabled={busy}>Back</button>
    <button class="ob-primary ob-grow" onclick={pair} disabled={busy || !code.trim()}>{busy ? 'Connecting...' : 'Connect'}</button>
  </div>
{:else}
  <h1>{imported ? 'Your agents are in Pane' : 'Syncing your agents'}</h1>
  {#if versionWarning}<div class="ob-notice" data-testid="oc-version-warning">{versionWarning}</div>{/if}

  {#if imported}
    {#if startError}<p class="ob-error" role="alert">{startError}</p>{/if}
    {#if starting}
      <p class="ob-subtitle">Opening Pane...</p>
    {:else if startError || held}
      <button class="ob-primary" onclick={startTour}>{startError ? 'Try again' : 'Continue'}</button>
    {/if}
  {:else if declined}
    <!-- D20 (#2649): the user's choice, so not drawn as an error. -->
    <p class="ob-subtitle" data-testid="oc-repair-declined-notice">Re-pair cancelled, nothing changed</p>
    <div class="ob-actions">
      <button class="ob-ghost" onclick={backToVerify}>Back</button>
      <button class="ob-primary" onclick={importAgents}>Try again</button>
    </div>
  {:else if error}
    {#if errorCode === 'oc_handshake_timeout'}
      <!-- §22C.5.4: a stale OC_BEARER_TOKEN in the gateway's service file. -->
      <div class="ob-notice" role="alert">
        <p><strong>Can't finish connecting to OpenClaw — the gateway's OpenClaw token may be out of date.</strong></p>
        <p>The Pane gateway reached OpenClaw but couldn't complete the authenticated handshake within 10 seconds. The most likely cause is that OpenClaw rotated its gateway token and the Pane gateway is still using the old one. (Less commonly, OpenClaw may be restarting or busy right after the connection opens — if this clears on its own, the token is fine.)</p>
        <p><strong>To update a stale token:</strong></p>
        <ol>
          <li>On the OpenClaw machine, read the current token at <code>~/.openclaw/openclaw.json</code> → <code>gateway.auth.token</code>.</li>
          <li>Find the Pane gateway's service file that sets <code>OC_BEARER_TOKEN</code>:
            <ul>
              <li><strong>macOS (launchd):</strong> <code>grep -rl OC_BEARER_TOKEN ~/Library/LaunchAgents/ /Library/LaunchAgents/ /Library/LaunchDaemons/ 2&gt;/dev/null</code></li>
              <li><strong>Linux (systemd):</strong> <code>grep -rl OC_BEARER_TOKEN /etc/systemd/system/ ~/.config/systemd/user/ 2&gt;/dev/null</code></li>
            </ul>
          </li>
          <li>Restart the <strong>Pane gateway</strong> with the label/unit from that file:
            <ul>
              <li><strong>macOS:</strong> <code>launchctl kickstart -k gui/$(id -u)/LABEL</code></li>
              <li><strong>Linux:</strong> <code>systemctl restart UNIT</code> (add <code>--user</code> for <code>~/.config/systemd/user/</code>)</li>
            </ul>
          </li>
        </ol>
      </div>
    {:else}
      <p class="ob-error" role="alert">{error}</p>
    {/if}
    <div class="ob-actions">
      <button class="ob-ghost" onclick={backToVerify}>Back</button>
      <button class="ob-primary" onclick={importAgents}>Retry</button>
    </div>
  {:else}
    <p class="ob-subtitle">Importing your agent files from the gateway...</p>
  {/if}
{/if}

{#if collisions}
  <!-- D20 (#2649): native confirm() never renders in Tauri's WebView. Asked on every re-pair. -->
  <ConfirmDialog
    title="Re-pair OpenClaw"
    message={collisions.length > 0
      ? `Switching to OpenClaw will overwrite ${collisions.length} local agent file${collisions.length === 1 ? '' : 's'} with the gateway's versions. Local edits will be lost.`
      : 'This will re-import your agents from the gateway. Continue?'}
    confirmLabel="Continue"
    onConfirm={() => settleRepair(true)}
    onCancel={() => settleRepair(false)}
  />
{/if}

<style>
  .fingerprint { padding: 12px 14px; border: 1px solid #3a3a42; border-radius: 8px; background: #18181b; font-family: monospace; font-size: 13px; line-height: 1.5; word-break: break-all; color: #d4d4d8; }
  button.ob-link.mismatch { margin-top: 10px; font-size: 13px; color: #f87171; }
  ol, ul { margin: 6px 0 0; padding-left: 18px; font-size: 13px; }
  li { margin-bottom: 6px; }
</style>
