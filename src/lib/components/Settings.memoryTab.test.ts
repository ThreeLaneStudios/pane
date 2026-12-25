/**
 * Settings.memoryTab.test.ts (#1263)
 *
 * Settings > Memories shows only controls that do something. The harness is
 * the one Settings.consentDeepLink.test.ts uses.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import Settings from './Settings.svelte';

type Handler = (args?: Record<string, unknown>) => unknown;

// Per-test command overrides; anything not listed resolves to `null`, the
// same "no saved value" answer the real backend gives on a fresh install.
let handlers: Record<string, Handler> = {};
// Commands whose callers need a real list back, not `null`.
const DEFAULTS: Record<string, Handler> = {
  get_agents: () => [],
  connections_list: () => [],
  secrets_list: () => [],
  get_all_memories: () =>
    ['m1', 'm2', 'm3'].map((id) => ({
      id,
      content: `fact ${id}`,
      category: 'fact',
      source_type: 'chat',
      created_at: '2026-12-01 10:00:00',
      updated_at: '2026-12-01 10:00:00',
    })),
};
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((cmd: string, args?: Record<string, unknown>) => {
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

beforeEach(() => {
  handlers = {};
  localStorage.clear();
});

afterEach(() => cleanup());

/** Renders Settings, opens Memories, and waits for the mount load to finish. */
async function openMemories() {
  const view = render(Settings, { props: { onClose: () => {} } });
  const tab = [...view.container.querySelectorAll('button.seg-btn')].find((b) => b.textContent?.trim() === 'Memories');
  await fireEvent.click(tab!);
  await waitFor(() => {
    expect(statValue(view.container, 'Facts stored')).toBe('3');
  }, { container: view.container });
  return view;
}

function labels(container: Element, selector: string): string[] {
  return [...container.querySelectorAll(selector)].map((el) => el.textContent?.trim() ?? '');
}

function statValue(container: Element, label: string): string | undefined {
  const row = [...container.querySelectorAll('.stat-row')].find(
    (r) => r.querySelector('.stat-label')?.textContent?.trim() === label,
  );
  return row?.querySelector('.stat-value')?.textContent?.trim();
}

function toggleFor(container: Element, label: string): Element {
  const row = [...container.querySelectorAll('.form-row')].find(
    (r) => r.querySelector('.form-row-label')?.textContent?.trim() === label,
  );
  return row!.querySelector('.toggle')!;
}

describe('Settings > Memories shows only what works (#1263)', () => {
  it('shows no synthesis or daily log switch', async () => {
    const view = await openMemories();
    const rows = labels(view.container, '.form-row-label');
    expect(rows).not.toContain('Synthesis');
    expect(rows).not.toContain('Daily Log');
  });

  it('shows no typed health values', async () => {
    const view = await openMemories();
    expect(labels(view.container, '.stat-label')).toEqual(['Facts stored']);
    expect(view.container.textContent).not.toContain('2 hours ago');
  });

  it('removes the two old stored keys', async () => {
    localStorage.setItem('pane_synthesis_enabled', 'false');
    localStorage.setItem('pane_daily_log_enabled', 'false');
    const view = await openMemories();
    expect(localStorage.getItem('pane_synthesis_enabled')).toBeNull();
    expect(localStorage.getItem('pane_daily_log_enabled')).toBeNull();
    await fireEvent.click(toggleFor(view.container, 'Memory Toasts'));
    expect(localStorage.getItem('pane_synthesis_enabled')).toBeNull();
    expect(localStorage.getItem('pane_daily_log_enabled')).toBeNull();
  });

  it('shows no raw conversations switch', async () => {
    const view = await openMemories();
    expect(labels(view.container, '.form-row-label')).not.toContain('Include raw conversations in search');
  });

  it('control: keeps the two real switches', async () => {
    const view = await openMemories();
    await fireEvent.click(toggleFor(view.container, 'Extract facts from conversations'));
    expect(localStorage.getItem('pane_memory_enabled')).toBe('false');
    await fireEvent.click(toggleFor(view.container, 'Memory Toasts'));
    expect(localStorage.getItem('pane_memory_toasts')).toBe('false');
  });
});
