/**
 * Settings.rosterBeforeNetwork.test.ts — #635.
 *
 * The image generation provider dropdown (`image-gen-provider-select`) is
 * drawn only once the connected-providers roster (`settingsConnections`) has
 * loaded. The roster is a local read. Before this fix it was loaded at the
 * END of `loadAiConfig()`, behind several awaited network calls (the
 * provider's model list, the Ollama probe, the Smart Features and Semantic
 * Search model lists), each with a connect timeout of up to 30 seconds. A
 * slow network therefore left a connected user looking at "Connect
 * OpenRouter or Venice to generate images", and timed out the
 * `generate-an-image` journey's 10-second wait.
 *
 * Harness: a real DOM `render()` of `Settings.svelte`, with the Tauri
 * `invoke` boundary mocked. The model-list call (`fetch_available_models`)
 * returns a promise that NEVER settles, which is the slow network taken to
 * its limit. No timer, sleep, or retry is involved: with the roster loaded
 * first the dropdown appears; with the roster behind the model list it can
 * never appear, however long the test waits.
 *
 * Red-first: against pre-fix `Settings.svelte` the first two tests fail (the
 * first because the dropdown never mounts, the second because the "Connect
 * ..." message is on screen while the roster is still unknown). The third
 * pins the message that must still appear once the roster is known to be
 * empty, so the fix cannot pass by removing it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';

type Handler = (args?: Record<string, unknown>) => unknown;

// Per-test command overrides; anything not listed resolves to `null`, the
// same "no saved value" answer the real backend gives on a fresh install.
let handlers: Record<string, Handler> = {};
// Commands whose callers need a real list back, not `null`.
const DEFAULTS: Record<string, Handler> = {
  get_agents: () => [],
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

const NEVER = new Promise<never>(() => {});

const OPENROUTER_CONNECTED = {
  runtime_type: 'openrouter',
  display_name: 'OpenRouter',
  connected: true,
  endpoint: null,
  error: null,
  configured_this_install: true,
  agents: [],
};

const EMPTY_MESSAGE = 'Connect OpenRouter or Venice to generate images.';

/** The right-hand cell of the IMAGE GENERATION section's Provider row: the
 *  one place that holds either the dropdown or the "connect a provider"
 *  message. (The row's left-hand sublabel repeats the same sentence as help
 *  text, so the whole section cannot be searched for it.) */
function providerCell(container: Element): Element {
  const section = Array.from(container.querySelectorAll('.section'))
    .find((s) => s.querySelector('.section-title')?.textContent?.trim() === 'IMAGE GENERATION');
  expect(section, 'the IMAGE GENERATION section must exist').toBeTruthy();
  const cell = section!.querySelector('.form-row .form-row-right');
  expect(cell, 'the Provider row must exist').toBeTruthy();
  return cell!;
}

async function openAiTab() {
  const Settings = (await import('./Settings.svelte')).default;
  const view = render(Settings, { props: { onClose: () => {} } });
  const aiTab = Array.from(view.container.querySelectorAll('button.seg-btn'))
    .find((b) => b.textContent?.trim() === 'AI');
  expect(aiTab, 'the AI tab button must exist').toBeTruthy();
  await fireEvent.click(aiTab!);
  return view;
}

describe('Settings.svelte — connected-providers roster loads before any network call (#635)', () => {
  beforeEach(() => {
    handlers = {};
    calls.length = 0;
  });
  afterEach(() => cleanup());

  it('shows the image provider dropdown while the provider model list is still loading', async () => {
    handlers = {
      ai_load_config: () => ({ provider: 'openrouter', model: 'some/model', openrouter_api_key: '' }),
      ai_list_runtime_connections: () => [OPENROUTER_CONNECTED],
      fetch_available_models: () => NEVER,
    };

    const view = await openAiTab();

    // Guard: the hanging call really was reached, so this test is exercising
    // the slow-network path and not passing because the call was skipped.
    await waitFor(() => expect(calls).toContain('fetch_available_models'), { container: view.container });

    await waitFor(() => {
      const select = view.container.querySelector('[data-testid="image-gen-provider-select"]');
      expect(select, 'the image provider dropdown must be drawn').toBeTruthy();
      expect(select!.textContent).toContain('OpenRouter');
    }, { container: view.container });
  });

  it('does not claim "no provider connected" before the roster has loaded', async () => {
    handlers = {
      ai_load_config: () => ({ provider: 'none' }),
      ai_list_runtime_connections: () => NEVER,
    };

    const view = await openAiTab();
    await waitFor(() => expect(calls).toContain('ai_list_runtime_connections'), { container: view.container });

    const cell = providerCell(view.container);
    expect(cell.textContent).not.toContain(EMPTY_MESSAGE);
    expect(cell.querySelector('[data-testid="image-gen-provider-select"]')).toBeNull();
  });

  it('says "connect a provider" once the roster has loaded and holds none', async () => {
    handlers = {
      ai_load_config: () => ({ provider: 'none' }),
      ai_list_runtime_connections: () => [],
    };

    const view = await openAiTab();

    await waitFor(() => {
      expect(providerCell(view.container).textContent).toContain(EMPTY_MESSAGE);
    }, { container: view.container });
  });
});
