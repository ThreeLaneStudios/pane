/**
 * #1410 — the search shortcut, on the mounted Home page.
 *
 * With Shift held, a keyboard reports the letter as `F`. The page compared
 * `e.key === 'f'`, so a keydown carrying `F` did not open the search box.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import * as api from '$lib/api';
import Page from './+page.svelte';

// `+page.svelte` pulls in modules that call window.addEventListener at import.
vi.hoisted(() => {
  const win = globalThis.window as any;
  if (typeof win.addEventListener !== 'function') {
    win.addEventListener = (globalThis as any).addEventListener?.bind(globalThis) ?? (() => {});
    win.removeEventListener = (globalThis as any).removeEventListener?.bind(globalThis) ?? (() => {});
  }
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'should_show_onboarding' ? false : [])),
  convertFileSrc: (p: string) => p,
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ setZoom: async () => {} }),
}));

async function mountHome() {
  vi.spyOn(api, 'getActiveSession').mockResolvedValue({ id: 'thread-1410' } as any);
  vi.spyOn(api, 'getAgents').mockResolvedValue([] as any);
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([]);
  vi.spyOn(api, 'listProjects').mockResolvedValue([]);
  const utils = render(Page);
  await utils.findByTestId('app-loaded');
  return utils;
}

async function press(init: KeyboardEventInit) {
  await fireEvent.keyDown(document.body, init);
  await tick();
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('#1410 search shortcut', () => {
  it.each([
    ['Ctrl+Shift with F', { key: 'F', ctrlKey: true, shiftKey: true }],
    ['Cmd+Shift with F', { key: 'F', metaKey: true, shiftKey: true }],
    ['Cmd+Shift with f', { key: 'f', metaKey: true, shiftKey: true }],
  ])('%s opens the search box', async (_name, init) => {
    await mountHome();
    expect(document.querySelector('.quick-switcher-modal')).toBeNull();
    await press(init);
    expect(document.querySelector('.quick-switcher-modal')).not.toBeNull();
  });

  it('Ctrl+F without Shift does not open it', async () => {
    await mountHome();
    await press({ key: 'f', ctrlKey: true });
    expect(document.querySelector('.quick-switcher-modal')).toBeNull();
  });
});
