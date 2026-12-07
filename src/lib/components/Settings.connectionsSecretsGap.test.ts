/**
 * Settings.connectionsSecretsGap.test.ts - #717.
 *
 * In Settings, Connections, the connections box and the Secrets heading
 * touched: `Settings.svelte` mounted `<ConnectionsPanel />` and
 * `<SecretsPanel />` back to back with no wrapper, and neither panel has a
 * vertical margin. Every other section gets its gap from `.section`
 * (`margin-bottom: 32px`), so the fix wraps the connections panel in the same
 * class.
 *
 * What this proves: STRUCTURE only. The connections panel has a `.section`
 * ancestor, and that ancestor comes before the secrets panel. It cannot prove
 * 32px, because jsdom does not apply Svelte's scoped CSS. Pixels are covered
 * only by the WebKit visual specs (tests/e2e/553-*-visual.spec.ts).
 *
 * Harness: real DOM render of Settings.svelte with the Tauri boundary mocked,
 * copied from Settings.rosterBeforeNetwork.test.ts.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';

type Handler = (args?: Record<string, unknown>) => unknown;

// Per-test command overrides; anything not listed resolves to `null`, the
// same "no saved value" answer the real backend gives on a fresh install.
let handlers: Record<string, Handler> = {};
// Commands whose callers need a real list back, not `null`.
const DEFAULTS: Record<string, Handler> = {
  get_agents: () => [],
  connections_list: () => [],
  secrets_list: () => [],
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


describe('Settings.svelte - Connections tab spacing (#717)', () => {
  afterEach(() => cleanup());

  it('puts the connections panel inside a .section that comes before the secrets panel', async () => {
    const Settings = (await import('./Settings.svelte')).default;
    const view = render(Settings, { props: { onClose: () => {} } });
    const tab = Array.from(view.container.querySelectorAll('button.seg-btn'))
      .find((b) => b.textContent?.trim() === 'Connections');
    expect(tab, 'the Connections tab button must exist').toBeTruthy();
    await fireEvent.click(tab!);

    const connections = await waitFor(() => {
      const el = view.container.querySelector('[data-testid="connections-panel"]');
      expect(el, 'the connections panel must be drawn').toBeTruthy();
      return el!;
    }, { container: view.container });
    const secrets = view.container.querySelector('[data-testid="secrets-panel"]');
    expect(secrets, 'the secrets panel must be drawn').toBeTruthy();

    const wrapper = connections.closest('.section');
    expect(wrapper, 'the connections panel must sit inside a .section').toBeTruthy();
    // The wrapper holds only the connections panel and precedes the secrets
    // panel, so its margin-bottom opens the gap between the two.
    expect(wrapper!.contains(secrets!)).toBe(false);
    expect(
      wrapper!.compareDocumentPosition(secrets!) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the .section must come before the secrets panel',
    ).toBeTruthy();
  });
});
