<script lang="ts">
  /**
   * The Connect screen, #1305, spec `docs/spec/onboarding.md` §6.2 and §6.3: one provider, its key
   * or address entered once, and a model from that provider's own list. Nothing is preselected.
   */
  import { onDestroy } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { PROVIDER_ROWS, API_PROVIDER_META, type ApiProviderOption, type ProviderOption } from '$lib/utils/providers';
  import { normalizeOllamaEndpoint, NOT_OLLAMA_HEADLINE, notOllamaBody } from '$lib/utils/ollama';
  import { openExternalUrl } from '$lib/utils/externalLink';
  import SearchableModelSelect from './SearchableModelSelect.svelte';
  import OnboardingOpenClaw from './OnboardingOpenClaw.svelte';

  interface Props {
    /** Absent when there is no Welcome screen to go back to. */
    onBack?: () => void;
    onStart: (runtimeType: string, model: string, hold?: boolean) => Promise<boolean>;
    starting: boolean;
    startError: string;
  }
  let { onBack, onStart, starting, startError = $bindable() }: Props = $props();

  /** #1330: shown in the empty key field once a key is accepted. A fixed row that says nothing about the key. */
  const KEY_DOTS = '\u2022'.repeat(16);

  interface ProbeResult { error_class?: string | null; error_message?: string; looks_openai_compatible?: boolean }
  interface Model { id: string; name: string; provider: string }

  let provider = $state<ProviderOption | ''>('');
  let meta = $derived(provider in API_PROVIDER_META ? API_PROVIDER_META[provider as ApiProviderOption] : null);
  let providerName = $derived(PROVIDER_ROWS.find((row) => row.id === provider)?.name ?? '');

  let key = $state('');
  let endpoint = $state('');
  let checking = $state(false);
  let connected = $state(false);
  let error = $state('');
  let problem = $state<ProbeResult | null>(null);
  /** What is in the field was checked already, so leaving the field does not check it again. */
  let checked = false;

  let models = $state<Model[]>([]);
  let model = $state('');
  let modelsLoading = $state(false);
  let modelsError = $state('');

  /** Counts provider changes and checks. Work started under an older number changes nothing. */
  let run = 0;
  onDestroy(() => { run++; });
  let pairing = $state(false);

  function resetConnection() {
    connected = false;
    error = '';
    problem = null;
    models = [];
    model = '';
    modelsLoading = false;
    modelsError = '';
    startError = '';
  }

  function chooseProvider(id: ProviderOption | '') {
    run++;
    provider = id;
    key = '';
    endpoint = meta?.baseUrlDefault ?? '';
    checking = false;
    checked = false;
    resetConnection();
    // Nothing to type for a local server: look for it at once.
    if (meta && !meta.hasApiKey) void connect();
  }

  /** Checks the key or the address, saves it once if it works, then loads the models. */
  async function connect() {
    if (!meta || checking) return;
    const apiKey = meta.hasApiKey ? key.trim() : null;
    if (!(apiKey ?? endpoint.trim())) return;
    const mine = ++run;
    checking = true;
    checked = true;
    resetConnection();
    try {
      if (apiKey) {
        await invoke(`validate_${provider}_key`, { apiKey });
      } else {
        endpoint = normalizeOllamaEndpoint(endpoint);
        const result = await invoke<ProbeResult>('ollama_probe_two_step', { endpoint });
        if (mine !== run) return;
        if (result.error_class) {
          problem = result;
          return;
        }
      }
      if (mine !== run) return;
      await invoke('ai_configure_and_save', { provider, apiKey, model: null, endpoint: apiKey ? null : endpoint });
      if (mine !== run) return;
      key = '';
      connected = true;
    } catch (e) {
      if (mine === run) error = e instanceof Error ? e.message : String(e);
      return;
    } finally {
      if (mine === run) checking = false;
    }
    await loadModels();
  }

  /**
   * #2617: `fetch_available_models` goes by saved connections, so it works before any agent exists.
   * It drops one provider's failure when another provider answers, so an empty list has two causes,
   * and only asking the provider again tells them apart.
   */
  async function loadModels() {
    const mine = run;
    modelsLoading = true;
    modelsError = '';
    try {
      const all = await invoke<Model[]>('fetch_available_models');
      if (mine !== run) return;
      models = all.filter((m) => m.provider === provider);
      if (models.length > 0) return;
      const reachable = await stillReachable();
      if (mine !== run) return;
      modelsError = reachable
        ? `No models available for ${providerName}.`
        : `Could not reach ${providerName}. Check your connection and try again.`;
    } catch (e) {
      if (mine !== run) return;
      console.error('[ONBOARD] Failed to fetch models:', e);
      modelsError = e instanceof Error ? e.message : String(e);
    } finally {
      if (mine === run) modelsLoading = false;
    }
  }

  async function stillReachable(): Promise<boolean> {
    try {
      if (meta?.hasApiKey) {
        // No key given: the backend uses the one just saved.
        await invoke(`validate_${provider}_key`, { apiKey: null });
        return true;
      }
      const result = await invoke<ProbeResult>('ollama_probe_two_step', { endpoint });
      return !result.error_class || result.error_class === 'no_models';
    } catch (e) {
      console.error('[ONBOARD] The provider did not answer again:', provider, e);
      return false;
    }
  }

  function onType(event: Event) {
    checked = false;
    const how = (event as InputEvent).inputType;
    if (how === 'insertFromPaste' || how === 'insertFromDrop') void connect();
  }
  const onEnter = (event: KeyboardEvent) => { if (event.key === 'Enter') void connect(); };
  const onLeave = () => { if (!checked) void connect(); };
