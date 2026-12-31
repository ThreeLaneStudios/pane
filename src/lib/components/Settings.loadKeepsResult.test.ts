/**
 * Settings.loadKeepsResult.test.ts (#1411).
 *
 * `loadAiConfig()` reads saved settings one after another while the Smart
 * Features controls are already usable. A provider chosen or tested during
 * that window must keep its connection result when the load catches up, and a
 * saved Ollama endpoint must be the only one probed when Settings opens.
 *
 * A read is held open by hand with a deferred promise: no timer, sleep, or
 * retry is involved.
 */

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
const NEVER = new Promise<never>(() => {});
const ANTHROPIC = { runtime_type: 'anthropic', display_name: 'Anthropic', connected: true, endpoint: null, error: null, configured_this_install: true, agents: [] };
const OK = { models: ['llama3.2'], error_class: null };

let store: Record<string, string> = {};
let endpoints: string[] = [];

function card(container: Element): Element {
  return container.querySelector('[data-testid="smart-features-status-dot"]')!.closest('.section')!;
}
async function openAiTab() {
  const Settings = (await import('./Settings.svelte')).default;
  const view = render(Settings, { props: { onClose: () => {} } });
  await fireEvent.click(Array.from(view.container.querySelectorAll('button.seg-btn')).find((b) => b.textContent?.trim() === 'AI')!);
  return view;
}
async function choose(container: Element, value: string) {
  await fireEvent.change(card(container).querySelector('select')!, { target: { value } });
}
/** The load is past the Smart Features block once it asks for the next setting. */
const loadFinished = () => waitFor(() => expect(calls).toContain('get:link_previews_enabled'));

describe('Settings.svelte — the on-load read does not undo a newer Smart Features result', () => {
  beforeEach(() => {
    calls.length = 0; store = {}; endpoints = [];
    handlers = {
      get_ai_setting: (a) => { calls.push(`get:${a!.key}`); return store[a!.key as string] ?? null; },
      set_ai_setting: (a) => { store[a!.key as string] = a!.value as string; return null; },
    };
  });
  afterEach(() => cleanup());

  it('keeps "Connected to Ollama" from a test that finished while Settings was still loading', async () => {
    const mainModel = deferred<typeof OK>();
    let probes = 0;
    handlers.ai_load_config = () => ({ provider: 'ollama', endpoint: 'http://main:11434' });
    handlers.ollama_probe_two_step = (a) => {
      if (a!.endpoint === 'http://main:11434') return mainModel.promise;
      // The choice probes once, Save & Test once; anything later never answers.
      return ++probes <= 2 ? OK : NEVER;
    };
    const view = await openAiTab();
    await waitFor(() => expect(calls).toContain('ollama_probe_two_step'));
    await choose(view.container, 'ollama');
    await fireEvent.click(card(view.container).querySelector('button.btn-primary')!);
    await waitFor(() => expect(store.internal_configured_at).toBeTruthy());
    await waitFor(() => expect(card(view.container).textContent).toContain('Connected to Ollama'));

    mainModel.resolve(OK);
    await loadFinished();
    expect(card(view.container).textContent).toContain('Connected to Ollama');
  });

  it('keeps "Connected to Anthropic" when it was chosen while Settings was still loading', async () => {
    const config = deferred<object>();
    handlers.ai_list_runtime_connections = () => [ANTHROPIC];
    handlers.ai_load_config = () => config.promise;
    const view = await openAiTab();
    await waitFor(() => expect(card(view.container).querySelector('select')!.textContent).toContain('Anthropic'));
    await choose(view.container, 'anthropic');
    await waitFor(() => expect(card(view.container).textContent).toContain('Connected to Anthropic'));

    config.resolve({ provider: 'none' });
    await loadFinished();
    expect(card(view.container).textContent).toContain('Connected to Anthropic');
  });

  it('only ever probes the saved Ollama endpoint when Settings opens', async () => {
    store = { internal_provider: 'ollama', internal_endpoint: 'http://gpu-box:11434', internal_configured_at: '2026-01-01T00:00:00Z' };
    handlers.ai_load_config = () => ({ provider: 'none' });
    handlers.ollama_probe_two_step = (a) => { endpoints.push(a!.endpoint as string); return OK; };
    const view = await openAiTab();
    await loadFinished();
    await waitFor(() => expect(card(view.container).textContent).toContain('Connected to Ollama'));
    expect(new Set(endpoints)).toEqual(new Set(['http://gpu-box:11434']));
  });
});
