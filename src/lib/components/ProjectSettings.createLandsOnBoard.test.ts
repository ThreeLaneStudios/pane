/**
 * ProjectSettings.createLandsOnBoard.test.ts: #1140 (part of #799), spec
 * `docs/spec/home-views.md` §42.4. After Create Project the Desk opens the new
 * project's board, and the app's project list already holds the project when it
 * does, so the band names it and the tab row draws at once.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import ProjectSettings from './ProjectSettings.svelte';
import * as navigation from '$lib/services/navigation';
import * as api from '$lib/api';
import { projects } from '$lib/stores/app';
import { deskActions } from '$lib/stores/deskActions';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn().mockResolvedValue(() => {}) }));

const NEW_PROJECT = {
  id: 'proj-new', name: 'Marketing Launch', description: '', color: null, category: null,
  is_favorite: true, parent_id: null, sort_order: 0, created_at: '', updated_at: '', default_folder_id: null,
};

function installInvokeMock() {
  invokeMock.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case 'create_project': return NEW_PROJECT;
      case 'get_agents': return [{ id: 'agent-0', name: 'Scout', is_default: true, is_active: true, role: 'main', runtime_type: 'mock', runtime_ref: null, source: 'local', provider: 'mock', model: 'mock-model' }];
      case 'ai_list_runtime_connections': return [{ runtime_type: 'mock', connected: true }];
      case 'list_categories': return [];
      default: return null;
    }
  });
}

beforeAll(() => {
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

let navSpy: ReturnType<typeof vi.spyOn>;
let listedAtNav: any[] | null;
beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  deskActions.set(null);
  projects.set([]);
  installInvokeMock();
  listedAtNav = null;
  navSpy = vi.spyOn(navigation, 'navigateTo').mockImplementation((async () => {
    listedAtNav = get(projects) as any[];
    return {} as any;
  }) as any);
});
afterEach(() => {
  cleanup();
  navSpy.mockRestore();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function fillAndCreate() {
  const name = await screen.findByPlaceholderText('Enter project name...');
  await fireEvent.input(name, { target: { value: 'Marketing Launch' } });
  await waitFor(() => expect(document.querySelector('.apr-pick--sel')).not.toBeNull());
  await fireEvent.click(screen.getByText('Create Project'));
}

describe('#1140 create lands on the new project\'s board', () => {
  it('navigates to the board of the new project, with the project already in the list', async () => {
    vi.spyOn(api, 'listProjects').mockResolvedValue([NEW_PROJECT as any]);
    render(ProjectSettings, { props: {} });
    await fillAndCreate();
    await waitFor(() => expect(navSpy).toHaveBeenCalled());
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'proj-new' });
    expect((listedAtNav ?? []).map((p) => p.id), 'the list held the project when the board was asked for').toEqual(['proj-new']);
  });

  it('still navigates, and logs, when the list refresh fails', async () => {
    vi.spyOn(api, 'listProjects').mockRejectedValue(new Error('list down'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(ProjectSettings, { props: {} });
    await fillAndCreate();
    await waitFor(() => expect(navSpy).toHaveBeenCalled());
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: 'proj-new' });
    expect(err, 'the failure is logged, not swallowed').toHaveBeenCalled();
  });

  it('source guard: handleCreate goes to the board, not to project_config', () => {
    const src = readFileSync('src/lib/components/ProjectSettings.svelte', 'utf8');
    const body = src.slice(src.indexOf('async function handleCreate'), src.indexOf('async function handleCreate') + 1800);
    expect(body).toContain("view: 'kanban'");
    expect(body).not.toContain("view: 'project_config'");
  });
});
