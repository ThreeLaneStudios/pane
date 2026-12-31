/**
 * Settings.semanticSearchLoad.test.ts (#1435).
 *
 * `loadAiConfig()` reads the saved Semantic Search settings late, while the
 * card is already usable. Catching up must not put saved values back over
 * newer choices, or fetch the model list again (which rebuilds the picker).
 *
 * A read is held open by hand with a deferred promise: no timer, sleep, or
 * retry is involved.
 */

// Must stay the first import: see the shim's own header comment.
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor as rawWaitFor } from '@testing-library/svelte/svelte5';

type Handler = (args?: Record<string, unknown>) => unknown;

// Per-test command overrides; anything not listed resolves to `null`, the
// same "no saved value" answer the real backend gives on a fresh install.
let handlers: Record<string, Handler> = {};
// Commands whose callers need a real list back, not `null`.
const DEFAULTS: Record<string, Handler> = {
  get_agents: () => [],
  ai_list_runtime_connections: () => [],
};
const calls: string[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((cmd: string, args?: Record<string, unknown>) => {
    calls.push(cmd);
    const h = handlers[cmd] ?? DEFAULTS[cmd];
    if (h) return Promise.resolve().then(() => h(args));
    return Promise.resolve(null);
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn(() => Promise.resolve('0.0.0-test')),
}));
// The shared Vitest setup replaces `window` with a small stub (no
// `addEventListener`), so the stores below, which subscribe to window events
// at import time, are replaced by inert stand-ins. None of them takes part in
// what this file tests.
vi.mock('$lib/refreshEvent', () => ({
  REASON_CREATED: 'created',
  ENTITY_CATEGORY: 'category',
  subscribeDataChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock('$lib/stores/authStore', async () => {
  const { writable } = await import('svelte/store');
  return {
    isAuthenticated: writable(false),
    userEmail: writable(null),
    signIn: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    isAccountEnabled: vi.fn(() => Promise.resolve(false)),
  };
});
vi.mock('$lib/stores/syncStore', async () => {
  const { writable } = await import('svelte/store');
  return {
    autoSyncEnabled: writable(false),
    startAutoSync: vi.fn(),
    stopAutoSync: vi.fn(),
    lastSyncTime: writable(null),
  };
});
vi.mock('$lib/sync', () => ({
  subscribeSyncStatus: vi.fn(() => () => {}),
  getSyncHistory: vi.fn(() => []),
  syncWithPeer: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));

const waitFor = (callback: () => void) => rawWaitFor(callback, { container: document.body });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const VENICE = { runtime_type: 'venice', display_name: 'Venice', connected: true, endpoint: null, error: null, configured_this_install: true, agents: [] };
const MODELS = [{ id: 'nomic-embed-text', name: 'nomic-embed-text', provider: 'Ollama' }];

let store: Record<string, string> = {};

const fetches = () => calls.filter((c) => c === 'fetch_embedding_models').length;
/** The load is past the Semantic Search block once it asks for the next setting. */
const loadFinished = () => waitFor(() => expect(calls).toContain('get:link_previews_enabled'));

function card(container: Element): Element {
  return Array.from(container.querySelectorAll('.section-title'))
    .find((t) => t.textContent?.trim() === 'SEMANTIC SEARCH')!.closest('.section')!;
}
const providerSelect = (c: Element) => card(c).querySelector('select');
const endpointField = (c: Element) => card(c).querySelector<HTMLInputElement>('input[placeholder="http://localhost:11434"]')!;
const picker = (c: Element) => card(c).querySelector<HTMLInputElement>('input[placeholder^="Search models"]');

async function openAiTab() {
  const Settings = (await import('./Settings.svelte')).default;
  const view = render(Settings, { props: { onClose: () => {} } });
  await fireEvent.click(Array.from(view.container.querySelectorAll('button.seg-btn')).find((b) => b.textContent?.trim() === 'AI')!);
  return view;
}
async function turnOn(container: Element) {
  await fireEvent.click(card(container).querySelector('input[type="checkbox"]')!);
  await waitFor(() => expect(providerSelect(container)).toBeTruthy());
}
async function chooseOllama(container: Element) {
  await fireEvent.change(providerSelect(container)!, { target: { value: 'ollama' } });
}
/** Open Settings with the on-load read held before it reaches Semantic Search. */
async function openWithLoadHeld() {
  const config = deferred<object>();
  handlers.ai_load_config = () => config.promise;
  const view = await openAiTab();
  await waitFor(() => expect(calls).toContain('ai_load_config'));
  return { view, finish: () => config.resolve({ provider: 'none' }) };
}

describe('Settings.svelte — the on-load read does not undo newer Semantic Search choices', () => {
  beforeEach(() => {
    calls.length = 0; store = {};
    handlers = {
      ai_load_config: () => ({ provider: 'none' }),
      get_ai_setting: (a) => { calls.push(`get:${a!.key}`); return store[a!.key as string] ?? null; },
      set_ai_setting: (a) => { store[a!.key as string] = a!.value as string; return null; },
      fetch_embedding_models: () => MODELS,
    };
  });
  afterEach(() => cleanup());

  it('keeps the same model picker, with one fetch, after a late load', async () => {
    const { view, finish } = await openWithLoadHeld();
    await turnOn(view.container);
    await chooseOllama(view.container);
    await waitFor(() => expect(picker(view.container)).toBeTruthy());
    const input = picker(view.container)!;

    finish();
    await loadFinished();
    expect(input.isConnected).toBe(true);
    expect(fetches()).toBe(1);
  });

  it('does not start a second model fetch while one is running', async () => {
    handlers.fetch_embedding_models = () => deferred<typeof MODELS>().promise;
    const { view, finish } = await openWithLoadHeld();
    await turnOn(view.container);
    await chooseOllama(view.container);
    await waitFor(() => expect(fetches()).toBe(1));

    finish();
    await waitFor(() => expect(calls).toContain('get:embeddings_endpoint'));
    expect(fetches()).toBe(1);
    await loadFinished();
  });

  it('keeps the chosen provider over a saved Venice one', async () => {
    store = { embeddings_engine: 'venice', embeddings_model: 'text-embedding-bge-m3' };
    handlers.ai_list_runtime_connections = () => [VENICE];
    const { view, finish } = await openWithLoadHeld();
    await turnOn(view.container);
    await chooseOllama(view.container);
    await waitFor(() => expect(picker(view.container)).toBeTruthy());

    finish();
    await loadFinished();
    expect(providerSelect(view.container)!.value).toBe('ollama');
    // The saved model belongs to the old provider, so it stays out too.
    expect(picker(view.container)!.value).toBe('');
  });

  it('keeps a typed Ollama endpoint over the saved one', async () => {
    store = { embeddings_endpoint: 'http://saved-box:11434' };
    const { view, finish } = await openWithLoadHeld();
    await turnOn(view.container);
    await chooseOllama(view.container);
    await fireEvent.input(endpointField(view.container), { target: { value: 'http://typed-box:11434' } });

    finish();
    await loadFinished();
    expect(endpointField(view.container).value).toBe('http://typed-box:11434');
  });

  it('stays on when the switch is clicked during its own read', async () => {
    const enabled = deferred<string | null>();
    const read = handlers.get_ai_setting;
    handlers.get_ai_setting = (a) => {
      const value = read(a);
      return a!.key === 'embeddings_enabled' ? enabled.promise : value;
    };
    const view = await openAiTab();
    await waitFor(() => expect(calls).toContain('get:embeddings_enabled'));
    await turnOn(view.container);

    enabled.resolve(null);
    await loadFinished();
    expect(providerSelect(view.container)).toBeTruthy();
  });
});
