/**
 * Settings.consentDeepLink.test.ts (§41.9, build PR 4c-2, #553)
 *
 * The consent card's "Settings › Connections" link sets a one-shot request
 * (`settingsDeepLink`) and opens Settings. Settings must land on the
 * Connections tab and open that connection's screen, whether it is opening
 * now or already open on another tab. A connection that is gone opens the
 * list. The harness is the one Settings.connectionsSecretsGap.test.ts uses.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { settingsDeepLink } from '$lib/stores/settingsDeepLink';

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



const LINEAR = {
  id: 'c1',
  name: 'Linear',
  slug: 'linear',
  url: 'https://mcp.linear.app/mcp',
  origin: 'https://mcp.linear.app',
  auth_type: 'oauth',
  enabled: true,
  status: 'connected',
  last_error: null,
  created_at: '2026-12-07 10:00:00',
  last_used_at: null,
  secret_name: null,
  tool_count: 0,
  changed_tool_count: 0,
  oauth_signed_in_at: '2026-12-07 10:00:00',
  oauth_expires_at: null,
  oauth_has_refresh_token: false,
  tool_list_unreadable: false,
  jobs_may_act: false,
};

beforeEach(() => {
  handlers = {
    connections_list: () => [LINEAR],
    connection_detail: () => ({ summary: LINEAR, tools: [], recent_activity: [] }),
  };
  calls.length = 0;
  settingsDeepLink.set(null);
});

afterEach(() => cleanup());

async function renderSettings() {
  const Settings = (await import('./Settings.svelte')).default;
  return render(Settings, { props: { onClose: () => {} } });
}

describe('Settings: the consent card link to a connection (#553, 4c-2)', () => {
  it("opens Settings on the Connections tab at that connection's screen", async () => {
    settingsDeepLink.set({ tab: 'connections', connectionId: 'c1' });
    const view = await renderSettings();
    await waitFor(() => {
      expect(view.container.querySelector('[data-testid="connection-detail"]'), 'the connection screen is open').toBeTruthy();
    }, { container: view.container });
    const active = view.container.querySelector('button.seg-btn.active');
    expect(active?.textContent?.trim()).toBe('Connections');
    expect(calls).toContain('connection_detail');
    expect(get(settingsDeepLink), 'the one-shot request is cleared').toBeNull();
  });

  it('switches an open Settings from another tab to the connection', async () => {
    const view = await renderSettings();
    expect(view.container.querySelector('button.seg-btn.active')?.textContent?.trim()).toBe('General');
    settingsDeepLink.set({ tab: 'connections', connectionId: 'c1' });
    await waitFor(() => {
      expect(view.container.querySelector('[data-testid="connection-detail"]')).toBeTruthy();
    }, { container: view.container });
    expect(view.container.querySelector('button.seg-btn.active')?.textContent?.trim()).toBe('Connections');
  });

  it('a connection that is gone opens the list instead', async () => {
    settingsDeepLink.set({ tab: 'connections', connectionId: 'removed-connection' });
    const view = await renderSettings();
    await waitFor(() => {
      expect(view.container.querySelector('[data-testid="connections-list"]'), 'the list is shown').toBeTruthy();
    }, { container: view.container });
    expect(view.container.querySelector('[data-testid="connection-detail"]')).toBeNull();
    expect(get(settingsDeepLink)).toBeNull();
  });
});
