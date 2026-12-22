/**
 * #926 (part of #799): the "Chat side" setting and its saved key. Spec
 * `docs/spec/home-views.md` §42.11. The real Settings.svelte is mounted; only
 * the Tauri `invoke` is faked. Each case imports the modules fresh, so the
 * store is read from `localStorage` the way it is at launch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';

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

const KEY = 'pane-chat-side';
const loadStore = async () => (await import('$lib/stores/app')).chatSide;

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (['get_agents', 'connections_list', 'secrets_list', 'ai_list_runtime_connections'].includes(cmd)) return [];
    if (cmd === 'ai_load_config') return {};
    return null;
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('#926 the chat side is saved on this device', () => {
  it('a fresh start with the saved key "right" reads right', async () => {
    localStorage.setItem(KEY, 'right');
    expect(get(await loadStore())).toBe('right');
  });

  it('a junk saved key reads left, and the next set replaces the junk', async () => {
    localStorage.setItem(KEY, 'middle');
    const chatSide = await loadStore();
    expect(get(chatSide)).toBe('left');
    chatSide.set('nowhere');
    expect(localStorage.getItem(KEY)).toBe('left');
  });

  it('set and update write the key, only ever "left" or "right"', async () => {
    const chatSide = await loadStore();
    chatSide.set('right');
    expect(localStorage.getItem(KEY)).toBe('right');
    chatSide.update(() => 42);
    expect(get(chatSide)).toBe('left');
    expect(localStorage.getItem(KEY)).toBe('left');
    chatSide.update(() => 'right');
    expect(localStorage.getItem(KEY)).toBe('right');
  });

  it('a store that refuses the write is logged as a warning, and the side still changes', async () => {
    const chatSide = await loadStore();
    const full = new Error('QuotaExceededError');
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw full;
    });
    expect(() => chatSide.set('right')).not.toThrow();
    expect(get(chatSide)).toBe('right');
    expect(console.warn).toHaveBeenCalledWith('[CHAT-LAYOUT] Could not save chat side:', full);
  });

  it('a set writes nothing to console.log', async () => {
    const chatSide = await loadStore();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    chatSide.set('right');
    expect(log).not.toHaveBeenCalled();
  });
});

describe('#926 Settings, General, APPEARANCE: "Chat side"', () => {
  async function open() {
    const Settings = (await import('./Settings.svelte')).default;
    const view = render(Settings, { props: { onClose: () => {} } });
    const row = Array.from(view.container.querySelectorAll('.form-row')).find(
      (r) => r.querySelector('.form-row-label')?.textContent === 'Chat side',
    );
    return { view, row, select: row?.querySelector('select.select-input') as HTMLSelectElement };
  }

  it('sits in the APPEARANCE card with Left and Right, its sub-line, and no Save button', async () => {
    const { row, select } = await open();
    expect(row, 'the Chat side row').toBeTruthy();
    expect(row!.closest('.section')?.querySelector('.section-title')?.textContent).toBe('APPEARANCE');
    expect(row!.querySelector('.form-row-sublabel')?.textContent).toBe(
      'The Desk takes the other side. The menu stays on the left.',
    );
    expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([
      ['left', 'Left'],
      ['right', 'Right'],
    ]);
    expect(select.getAttribute('aria-label')).toBe('Chat side');
    expect(row!.querySelector('button')).toBeNull();
  });

  it('choosing Right applies it at once and saves it', async () => {
    const { select } = await open();
    await fireEvent.change(select, { target: { value: 'right' } });
    expect(get(await loadStore())).toBe('right');
    expect(localStorage.getItem(KEY)).toBe('right');
  });

  it('shows the saved value, and follows the store', async () => {
    localStorage.setItem(KEY, 'right');
    const { select } = await open();
    expect(select.value).toBe('right');
    (await loadStore()).set('left');
    await vi.waitFor(() => expect(select.value).toBe('left'));
  });
});
