/**
 * ChatHeader.test.ts: #1215 PR 1 (part of #799), spec `docs/spec/home-views.md` §42.8.
 *
 * The chat's band. Mounted through ChatPanel, as the app mounts it. What the band looks like at each
 * width is measured in the real engine (`tests/e2e/c65-sidebar-overlay-visual.spec.ts`, "#1215 ...").
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Project, Session } from '$lib/types';

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));
vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  getAgents: vi.fn(async () => [{ id: 'ag1', name: 'Zed', is_default: true, is_active: true, runtime_type: 'openrouter', role: 'main' }]),
  listRuntimeConnections: vi.fn(async () => []),
  listAllSessions: vi.fn(async () => []),
  listCategories: vi.fn(async () => [{ category: 'Work', color: '#3366cc' }]),
}));
let dataChanged: ((payload: { entity_type: string }) => void) | null = null;
vi.mock('$lib/refreshEvent', async (orig) => ({
  ...(await orig<typeof import('$lib/refreshEvent')>()),
  subscribeDataChanged: vi.fn((cb: any) => { dataChanged = cb; return Promise.resolve(() => { dataChanged = null; }); }),
}));

import * as api from '$lib/api';
import { ENTITY_CATEGORY } from '$lib/refreshEvent';
import { projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { openSessionRecord } from '$lib/stores/openSessionRecord';
import ChatPanel from './ChatPanel.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

const project = (id: string, name: string, category: string | null) =>
  ({ id, name, category, color: '#ff0000', sort_order: 0, created_at: '', updated_at: '' }) as unknown as Project;
const open = (o: Partial<Session> = {}) => openSessionRecord.set({
  id: 's1', project_id: 'p1', title: 'Launch plan', origin: 'user', agent_id: 'ag1', crew_agent_ids: null,
  created_at: '', last_active_at: '', hidden_at: null, is_active: true, ...o,
} as Session);
const props = (o: Record<string, unknown> = {}) => ({ messages: [], onSendMessage: vi.fn(), showSessionSwitcher: true, ...o }) as any;
const band = () => screen.getByTestId('chat-band');
const dot = () => screen.getByTestId('chat-band-dot');
const briefRow = { id: 'b1', thread_id: 's1', role: 'user', content: 'Do the job', created_at: '', job_id: 'j1', synthetic: true };

beforeEach(() => {
  vi.clearAllMocks();
  projects.set([project('p1', 'Pane Marketing', 'Work'), project('p2', 'Pane App', null)]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  openSessionRecord.set(null);
});
afterEach(() => cleanup());

describe('the place', () => {
  it('#1215 the band names the open session\'s place, not the page', async () => {
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p2', projectName: 'Pane App' } } as any);
    open();
    render(ChatPanel, props({ projectId: 'p2' }));
    expect(screen.getByTestId('chat-band-place').textContent).toBe('Pane Marketing');
    expect(band().textContent).not.toContain('Pane App');
    open({ id: 's2', project_id: 'workspace' });
    await waitFor(() => expect(screen.getByTestId('chat-band-place').textContent).toBe('Home'));
  });

  it('a recovered session belongs to Home, and no open session draws no place', async () => {
    open({ project_id: '__recovered__' });
    render(ChatPanel, props());
    expect(screen.getByTestId('chat-band-place').textContent).toBe('Home');
    openSessionRecord.set(null);
    await waitFor(() => expect(screen.queryByTestId('chat-band-place')).toBeNull());
    expect(screen.queryByTestId('chat-band-dot')).toBeNull();
    expect(screen.getByTestId('ss-trigger').textContent).toContain('Choose a session');
  });

  it('the dot is the category colour, as in the Desk\'s band, never the project\'s own colour', async () => {
    open();
    render(ChatPanel, props());
    await waitFor(() => expect(dot().style.backgroundColor).toBe('rgb(51, 102, 204)'));
    // Recoloured elsewhere: read again.
    vi.mocked(api.listCategories).mockResolvedValue([{ category: 'Work', color: '#009900' }] as any);
    dataChanged!({ entity_type: ENTITY_CATEGORY });
    await waitFor(() => expect(dot().style.backgroundColor).toBe('rgb(0, 153, 0)'));
  });

  it('Home\'s dot has its own class, and a project with no category the uncategorized one', async () => {
    open({ project_id: 'workspace' });
    render(ChatPanel, props());
    expect(dot().className).toContain('chat-band__dot--home');
    expect(dot().getAttribute('style') ?? '').not.toContain('background');
    open({ id: 's2', project_id: 'p2' });
    await waitFor(() => expect(dot().className).toContain('chat-band__dot--none'));
    expect(dot().className).not.toContain('chat-band__dot--home');
  });

  it('a failed category read is logged, and the band still names the place', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.listCategories).mockRejectedValue(new Error('no'));
    open();
    render(ChatPanel, props());
    await waitFor(() => expect(err).toHaveBeenCalledWith(expect.stringContaining('[CHAT-BAND]'), expect.any(Error)));
    expect(screen.getByTestId('chat-band-place').textContent).toBe('Pane Marketing');
    err.mockRestore();
    vi.mocked(api.listCategories).mockResolvedValue([{ category: 'Work', color: '#3366cc' }] as any);
  });
});

describe('the place name has no hover text', () => {
  // #1232 finding 1: the pane-driver finds "Home", "Jobs", and "Settings" by part of a title.
  it.each([['workspace', 'Home'], ['p3', 'Home office'], ['p4', 'Jobs board']])('#1215 a cut place name in the band sets no title (%s, %s)', async (id, name) => {
    const cut = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(500);
    projects.update((list) => [...list, project('p3', 'Home office', null), project('p4', 'Jobs board', null)]);
    open({ project_id: id });
    render(ChatPanel, props());
    const place = screen.getByTestId('chat-band-place');
    expect(place.textContent).toBe(name);
    const seen = { cut: place.scrollWidth > place.clientWidth + 1, titled: place.hasAttribute('title') };
    cut.mockRestore();
    expect(seen).toEqual({ cut: true, titled: false });
  });
});

describe('a job session', () => {
  it('#1215 a job session: Back, the dot, the name, the Job tag, no New session, and one Back in the chat', async () => {
    const onBackClick = vi.fn();
    open({ origin: 'schedule', title: 'Weekly funnel report' });
    const { container } = render(ChatPanel, props({ messages: [briefRow], showBackButton: true, onBackClick }));
    await waitFor(() => expect(container.querySelector('.job-brief')).not.toBeNull());
    const b = band();
    const backs = screen.getAllByRole('button', { name: 'Back to previous session' });
    expect(backs, 'one Back in the whole chat').toHaveLength(1);
    expect(b.contains(backs[0])).toBe(true);
    expect(backs[0].getAttribute('title')).toBe('Back (⌘[)');
    expect(b.contains(dot())).toBe(true);
    expect(screen.queryByTestId('chat-band-place'), 'the dot only').toBeNull();
    expect(screen.getByTestId('ss-trigger').textContent).toContain('Weekly funnel report');
    expect(screen.getByTestId('ss-job-cue').textContent).toBe('Job');
    expect(screen.queryByTestId('ss-new-line')).toBeNull();
    expect(await screen.findByTestId('ss-crew-add-btn')).toBeTruthy();
    await fireEvent.click(backs[0]);
    expect(onBackClick).toHaveBeenCalledTimes(1);
  });

  it('with nowhere to go back to there is no Back, and the rest is the same', () => {
    open({ origin: 'spawn', title: 'Digest' });
    render(ChatPanel, props({ showBackButton: false }));
    expect(screen.queryByRole('button', { name: 'Back to previous session' })).toBeNull();
    expect(screen.getByTestId('ss-job-cue')).toBeTruthy();
    expect(screen.queryByTestId('ss-new-line')).toBeNull();
  });
});

describe('where the band is', () => {
  it('#1215 the band is off in the onboarding chat, and still there when the composer is read-only', async () => {
    const { unmount } = render(ChatPanel, props({ showSessionSwitcher: false }));
    expect(screen.queryByTestId('chat-band')).toBeNull();
    unmount();
    open();
    const agent = { id: 'ag1', name: 'Zed', is_active: false, runtime_type: 'openrouter' };
    const { container } = render(ChatPanel, props({ readOnlyState: { reason: 'agent', agent } }));
    expect((screen.getByTestId('ss-new-line') as HTMLButtonElement).disabled).toBe(false);
    expect(band().contains(screen.getByTestId('ss-trigger'))).toBe(true);
    expect(container.querySelector('[data-testid="composer-row"]'), 'no empty row').toBeNull();
  });

  it('it is the first thing in the chat, above the error banners', () => {
    const { container } = render(ChatPanel, props({ connectionError: 'No connection' }));
    expect(container.querySelector('.chat-panel')!.firstElementChild).toBe(band());
  });

  it('no title in the band is one the pane-driver looks for', async () => {
    open({ project_id: 'workspace' });
    render(ChatPanel, props({ showBackButton: true }));
    await screen.findByTestId('ss-crew-add-btn');
    const titles = Array.from(band().querySelectorAll('[title]')).map((e) => e.getAttribute('title')).join(' ');
    expect(titles).not.toMatch(/Home|Jobs|Settings/);
  });
});

describe('the band\'s look is the app\'s tokens', () => {
  /** The band's rules: all of ChatHeader's, and the marked block of SessionSwitcher's. */
  const bandCss = () => {
    const header = readFileSync(resolve(__dirname, 'ChatHeader.svelte'), 'utf8');
    const switcher = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    const block = switcher.slice(switcher.indexOf('/* #1215 band: start */'), switcher.indexOf('/* #1215 band: end */'));
    expect(block.length, 'the band block is marked').toBeGreaterThan(200);
    return header.slice(header.indexOf('<style')) + block;
  };
  /** Typed colours and sizes. A hairline (`1px solid`), a circle (`50%`), and the hidden-word clip are not sizes of the design. */
  const typed = (css: string) => css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\b1px solid\b/g, '')
    .replace(/\.ss-word \{[^}]*\}/g, '')
    .match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b\d*\.?\d+(?:px|rem|em|vh|vw)\b|font-weight:\s*\d+/g) ?? [];

  it('#1215 the band has no typed colour or size', () => {
    expect(typed(bandCss())).toEqual([]);
  });

  it('the scan finds one when it is there (injection proof)', () => {
    for (const bad of ['.x { color: #00e4e4; }', '.x { height: 34px; }', '.x { background: rgba(0, 0, 0, 0.5); }', '.x { font-weight: 600; }']) {
      expect(typed(bandCss() + bad), bad).toHaveLength(1);
    }
  });

  it('the picker\'s dots have no typed colour either', () => {
    const switcher = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    expect(switcher.slice(0, switcher.indexOf('<style'))).not.toMatch(/#[0-9a-fA-F]{6}/);
    expect(switcher).not.toMatch(/\.color \?\?/);
  });
});

