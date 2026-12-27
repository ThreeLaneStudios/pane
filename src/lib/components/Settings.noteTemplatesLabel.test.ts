/**
 * #1300 (piece 1 of #1182): the Settings tab that lists note templates is called
 * "Note templates". Spec `docs/spec/note-templates.md` §32.4. The real
 * Settings.svelte is mounted; only the Tauri `invoke` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(() => Promise.resolve('0.0.0-test')) }));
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
  return { autoSyncEnabled: writable(false), startAutoSync: vi.fn(), stopAutoSync: vi.fn(), lastSyncTime: writable(null) };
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
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (['get_agents', 'connections_list', 'secrets_list', 'ai_list_runtime_connections', 'list_templates'].includes(cmd)) return [];
    if (cmd === 'ai_load_config') return {};
    return null;
  });
});
afterEach(cleanup);

async function open() {
  const Settings = (await import('./Settings.svelte')).default;
  const view = render(Settings, { props: { onClose: () => {} } });
  const tabs = Array.from(view.container.querySelectorAll<HTMLButtonElement>('.seg-btn'));
  return { view, tabs, labels: tabs.map((t) => t.textContent?.trim()) };
}

describe('#1300 the note templates tab', () => {
  it('is labelled "Note templates", and no tab says only "Templates"', async () => {
    const { labels } = await open();
    expect(labels).toContain('Note templates');
    expect(labels).not.toContain('Templates');
  });

  it('opens a list headed "Note templates"', async () => {
    const { view, tabs } = await open();
    await fireEvent.click(tabs.find((t) => /templates/i.test(t.textContent ?? ''))!);
    expect(view.container.querySelector('.tpl-set-eyebrow')?.textContent).toBe('Note templates');
  });
});
