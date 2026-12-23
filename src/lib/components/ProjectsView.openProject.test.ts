/**
 * ProjectsView.openProject.test.ts: #1161 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * A row on All Projects opens the project's board, the same one click as the left menu. The gear
 * on the row opens the project's settings; the star does neither. The row is a tab stop and Enter
 * or Space opens it only when the row itself has focus.
 *
 * `openPlace` is the real function (#1215: the row names a place), so its effect on the Desk is read
 * through the one `navigateTo` it calls: no second `kanban` navigation is written in this file.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { tick } from 'svelte';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as api from '$lib/api';
import type { Project, CategoryWithColor } from '$lib/types';

const navigateTo = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/services/navigation', () => ({ navigateTo }));

import ProjectsView from './ProjectsView.svelte';

const win = globalThis.window as any;
if (typeof win.addEventListener !== 'function') win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
if (typeof win.removeEventListener !== 'function') win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const PROJECT = {
  id: 'proj-open-1', name: 'Open Test Project', parent_id: undefined, category: 'Work', sort_order: 0,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', is_system: false, is_favorite: false,
} as unknown as Project;

async function mountRow() {
  vi.spyOn(api, 'listProjects').mockResolvedValue([PROJECT]);
  vi.spyOn(api, 'listCategories').mockResolvedValue([{ category: 'Work', color: '#AABBCC' } as CategoryWithColor]);
  vi.spyOn(api, 'getProjectNoteCounts').mockResolvedValue(new Map([[PROJECT.id, 3]]));
  render(ProjectsView, { props: {} });
  await screen.findByText(PROJECT.name);
  await tick();
  return document.querySelector('tbody tr') as HTMLElement;
}

const gear = (row: HTMLElement) => row.querySelector('button[title="Project settings"]') as HTMLElement;
const star = (row: HTMLElement) => row.querySelector('button[title="Pin to sidebar"]') as HTMLElement;
const lastView = () => (navigateTo.mock.calls.at(-1) as unknown as [{ view: string; projectId: string }] | undefined)?.[0];

beforeEach(() => navigateTo.mockClear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('All Projects: a row opens the board (#1161)', () => {
  it('a click on the row opens the project board on All cards, not its settings', async () => {
    const row = await mountRow();
    await fireEvent.click(screen.getByText(PROJECT.name));
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(lastView()).toMatchObject({ view: 'kanban', projectId: PROJECT.id });
    expect(navigateTo.mock.calls.some((c) => (c as unknown as [{ view: string }])[0].view === 'project_config')).toBe(false);
    expect(row).toBeTruthy();
  });

  it('the gear opens the project settings and never the board', async () => {
    const row = await mountRow();
    await fireEvent.click(gear(row));
    expect(navigateTo).toHaveBeenCalledTimes(1);
    expect(lastView()).toMatchObject({ view: 'project_config', projectId: PROJECT.id });
  });

  it('the star opens neither the board nor the settings', async () => {
    const row = await mountRow();
    await fireEvent.click(star(row));
    await tick();
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it('the row is a tab stop', async () => {
    const row = await mountRow();
    expect(row.getAttribute('tabindex')).toBe('0');
  });

  it('Enter and Space on the row open the board', async () => {
    const row = await mountRow();
    await fireEvent.keyDown(row, { key: 'Enter' });
    expect(lastView()).toMatchObject({ view: 'kanban', projectId: PROJECT.id });
    navigateTo.mockClear();
    await fireEvent.keyDown(row, { key: ' ' });
    expect(lastView()).toMatchObject({ view: 'kanban', projectId: PROJECT.id });
  });

  it('Enter on the gear acts on the gear only: no board is opened by the row', async () => {
    const row = await mountRow();
    await fireEvent.keyDown(gear(row), { key: 'Enter' });
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it('Enter on the star acts on the star only: no board is opened by the row', async () => {
    const row = await mountRow();
    await fireEvent.keyDown(star(row), { key: 'Enter' });
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it('another key on the row does nothing', async () => {
    const row = await mountRow();
    await fireEvent.keyDown(row, { key: 'a' });
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it('source pin: the page writes no $activeNotebook, and adds no kanban navigation of its own', () => {
    const src = readFileSync(resolve(__dirname, 'ProjectsView.svelte'), 'utf8');
    expect(src).not.toMatch(/\$activeNotebook|activeNotebook/);
    expect(src).not.toMatch(/view:\s*['"]kanban['"]/);
    expect(src).toMatch(/openPlace\(project\.id\)/);
  });
});