describe('messages fade out under the header (#1253)', () => {
  const panel = () => readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
  /** The fade's own rules. */
  const fadeCss = () => (panel().match(/\.chat-fade(?:-anchor)? \{[^}]*\}/g) ?? []).join('\n');
  const typedIn = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    .match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b\d*\.?\d+(?:px|rem|em|vh|vw)\b/g) ?? [];

  it('#1253 the fade sits before the messages, and only with the header', () => {
    const { container, unmount } = render(ChatPanel, props({ connectionError: 'No connection' }));
    const fade = screen.getByTestId('chat-fade');
    expect(fade.getAttribute('aria-hidden')).toBe('true');
    const area = container.querySelector('.messages-area')!;
    expect(area.previousElementSibling!.contains(fade), 'right before the messages, under the banners').toBe(true);
    unmount();
    render(ChatPanel, props({ showSessionSwitcher: false }));
    expect(screen.queryByTestId('chat-fade')).toBeNull();
  });

  it('#1253 the fade has no typed colour or size', () => {
    const css = fadeCss();
    expect(css, 'it paints from the chat\'s own ground (#1261)').toContain('linear-gradient(var(--chat-ground), transparent)');
    const chat = (panel().match(/\.chat-panel \{[^}]*\}/) ?? [''])[0];
    expect(chat, 'and that is what the chat is painted with').toContain('background: var(--chat-ground);');
    expect(typedIn(css)).toEqual([]);
    for (const bad of ['.chat-fade { height: 16px; }', '.chat-fade { background: #0a0a0f; }']) {
      expect(typedIn(css + bad), `injection proof: ${bad}`).toHaveLength(1);
    }
  });

  it('#1253 the fade grows with the scroll, up to its token, and is nothing at the top', async () => {
    const { container } = render(ChatPanel, props({ messages: [briefRow] }));
    const area = container.querySelector('.messages-area') as HTMLElement;
    const fade = screen.getByTestId('chat-fade');
    expect(fade.style.height).toBe('min(0px, var(--chat-fade-h))');
    let top = 30;
    Object.defineProperty(area, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v; } });
    await fireEvent.scroll(area);
    expect(fade.style.height).toBe('min(30px, var(--chat-fade-h))');
    top = 0;
    await fireEvent.scroll(area);
    expect(fade.style.height).toBe('min(0px, var(--chat-fade-h))');
  });
});
