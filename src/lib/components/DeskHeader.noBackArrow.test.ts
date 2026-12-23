/**
 * DeskHeader.noBackArrow.test.ts: #1121 (part of #799), spec
 * `docs/spec/home-views.md` §42.4. Moved here from KanbanBoard.noBackArrow.test.ts
 * by #1139 PR 2: the dot, the name, and the buttons are now the Desk frame's
 * band (DeskHeader), not the board's own header, and every assertion is kept.
 * The board header had a "<" arrow ("Back to Notebooks") that did nothing. It
 * is gone. Where it was, the band starts with
 * a small dot in the project's category colour (the colour comes from
 * `api.listCategories()`, the left menu's own source), grey when the project has
 * no category, then the project name. The dot is not a button.
 *
 * jsdom has no layout, so sizes and positions are proven in the c65 real-engine
 * test. Here: the markup, the colour source, the states, the live update, and
 * the dot's accessible name.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import DeskHeader from './DeskHeader.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, activeProject, projects } from '$lib/stores/app';
import { dispatchDataChanged, ENTITY_CATEGORY, ENTITY_NOTE, REASON_CREATED, REASON_EDITED } from '$lib/refreshEvent';
import { stripComments } from '$lib/stores/userReachableScan';
import { mockData } from '../../../vitest-setup';

const win = globalThis.window as any;
if (!win.DOMParser && typeof DOMParser !== 'undefined') win.DOMParser = DOMParser;
if (typeof win.setTimeout !== 'function') win.setTimeout = globalThis.setTimeout.bind(globalThis);
if (typeof win.clearTimeout !== 'function') win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
if (!win.document && typeof document !== 'undefined') win.document = document;
win.addEventListener = globalThis.addEventListener.bind(globalThis);
win.removeEventListener = globalThis.removeEventListener.bind(globalThis);
win.dispatchEvent = globalThis.dispatchEvent.bind(globalThis);
if (typeof (globalThis as any).ResizeObserver !== 'function') {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

const NOW = '2026-12-18T00:00:00Z';
const mkProject = (id: string, name: string, category?: string | null) =>
  ({ id, name, parent_id: null, sort_order: 0, created_at: NOW, updated_at: NOW, ...(category === undefined ? {} : { category }) }) as any;

// Test colours, typed as the mocked `list_categories` would return them.
const COLOR_WORK = '#3366cc';
const COLOR_HOME = '#cc6633';
const COLOR_WORK_RECOLOURED = '#33cc66';

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

let categoriesSpy: ReturnType<typeof vi.spyOn>;

async function mountBoard(project: any, others: any[] = []) {
  const rows = [project, ...others];
  mockData.projects = rows;
  projects.set(rows as any);
  mockData.tasks = [];
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: project.id, projectName: project.name } } as any);
  const result = render(DeskHeader, { props: {} });
  await vi.waitFor(() => expect(result.container.querySelector('.desk-band__left')).toBeTruthy());
  return result;
}

const headerLeft = (c: HTMLElement) => c.querySelector('[data-testid="desk-band"] .desk-band__left') as HTMLElement;
const dotOf = (c: HTMLElement) => c.querySelector('[data-testid="desk-band"] .desk-band__dot') as HTMLElement | null;
async function settle() { for (let i = 0; i < 6; i++) { await Promise.resolve(); await tick(); } }

beforeEach(() => {
  activeNote.set(null);
  activeProject.set(null);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  categoriesSpy = vi.spyOn(api, 'listCategories').mockResolvedValue([
    { category: 'Work', color: COLOR_WORK },
    { category: 'Home', color: COLOR_HOME },
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeNote.set(null);
  projects.set([]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

describe('#1121 the header has no back arrow', () => {
  it('10: no .back-btn, no button before the project name, no title naming Notebook; the only item before the h2 is one non-button .desk-band__dot', async () => {
    const { container } = await mountBoard(mkProject('p-a', 'Alpha', 'Work'));
    await settle();
    expect(container.querySelector('[data-testid="desk-band"] .back-btn')).toBeNull();
    // #1215: the project name itself is a button. It is the only one, and it is inside the h2.
    expect(Array.from(headerLeft(container).querySelectorAll('button')).map((b) => b.parentElement!.tagName)).toEqual(['H2']);
    for (const el of Array.from(container.querySelectorAll('[title], [aria-label]'))) {
      expect(`${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''}`).not.toMatch(/notebook/i);
    }
    const kids = Array.from(headerLeft(container).children);
    const h2 = headerLeft(container).querySelector('h2')!;
    const before = kids.slice(0, kids.indexOf(h2));
    expect(before).toHaveLength(1);
    expect(before[0].classList.contains('desk-band__dot')).toBe(true);
    expect(before[0].tagName).not.toBe('BUTTON');
  });

  it('10 paired: the h2 shows the project name and Project settings is there', async () => {
    const { container } = await mountBoard(mkProject('p-a', 'Alpha', 'Work'));
    expect(headerLeft(container).querySelector('h2')!.textContent).toBe('Alpha');
    expect(container.querySelector('[data-testid="desk-band"] button[title="Project settings"]')).not.toBeNull();
  });
});

describe('#1121 the dot colour comes from list_categories', () => {
  it('12: project A shows A\'s colour and project B shows B\'s', async () => {
    const a = await mountBoard(mkProject('p-a', 'Alpha', 'Work'));
    await vi.waitFor(() => expect(dotOf(a.container)?.style.backgroundColor).toBe(rgb(COLOR_WORK)));
    expect(categoriesSpy).toHaveBeenCalled();
    cleanup();
    const b = await mountBoard(mkProject('p-b', 'Beta', 'Home'));
    await vi.waitFor(() => expect(dotOf(b.container)?.style.backgroundColor).toBe(rgb(COLOR_HOME)));
  });

  it('12 static pair: DeskHeader.svelte calls listCategories; its script and markup have no hex colour literal, #00E4E4, or #666666 outside comments, and the dot rules use the --fg-4 token', () => {
    const src = stripComments(readFileSync(resolve(__dirname, 'DeskHeader.svelte'), 'utf-8'));
    const body = src.slice(0, src.indexOf('<style'));
    expect(body).toContain('listCategories');
    // The scan can match: sample strings.
    const HEX = /['"`]#[0-9a-fA-F]{3,8}['"`]/;
    expect(HEX.test(`const c = '#00E4E4';`)).toBe(true);
    expect(HEX.test(`style:background={color}`)).toBe(false);
    expect(body).not.toMatch(HEX);
    expect(body).not.toMatch(/#00E4E4/i);
    expect(body).not.toMatch(/#666666/i);
    // The dot's own CSS rules name no colour literal either (grey is the --fg-4 token).
    const dotRules = Array.from(src.matchAll(/\.desk-band__dot[^{]*\{[^}]*\}/g)).map((m) => m[0]).join('\n');
    expect(dotRules).toContain('var(--fg-4)');
    expect(dotRules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('#1121 no category, and loading', () => {
  it('13a: a project with category null, empty, or missing shows the grey dot named Uncategorized', async () => {
    for (const category of [null, '', undefined]) {
      const { container } = await mountBoard(mkProject('p-n', 'No category', category));
      await vi.waitFor(() => expect(dotOf(container)?.getAttribute('role')).toBe('img'));
      const dot = dotOf(container)!;
      expect(dot.classList.contains('desk-band__dot--none')).toBe(true);
      expect(dot.style.backgroundColor).toBe('');
      expect(dot.getAttribute('aria-label')).toBe('Uncategorized');
      expect(dot.getAttribute('title')).toBe('Uncategorized');
      cleanup();
    }
  });

  it('13b: a category name missing from the loaded list shows the grey dot with that name', async () => {
    const { container } = await mountBoard(mkProject('p-m', 'Missing', 'Gone'));
    await vi.waitFor(() => expect(dotOf(container)?.getAttribute('role')).toBe('img'));
    const dot = dotOf(container)!;
    expect(dot.classList.contains('desk-band__dot--none')).toBe(true);
    expect(dot.getAttribute('aria-label')).toBe('Gone');
  });

  it('13c: before the list resolves there is no visible dot, and the dot keeps its place (same first child)', async () => {
    let resolveList!: (v: any) => void;
    categoriesSpy.mockImplementation(() => new Promise((r) => { resolveList = r; }));
    const { container } = await mountBoard(mkProject('p-l', 'Loading', 'Work'));
    await settle();
    const early = dotOf(container)!;
    expect(early, 'the place is kept').not.toBeNull();
    expect(early.classList.contains('desk-band__dot--pending')).toBe(true);
    expect(early.getAttribute('role')).toBeNull();
    expect(early.getAttribute('aria-hidden')).toBe('true');
    expect(early.style.backgroundColor).toBe('');
    const firstBefore = headerLeft(container).firstElementChild;
    resolveList([{ category: 'Work', color: COLOR_WORK }]);
    await vi.waitFor(() => expect(dotOf(container)?.getAttribute('role')).toBe('img'));
    expect(headerLeft(container).firstElementChild).toBe(firstBefore);
    expect(dotOf(container)!.classList.contains('desk-band__dot--pending')).toBe(false);
  });

  it('13c: before $projects holds the project there is no visible dot', async () => {
    mockData.projects = [];
    projects.set([]);
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-late', projectName: 'Late' } } as any);
    const { container } = render(DeskHeader, { props: {} });
    await settle();
    const dot = dotOf(container);
    expect(dot, 'the place is kept').not.toBeNull();
    expect(dot!.classList.contains('desk-band__dot--pending')).toBe(true);
    expect(dot!.getAttribute('role')).toBeNull();
  });

  it('13d: listCategories rejecting leaves the board working with no visible dot and no thrown error', async () => {
    categoriesSpy.mockRejectedValue(new Error('boom'));
    const { container } = await mountBoard(mkProject('p-r', 'Rejects', 'Work'));
    await settle();
    expect(container.querySelector('[data-testid="desk-band"]')).not.toBeNull();
    expect(headerLeft(container).querySelector('h2')!.textContent).toBe('Rejects');
    const dot = dotOf(container);
    expect(dot, 'the place is kept').not.toBeNull();
    expect(dot!.getAttribute('role')).toBeNull();
    expect(dot!.classList.contains('desk-band__dot--pending')).toBe(true);
  });
});

describe('#1121 the dot follows live changes, with no remount', () => {
  it('14a: $projects with a different category for the same project changes the dot', async () => {
    const proj = mkProject('p-a', 'Alpha', 'Work');
    const { container } = await mountBoard(proj);
    await vi.waitFor(() => expect(dotOf(container)?.style.backgroundColor).toBe(rgb(COLOR_WORK)));
    const dot = dotOf(container)!;
    projects.set([{ ...proj, category: 'Home' }] as any);
    await settle();
    expect(dotOf(container)).toBe(dot);
    expect(dot.style.backgroundColor).toBe(rgb(COLOR_HOME));
    expect(dot.getAttribute('aria-label')).toBe('Home');
  });

  it('14b: a category event after a recolour re-reads the list once more and the dot changes', async () => {
    const { container } = await mountBoard(mkProject('p-a', 'Alpha', 'Work'));
    await vi.waitFor(() => expect(dotOf(container)?.style.backgroundColor).toBe(rgb(COLOR_WORK)));
    const dot = dotOf(container)!;
    const calls = categoriesSpy.mock.calls.length;
    categoriesSpy.mockResolvedValue([{ category: 'Work', color: COLOR_WORK_RECOLOURED }, { category: 'Home', color: COLOR_HOME }]);
    dispatchDataChanged('Work', ENTITY_CATEGORY, REASON_EDITED);
    await vi.waitFor(() => expect(dot.style.backgroundColor).toBe(rgb(COLOR_WORK_RECOLOURED)));
    expect(categoriesSpy.mock.calls.length).toBe(calls + 1);
    expect(dotOf(container)).toBe(dot);
  });

  it('14c: a note created event does not re-read the list', async () => {
    const { container } = await mountBoard(mkProject('p-a', 'Alpha', 'Work'));
    await vi.waitFor(() => expect(dotOf(container)?.style.backgroundColor).toBe(rgb(COLOR_WORK)));
    vi.spyOn(api, 'readNote').mockRejectedValue(new Error('not needed'));
    const calls = categoriesSpy.mock.calls.length;
    dispatchDataChanged('n-1', ENTITY_NOTE, REASON_CREATED);
    await settle();
    expect(categoriesSpy.mock.calls.length).toBe(calls);
  });
});

describe('#1121 the dot is for sight and for screen readers', () => {
  it('15: role img, label and title equal the category name, not focusable, a click changes nothing, no capital-S Settings', async () => {
    const proj = mkProject('p-a', 'Alpha', 'Work');
    const { container } = await mountBoard(proj);
    await vi.waitFor(() => expect(dotOf(container)?.getAttribute('role')).toBe('img'));
    const dot = dotOf(container)!;
    expect(dot.getAttribute('aria-label')).toBe('Work');
    expect(dot.getAttribute('title')).toBe('Work');
    expect(dot.hasAttribute('tabindex')).toBe(false);
    expect(dot.matches('button, a, [onclick]')).toBe(false);
    // #1215: the project name is a button; the dot is not one, and is not in it.
    expect(dot.closest('button')).toBeNull();
    const canvasBefore = JSON.stringify(get(canvasState));
    const activeBefore = get(activeProject);
    await fireEvent.click(dot);
    await settle();
    expect(JSON.stringify(get(canvasState))).toBe(canvasBefore);
    expect(get(activeProject)).toBe(activeBefore);
    for (const label of [dot.getAttribute('aria-label') ?? '', dot.getAttribute('title') ?? '']) {
      expect(label).not.toContain('Settings');
    }
  });
});
