/**
 * #771 — mounted-component proof that a menu pinned open with the toggle
 * moves the page over, and that hover-open alone does not.
 *
 * Mounts the real Home page (`+page.svelte`, which mounts the real
 * `Sidebar.svelte`) and drives the real `sidebarMenuOpen` store and the real
 * hover handlers. No width or position is asserted (#3190 bans them; jsdom
 * has no layout). What is asserted:
 *   - the `.app` root carries `menu-pinned` exactly when the store is true;
 *   - hover-open sets `.expanded` on the sidebar but never `menu-pinned`;
 *   - the CSS variable the spacer and the Home chat panel read
 *     (`--sidebar-rail-width`) resolves to the menu width when pinned and to
 *     the rail width otherwise. jsdom applies the component's own <style>
 *     rules and resolves custom properties through getComputedStyle (it does
 *     NOT resolve `var()` inside `width`/`left`, so the consumers are pinned
 *     by the source test in page.pinned-menu-pushes-content.test.ts).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import * as api from '$lib/api';
import Page from './+page.svelte';
import { sidebarMenuOpen } from '$lib/stores/app';

// `+page.svelte` pulls in modules that call window.addEventListener at import.
vi.hoisted(() => {
  const win = globalThis.window as any;
  if (typeof win.addEventListener !== 'function') {
    win.addEventListener = (globalThis as any).addEventListener?.bind(globalThis) ?? (() => {});
    win.removeEventListener = (globalThis as any).removeEventListener?.bind(globalThis) ?? (() => {});
  }
});

// Every backend list call answers "empty"; the commands the page treats as
// scalars are stubbed per-test below.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'should_show_onboarding' ? false : [])),
  convertFileSrc: (p: string) => p,
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ setZoom: async () => {} }),
}));

const railWidth = (el: Element) =>
  getComputedStyle(el).getPropertyValue('--sidebar-rail-width').trim();

async function mountHome() {
  vi.spyOn(api, 'getActiveSession').mockResolvedValue({ id: 'thread-771' } as any);
  vi.spyOn(api, 'getAgents').mockResolvedValue([] as any);
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([]);
  vi.spyOn(api, 'listProjects').mockResolvedValue([]);
  const utils = render(Page);
  await utils.findByTestId('app-loaded');
  // Re-query on every access: the page can swap the node while it settles.
  const q = () => utils.getByTestId('app-loaded');
  return {
    get app() { return q(); },
    get sidebar() { return q().querySelector('[data-testid="sidebar"]') as HTMLElement; },
  };
}

afterEach(() => {
  cleanup();
  sidebarMenuOpen.set(false);
  vi.restoreAllMocks();
});

describe('#771 pinned menu pushes the content (mounted)', () => {
  it('closed menu: no pinned class, rail variable is the 40px rest value', async () => {
    sidebarMenuOpen.set(false);
    const h = await mountHome();
    expect(h.app.classList.contains('menu-pinned')).toBe(false);
    expect(railWidth(h.app)).toBe('40px');
  });

  it('pinned (sidebarMenuOpen true): .app carries the pinned class and the rail variable is the menu width', async () => {
    sidebarMenuOpen.set(true);
    const h = await mountHome();
    expect(h.app.classList.contains('menu-pinned')).toBe(true);
    expect(railWidth(h.app)).toBe('220px');
    expect(h.sidebar.classList.contains('expanded')).toBe(true);
  });

  it('toggling the store pins and unpins the class on the same mounted page', async () => {
    const h = await mountHome();
    expect(h.app.classList.contains('menu-pinned')).toBe(false);
    sidebarMenuOpen.set(true);
    await tick();
    expect(h.app.classList.contains('menu-pinned')).toBe(true);
    expect(railWidth(h.app)).toBe('220px');
    sidebarMenuOpen.set(false);
    await tick();
    expect(h.app.classList.contains('menu-pinned')).toBe(false);
    expect(railWidth(h.app)).toBe('40px');
  });

  it('hover-open alone expands the menu but does not set the pinned class (it still overlays)', async () => {
    sidebarMenuOpen.set(false);
    const h = await mountHome();
    await fireEvent.mouseEnter(h.sidebar);
    await tick();
    expect(h.sidebar.classList.contains('expanded')).toBe(true);
    expect(h.app.classList.contains('menu-pinned')).toBe(false);
    expect(railWidth(h.app)).toBe('40px');
  });

  it('the pinned rule is a top-level rule (not inside a media query), so it pushes at narrow widths too', async () => {
    sidebarMenuOpen.set(true);
    await mountHome();
    const top: string[] = [];
    const nested: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      const walk = (rules: CSSRuleList, inGroup: boolean) => {
        for (const r of Array.from(rules)) {
          const sel = (r as CSSStyleRule).selectorText;
          if (sel && sel.includes('.menu-pinned')) (inGroup ? nested : top).push(sel);
          const inner = (r as CSSGroupingRule).cssRules;
          if (inner && !sel) walk(inner, true);
        }
      };
      walk(sheet.cssRules, false);
    }
    expect(top.length).toBeGreaterThan(0);
    expect(nested).toEqual([]);
  });
});