</script>

{#snippet link(url: string, label: string)}
  <a class="ob-link" href={url} onclick={(e) => { e.preventDefault(); void openExternalUrl(url, 'ONBOARD'); }}>{label}</a>
{/snippet}

{#snippet status()}
  {#if checking}
    <span class="ob-hint-inline">Checking...</span>
  {:else if connected}
    <span class="ob-connected" role="status">Connected</span>
  {/if}
{/snippet}

{#if !pairing}
  <h1>Connect your AI</h1>
  <p class="ob-subtitle">
    {#if provider === 'openclaw'}
      Pair Pane with the Pane Gateway on your OpenClaw machine. Your agents come with it.
    {:else}
      Pick a provider, connect it once, and choose a model. Pane uses this connection everywhere it needs one.
    {/if}
  </p>

  <div class="ob-field">
    <label class="ob-label" for="ob-provider">Provider</label>
    <select
      id="ob-provider"
      class="ob-input"
      data-testid="connect-provider"
      value={provider}
      disabled={starting}
      onchange={(e) => chooseProvider(e.currentTarget.value as ProviderOption | '')}
    >
      <option value="" disabled>Choose a provider</option>
      {#each PROVIDER_ROWS as row (row.id)}
        <option value={row.id}>{row.name}</option>
      {/each}
    </select>
  </div>
{/if}

{#if provider === 'openclaw'}
  <OnboardingOpenClaw bind:pairing {onBack} {onStart} {starting} {startError} />
{:else}
  {#if meta?.hasApiKey}
    <div class="ob-field">
      <div class="ob-label"><label for="ob-key">API key</label>{@render status()}</div>
      <input
        id="ob-key"
        class="ob-input"
        type="password"
        autocomplete="off"
        data-testid="connect-key"
        placeholder={connected ? KEY_DOTS : 'Paste your API key'}
        bind:value={key}
        readonly={checking}
        disabled={starting}
        oninput={onType}
        onkeydown={onEnter}
        onblur={onLeave}
      />
      {#if error}
        <p class="ob-error" role="alert">{error}</p>
        {#if error.includes('openrouter.ai/settings/credits')}
          <p class="ob-hint">{@render link('https://openrouter.ai/settings/credits', 'Add credits')}</p>
        {/if}
      {/if}
      <p class="ob-hint">
        {connected ? 'To replace the key, paste another.' : 'Pane checks the key as soon as you paste it.'}
        {#if meta.apiKeyUrl}{@render link(meta.apiKeyUrl, meta.apiKeyHint)}{/if}
      </p>
    </div>
  {:else if meta}
    <div class="ob-field">
      <div class="ob-label"><label for="ob-endpoint">Endpoint</label>{@render status()}</div>
      <input
        id="ob-endpoint"
        class="ob-input"
        type="text"
        data-testid="connect-endpoint"
        placeholder={meta.baseUrlDefault}
        bind:value={endpoint}
        readonly={checking}
        disabled={starting}
        oninput={onType}
        onkeydown={onEnter}
        onblur={onLeave}
      />
      {#if error}<p class="ob-error" role="alert">{error}</p>{/if}
      {#if !problem && !error}<p class="ob-hint">No key needed. {providerName} runs on your own machine.</p>{/if}
    </div>
    {#if problem || error}
      <div class="ob-notice" role={problem ? 'alert' : undefined}>
        {#if problem?.error_class === 'unreachable'}
          <p><strong>Couldn't find {providerName}</strong></p>
          <p>Nothing answered at <code>{endpoint}</code>. Install {providerName} if you need to, start it, then try again. If it runs somewhere else, change the endpoint above.</p>
          <p>{@render link('https://ollama.com/download', 'Download Ollama')}</p>
        {:else if problem?.error_class === 'no_models'}
          <p><strong>{providerName} is running, but no models are installed</strong></p>
          <p>In a terminal, run <code>ollama pull</code> with the name of a model, then try again.</p>
          <p>{@render link('https://ollama.com/library', 'Browse models')}</p>
        {:else if problem?.error_class === 'not_ollama'}
          <p><strong>{NOT_OLLAMA_HEADLINE}</strong></p>
          <p>{notOllamaBody(endpoint, !!problem.looks_openai_compatible)}</p>
        {:else if problem?.error_class === 'tags_failed'}
          <p>Found {providerName} but couldn't list models. Check the endpoint or try again.</p>
        {:else if problem}
          <p>{problem.error_message || `The ${providerName} check failed.`}</p>
        {/if}
        <div class="ob-actions">
          <!-- mousedown keeps the focus in the field: leaving it would start the same check first. -->
          <button class="ob-ghost" onmousedown={(e) => e.preventDefault()} onclick={connect} disabled={checking}>Try again</button>
          {#if problem?.error_class === 'not_ollama'}
            <button class="ob-ghost" onclick={() => chooseProvider('')}>Choose another provider</button>
          {/if}
        </div>
      </div>
    {/if}
  {/if}

  <div class="ob-field">
    <div class="ob-label">Model</div>
    {#if connected && models.length > 0}
      <!-- No `provider` prop: it would add a box for typing a model name, and setup takes listed models only. -->
      <SearchableModelSelect {models} selectedModel={model} placeholder="Choose a model" testId="connect-model" onSelect={(id) => (model = id)} />
    {:else}
      <input class="ob-input" type="text" disabled data-testid="connect-model" placeholder={modelsLoading ? 'Loading models...' : 'Connect a provider first'} aria-label="Model" />
    {/if}
    {#if modelsError}
      <p class="ob-error" role="alert">{modelsError}</p>
      <button class="ob-ghost" onclick={loadModels} disabled={modelsLoading}>Retry</button>
    {:else}
      <p class="ob-hint">Every model your provider offers is listed, with search. This one runs Guide, Pane's help agent.</p>
    {/if}
  </div>

  {#if startError}<p class="ob-error" role="alert">{startError}</p>{/if}
  <div class="ob-actions">
    {#if onBack}<button class="ob-ghost" onclick={onBack} disabled={starting}>Back</button>{/if}
    <button class="ob-primary ob-grow" onclick={() => onStart(provider, model)} disabled={!connected || !model || starting}>
      {starting ? 'Opening Pane...' : 'Open Pane'}
    </button>
  </div>
{/if}

<style>
  select { appearance: auto; }
  .ob-hint-inline { font-weight: 400; color: #8b8b94; }
</style>
