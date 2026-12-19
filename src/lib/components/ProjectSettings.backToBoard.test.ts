/**
 * ProjectSettings.backToBoard.test.ts: #913 (part of #799), spec
 * `docs/spec/home-views.md` §42.7. Opened from the board's gear, the back link
 * reads "Board" and returns to the same folder tab. Any other way in, it stays
 * "All Projects" and goes to the project list.
 *
 * #1139 PR 3: the back link is the Desk band's Board button now (the page
 * registers it, the band draws it), so every case mounts the band beside the
 * page and finds the link by the band's test id. What each case asserts is the
 * same as before.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import ProjectSettings from './ProjectSettings.svelte';
import DeskHeader from './DeskHeader.svelte';
import { canvasState } from '$lib/stores/canvas';
import { deskActions } from '$lib/stores/deskActions';
import * as navigation from '$lib/services/navigation';
import { boardReturn, rememberBoardReturn, clearBoardReturn } from '$lib/stores/boardReturn';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(),
  listen: vi.fn().mockResolvedValue(() => {}),
}));

const PROJECT_ID = 'proj-1';

function installInvokeMock() {
  invokeMock.mockImplementation(async (cmd: string) => {
    switch (cmd) {
      case 'list_categories': return [];
      case 'get_project_settings':
        return { id: PROJECT_ID, name: 'Test Project', color: null, category: null, is_favorite: false, description: '' };
      case 'get_project_or_folder':
        return {
          id: PROJECT_ID, name: 'Test Project', description: '', color: null, parent_id: null, sort_order: 0,
          created_at: '', updated_at: '', category: null, is_system: false, is_favorite: false, default_folder_id: null,
        };
      case 'get_folders': return [];
      case 'get_hidden_folder_ids': return [];
      case 'list_context_pins': return [];
      case 'get_project_memory': return { exists: false, content: '', word_count: 0, token_estimate: 0, id: '' };
      case 'get_agents': return [];
      case 'ai_list_runtime_connections': return [];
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
beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  deskActions.set(null);
  installInvokeMock();
  clearBoardReturn();
  navSpy = vi.spyOn(navigation, 'navigateTo').mockResolvedValue({} as any);
});
afterEach(() => {
  cleanup();
  navSpy.mockRestore();
  vi.clearAllMocks();
  clearBoardReturn();
});

// The page and the band beside it, as the frame puts them: the page registers the way out, the band draws it.
function renderPage(props: { projectId?: string }) {
  canvasState.set({ view: 'project_config', data: {}, context: props.projectId ? { projectId: props.projectId } : {} } as any);
  if (!document.querySelector('[data-testid="desk-band"]')) render(DeskHeader, {});
  return render(ProjectSettings, props);
}

async function backLink(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="desk-band-board"]');
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });
}

describe('ProjectSettings back link (#913)', () => {
  it('opened with a record for this project, the back link reads "Board" and returns to the board on the same folder', async () => {
    rememberBoardReturn(PROJECT_ID, 'folder-beta');
    renderPage({ projectId: PROJECT_ID });
    const link = await backLink();
    expect(link.textContent?.trim()).toBe('Board');
    await fireEvent.click(link);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: PROJECT_ID, folderId: 'folder-beta' });
    expect(get(boardReturn)).toBeNull();
  });

  it('GUARD (passes before and after): opened with no record, the link reads "All Projects" and goes to the project list', async () => {
    renderPage({ projectId: PROJECT_ID });
    const link = await backLink();
    expect(link.textContent?.trim()).toBe('All Projects');
    await fireEvent.click(link);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'project_list' });
  });

  it('a record for another project is ignored', async () => {
    rememberBoardReturn('some-other-project', 'folder-x');
    renderPage({ projectId: PROJECT_ID });
    const link = await backLink();
    expect(link.textContent?.trim()).toBe('All Projects');
    await fireEvent.click(link);
    expect(navSpy).toHaveBeenCalledWith({ view: 'project_list' });
    // The other project's record is left alone.
    expect(get(boardReturn)).toEqual({ projectId: 'some-other-project', folderId: 'folder-x' });
  });

  it('after returning once, a second visit by the right-click route reads "All Projects"', async () => {
    rememberBoardReturn(PROJECT_ID, null);
    const first = renderPage({ projectId: PROJECT_ID });
    await fireEvent.click(await backLink());
    expect(navSpy).toHaveBeenCalledWith({ view: 'kanban', projectId: PROJECT_ID, folderId: undefined });
    first.unmount();

    renderPage({ projectId: PROJECT_ID });
    const link = await backLink();
    expect(link.textContent?.trim()).toBe('All Projects');
  });

  it('leaving the page by any other route drops the record, so a later visit by the right-click route reads "All Projects"', async () => {
    rememberBoardReturn(PROJECT_ID, 'folder-beta');
    const first = renderPage({ projectId: PROJECT_ID });
    expect((await backLink()).textContent?.trim()).toBe('Board');
    first.unmount();
    expect(get(boardReturn)).toBeNull();
  });

  it('GUARD (passes before and after): create mode (no project) still reads "All Projects" and Cancel goes to the project list', async () => {
    rememberBoardReturn(PROJECT_ID, 'folder-beta');
    renderPage({});
    const link = await backLink();
    expect(link.textContent?.trim()).toBe('All Projects');
    await fireEvent.click(link);
    expect(navSpy).toHaveBeenLastCalledWith({ view: 'project_list' });
    navSpy.mockClear();
    await fireEvent.click(screen.getByText('Cancel'));
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith({ view: 'project_list' });
  });
});
