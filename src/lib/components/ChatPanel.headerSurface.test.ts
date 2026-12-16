/**
 * ChatPanel.headerSurface.test.ts: #899 (part of #799), spec §42.2.
 *
 * Once the Desk stops changing the session, a Home session can be open while
 * a project page is on screen. `ChatSidebar` hands `ChatPanel` the session's
 * project as `projectId`, and `'__global__'` for a Home session. The session
 * header (`SessionDropdownHeader`, mounted only on a project page) used to get
 * that `'__global__'` straight through: `list_sessions('__global__')` returns
 * nothing (title stuck on loading, empty list) and "New session" would write a
 * row under a surface nothing lists. A Home session must give the header
 * `'workspace'`. A project session gives the project id, as before.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';

const { headerProps } = vi.hoisted(() => ({ headerProps: [] as any[] }));

// Records the props ChatPanel hands the header, then renders the real header.
vi.mock('./SessionDropdownHeader.svelte', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  const wrapped = (anchor: any, props: any) => {
    headerProps.push(props);
    return original.default(anchor, props);
  };
  return { ...original, default: wrapped };
});

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
});

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

beforeEach(() => {
  headerProps.length = 0;
});

function renderPanel(projectId: string | undefined) {
  return render(ChatPanel, {
    messages: [],
    onSendMessage: vi.fn(),
    showHeader: true,
    projectId,
    headerTitle: 'General',
  } as any);
}

describe('#899 the session header gets the open session surface', () => {
  it("a Home session ('__global__') gives the header 'workspace'", () => {
    renderPanel('__global__');
    expect(headerProps.length).toBeGreaterThan(0);
    expect(headerProps.at(-1).projectId).toBe('workspace');
  });

  it("an absent projectId (ChatPanel's own default) also gives the header 'workspace'", () => {
    renderPanel(undefined);
    expect(headerProps.at(-1).projectId).toBe('workspace');
  });

  // PIN (control, passes on main by design): a project session is unchanged.
  it('PIN: a project session gives the header the project id', () => {
    renderPanel('proj-b');
    expect(headerProps.at(-1).projectId).toBe('proj-b');
  });
});
