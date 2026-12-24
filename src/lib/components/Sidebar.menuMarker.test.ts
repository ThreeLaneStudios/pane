/**
 * #809 - one marker for the current page, an icon for pinned.
 *
 * Matt's ruling (2026-12-11): the Menu button never carries the page marker.
 * Its icon is three lines when the menu is not pinned and a left chevron when
 * pinned open. The current page keeps the left bar, teal icon, and teal label;
 * the band behind the row goes (top rows, project rows, folder rows).
 * #1244: project rows lose the bar; the caret marks the open one.
 *
 * jsdom has no layout and #3190 bans width and position assertions, so this
 * checks classes, attributes, and CSS text only.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import Sidebar from './Sidebar.svelte';
import * as api from '$lib/api';
import { sidebarMenuOpen } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';

const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') {
  win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
}
if (typeof win.removeEventListener !== 'function') {
  win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const sidebarSource = stripComments(readFileSync(resolve(__dirname, 'Sidebar.svelte'), 'utf-8'));

function ruleBody(selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = sidebarSource.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : null;
}

function mount() {
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([]);
  return render(Sidebar, { props: {} });
}

beforeEach(() => {
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sidebarMenuOpen.set(false);
});

describe('#809 - Menu button is not a page marker', () => {
  it('pinned on Home: exactly one .nav-item.active, it is Home, and Menu has no active class', () => {
    sidebarMenuOpen.set(true);
    const { container } = mount();
    const active = container.querySelectorAll('.nav-item.active');
    expect(active.length).toBe(1);
    expect(active[0].getAttribute('title')).toBe('Home');
    const menu = screen.getByLabelText('Toggle sidebar menu');
    expect(menu.classList.contains('active')).toBe(false);
  });

  it('not pinned: Menu has no active class either', () => {
    sidebarMenuOpen.set(false);
    mount();
    const menu = screen.getByLabelText('Toggle sidebar menu');
    expect(menu.classList.contains('active')).toBe(false);
  });

  it('keeps the aria-label, title, and aria-expanded the other code relies on', () => {
    mount();
    const menu = screen.getByLabelText('Toggle sidebar menu');
    expect(menu.getAttribute('title')).toBe('Toggle Menu (⌘⇧\\)');
    expect(menu.hasAttribute('aria-expanded')).toBe(true);
  });
});

describe('#809 - Menu icon shows pinned state', () => {
  it('pinned: data-pinned is true and the icon is the left chevron, no three lines', () => {
    sidebarMenuOpen.set(true);
    mount();
    const icon = screen.getByTestId('menu-toggle-icon');
    expect(icon.getAttribute('data-pinned')).toBe('true');
    const points = Array.from(icon.querySelectorAll('polyline')).map((p) => p.getAttribute('points'));
    expect(points).toEqual(['11 17 6 12 11 7', '18 17 13 12 18 7']);
    expect(icon.querySelectorAll('line').length).toBe(0);
    expect(icon.getAttribute('stroke')).toBe('currentColor');
    expect(icon.getAttribute('stroke-width')).toBe('2');
  });

  it('not pinned: data-pinned is false and the icon is three lines, no chevron', () => {
    sidebarMenuOpen.set(false);
    mount();
    const icon = screen.getByTestId('menu-toggle-icon');
    expect(icon.getAttribute('data-pinned')).toBe('false');
    expect(icon.querySelectorAll('line').length).toBe(3);
    expect(icon.querySelectorAll('polyline').length).toBe(0);
  });
});

describe('#809 - the current-page band is gone, the bar and teal stay', () => {
  it.each(['.nav-item.active', '.project-item.active'])(
    '%s has no background declaration',
    (selector) => {
      const body = ruleBody(selector);
      // The rule may be gone entirely, or present without a background.
      if (body !== null) expect(body).not.toMatch(/background/);
      expect(sidebarSource).not.toMatch(
        new RegExp(selector.replace(/\./g, '\\.') + '\\s*\\{[^}]*background\\s*:')
      );
    }
  );

  it.each(['.nav-item.active::before'])(
    '%s keeps the teal bar',
    (selector) => {
      const body = ruleBody(selector);
      expect(body).not.toBeNull();
      expect(body).toMatch(/background:\s*#00E4E4/);
    }
  );

  // #1244 (Matt, Dec 24): a project row is marked by its caret, not the bar.
  it('#1244 a project row draws no bar', () => {
    expect(sidebarSource).not.toMatch(/\.project-item[^{,]*::before/);
  });

  it('nav-item keeps the teal icon and teal label for the current page', () => {
    expect(ruleBody('.nav-item.active svg')).toMatch(/stroke:\s*#00E4E4/);
    expect(ruleBody('.nav-item.active .nav-label')).toMatch(/color:\s*#00E4E4/);
  });

  it('hover keeps its light background', () => {
    expect(ruleBody('.nav-item:hover')).toMatch(/background:\s*rgba\(255,255,255,0\.05\)/);
  });
});
