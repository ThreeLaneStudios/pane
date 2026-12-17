/**
 * #908 - the Calendar page is gone. The left menu has no Calendar row, and
 * the rows that stay (Home, All Tasks, Trash, All Projects) are still there.
 * Also a source guard: the page's files are deleted and CanvasRenderer has no
 * `calendar` branch left.
 *
 * jsdom has no layout, so this checks DOM text, attributes, and file text only.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { existsSync, readFileSync } from 'fs';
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

describe('#908 - no Calendar row in the left menu', () => {
  it('pinned open: no Calendar button, no Calendar label, the other top rows remain', () => {
    sidebarMenuOpen.set(true);
    const { container } = mount();
    const titles = Array.from(container.querySelectorAll('.nav-item')).map((el) => el.getAttribute('title'));
    // The rows that stay prove the query is looking at the real menu.
    for (const kept of ['Home', 'All Tasks', 'Trash']) {
      expect(titles, `'${kept}' must still be in the menu`).toContain(kept);
    }
    expect(container.textContent).toContain('All Projects');
    expect(container.querySelector('button[title="Calendar"]')).toBeNull();
    const labels = Array.from(container.querySelectorAll('.nav-label')).map((el) => el.textContent?.trim());
    expect(labels.length).toBeGreaterThan(0);
    expect(labels).not.toContain('Calendar');
  });

  it('not pinned: no Calendar button either', () => {
    sidebarMenuOpen.set(false);
    const { container } = mount();
    expect(container.querySelectorAll('.nav-item').length).toBeGreaterThan(0);
    expect(container.querySelector('button[title="Calendar"]')).toBeNull();
  });
});

describe('#908 - the Calendar page files are gone', () => {
  it('CalendarView.svelte and calendarCreation.ts do not exist', () => {
    expect(existsSync(resolve(__dirname, 'CalendarView.svelte'))).toBe(false);
    expect(existsSync(resolve(__dirname, 'calendarCreation.ts'))).toBe(false);
  });

  it("CanvasRenderer.svelte has no 'calendar' view branch (scan is non-empty and sees search_results)", () => {
    const src = readFileSync(resolve(__dirname, 'CanvasRenderer.svelte'), 'utf-8');
    expect(src.length).toBeGreaterThan(0);
    expect(src).toContain('search_results');
    expect(src).not.toMatch(/['"]calendar['"]/);
    expect(src).not.toContain('CalendarView');
  });
});
