/**
 * #2339 PR 15c New Sheet button polish, moved here from
 * KanbanBoard.new-sheet-button-polish.test.ts by #1139 PR 2. The buttons are the
 * Desk frame's band (DeskHeader), not the board's own header, and the two
 * per-width breakpoints are replaced by the one measured rule (see
 * newSheetButtonLayout.ts). Every other assertion is kept: the plus glyph is
 * shared, `.btn--outline` (never `.btn--ghost`) is New Sheet's fill, New Sheet
 * sits left of New Note, New Note keeps the filled fill, the label is only in
 * the full form, the icon form is square, the caret holds one row (New Sheet),
 * and the caret's row calls the same create handler.
 *
 * jsdom has no layout, so the band's measured widths are driven by stubbing the
 * boxes it reads. Real fit is proven in the c65 real-engine tests.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import DeskHeader from './DeskHeader.svelte';
import { canvasState } from '$lib/stores/canvas';
import { activeNote, projects } from '$lib/stores/app';
import { deskActions, registerDeskActions } from '$lib/stores/deskActions';

const SOURCE = readFileSync(resolve(__dirname, 'DeskHeader.svelte'), 'utf-8');
const APP_CSS = readFileSync(resolve(__dirname, '../../app.css'), 'utf-8');

function extractCssRule(css: string, selector: string): string {
  const selectorIndex = css.indexOf(`${selector} {`);
  if (selectorIndex === -1) throw new Error(`Selector "${selector}" not found`);
  const openBraceIndex = css.indexOf('{', selectorIndex);
  let depth = 0;
  let i = openBraceIndex;
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  return css.slice(selectorIndex, i + 1);
}

// The widths the band measures: a labelled button and an icon-only button.
const FULL: Record<string, number> = { board: 80, 'new-sheet': 100, 'new-note': 90, settings: 120 };
const ICON = 30;
const SETTINGS_SHORT = 60;
let roomWidth = 5000;
let nameWidth = 100;

beforeEach(() => {
  roomWidth = 5000;
  nameWidth = 100;
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function () { return roomWidth; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const key = this.getAttribute?.('data-measure') ?? '';
    let width = 0;
    if (key === 'left') width = nameWidth;
    else if (key === 'caret') width = ICON;
    else if (key === 'settings-short') width = SETTINGS_SHORT;
    else if (key.endsWith('-icon')) width = ICON;
    else if (key.endsWith('-full')) width = FULL[key.slice(0, -5)] ?? 0;
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON() { return this; } } as DOMRect;
  });
  projects.set([{ id: 'p-1', name: 'Project One', parent_id: null, sort_order: 0, created_at: '', updated_at: '' }] as any);
  activeNote.set(null);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-1', projectName: 'Project One' } } as any);
  deskActions.set(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  projects.set([]);
  deskActions.set(null);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="desk-band-${id}"]`);

async function mount(handlers: Parameters<typeof registerDeskActions>[1] = { newNote: () => {}, newSheet: () => {}, openSettings: () => {} }) {
  registerDeskActions({}, handlers);
  const r = render(DeskHeader, { props: {} });
  await tick();
  return r;
}

/** Sets the room (and the name's natural width) the band measures, and lets it settle. */
async function setRoom(room: number, name = nameWidth) {
  roomWidth = room;
  nameWidth = name;
  // Any band event re-measures: a changed name does. Re-set the canvas state to trigger the same path.
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-1', projectName: `Project One ${room}-${name}` } } as any);
  projects.set([{ id: 'p-1', name: `Project One ${room}-${name}`, parent_id: null, sort_order: 0, created_at: '', updated_at: '' }] as any);
  await tick();
  await tick();
}

describe('New Sheet button polish, now in the band (#2339 PR 15c, #1139)', () => {
  it('New Sheet carries the grid glyph sheet cards use, New Note keeps the plus, and the two are not the same markup (Matt, Dec 19)', async () => {
    const gridGlyph = '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>';
    // Card.svelte's sheet-card glyph, copied path for path (one shared snippet here).
    expect(SOURCE.split(gridGlyph).length - 1).toBe(1);
    expect(readFileSync(resolve(__dirname, 'Card.svelte'), 'utf-8')).toContain(gridGlyph);
    await mount();
    const icon = (id: string) => q(id)!.querySelector('svg')!;
    expect(icon('new-sheet').getAttribute('data-icon')).toBe('grid');
    expect(icon('new-note').getAttribute('data-icon')).toBe('plus');
    expect(icon('new-sheet').innerHTML).not.toBe(icon('new-note').innerHTML);
    // The same grid in the icon state.
    await setRoom(300, 100);
    expect(q('new-sheet')!.classList.contains('desk-btn--icon')).toBe(true);
    expect(icon('new-sheet').getAttribute('data-icon')).toBe('grid');
  });

  it('New Sheet applies .btn--outline and never .btn--ghost (rejected in the locked addendum)', () => {
    expect(SOURCE).toMatch(/class="desk-btn btn--outline"/);
    expect(SOURCE).not.toMatch(/btn--ghost/);
  });

  it('app.css defines .btn--outline as fill-only (transparent bg, accent border/text) and its hover with the accent-soft token', () => {
    const rule = extractCssRule(APP_CSS, '.btn--outline');
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).toMatch(/color:\s*var\(--accent\)/);
    expect(rule).toMatch(/border-color:/);
    const hover = extractCssRule(APP_CSS, '.btn--outline:hover');
    expect(hover).toMatch(/background:\s*var\(--accent-soft\)/);
    expect(hover).toMatch(/border-color:\s*var\(--accent\)/);
  });

  it('New Note keeps the filled accent fill (.btn--primary), and every band button shares the one .desk-btn box', () => {
    const rule = extractCssRule(APP_CSS, '.btn--primary');
    expect(rule).toMatch(/background:\s*var\(--accent\)/);
    for (const id of ['board', 'new-sheet', 'new-note', 'settings']) {
      expect(SOURCE, id).toContain(`data-testid="desk-band-${id}"`);
    }
    const box = extractCssRule(APP_CSS, '.desk-btn');
    expect(box).toMatch(/height:\s*var\(--desk-control-h\)/);
    expect(box).toMatch(/padding:\s*0 var\(--desk-btn-pad-x\)/);
  });

  it('New Sheet sits left of New Note, and Project settings is last', async () => {
    await mount();
    const order = Array.from(document.querySelectorAll('.desk-band__actions > button')).map((b) => b.getAttribute('data-testid'));
    expect(order).toEqual(['desk-band-new-sheet', 'desk-band-new-note', 'desk-band-settings']);
  });

  it('with room, every label shows and no caret is drawn', async () => {
    await mount();
    expect(q('new-sheet')!.textContent).toContain('New Sheet');
    expect(q('new-note')!.textContent).toContain('New Note');
    expect(q('settings')!.textContent).toContain('Project settings');
    expect(q('caret')).toBeNull();
  });

  it('the icon form keeps its title and aria-label, and is the square .desk-btn--icon', async () => {
    await mount();
    await setRoom(300, 100);
    const sheet = q('new-sheet')!;
    expect(sheet.classList.contains('desk-btn--icon')).toBe(true);
    expect(sheet.textContent?.trim()).toBe('');
    expect(sheet.getAttribute('title')).toBe('New Sheet');
    expect(sheet.getAttribute('aria-label')).toBe('New Sheet');
    const rule = extractCssRule(APP_CSS, '.desk-btn--icon');
    expect(rule).toMatch(/width:\s*var\(--desk-control-h\)/);
  });

  it('the first step to go is "Project settings" to "Settings"; New Sheet and New Note keep their labels until later', async () => {
    await mount();
    // On the board: sheet 100 + note 90 + settings 120 + name 100, no gaps in jsdom. One short of that.
    await setRoom(100 + 100 + 90 + 120 - 1, 100);
    expect(q('settings')!.textContent?.trim()).toBe('Settings');
    expect(q('new-sheet')!.classList.contains('desk-btn--icon')).toBe(false);
    expect(q('new-sheet')!.textContent).toContain('New Sheet');
    expect(q('new-note')!.textContent).toContain('New Note');
  });

  it('then New Sheet goes to its icon, and New Note keeps its label until the later step', async () => {
    await mount();
    await setRoom(100 + 100 + 90 + SETTINGS_SHORT - 1, 100);
    expect(q('settings')!.textContent?.trim()).toBe('Settings');
    expect(q('new-sheet')!.classList.contains('desk-btn--icon')).toBe(true);
    expect(q('new-note')!.textContent).toContain('New Note');
  });

  it('Project settings is always words, keeps its title and accessible name "Project settings", and is never folded', async () => {
    await mount();
    for (const room of [5000, 400, 200, 0]) {
      await setRoom(room, 400);
      const settings = q('settings')!;
      expect(['Project settings', 'Settings'], `at room ${room}`).toContain(settings.textContent?.trim());
      expect(settings.getAttribute('title')).toBe('Project settings');
      expect(settings.getAttribute('aria-label')).toBe('Project settings');
      expect(settings.querySelector('svg')).toBeNull();
      expect(settings.closest('.sheet-caret-menu')).toBeNull();
      expect(document.querySelector('.desk-band__actions')!.lastElementChild).toBe(settings);
    }
    // Narrow: the words are the short form.
    expect(q('settings')!.textContent?.trim()).toBe('Settings');
  });

  it('when the name cannot be saved by any step, New Sheet folds into the caret beside New Note, and the caret menu holds exactly one row: New Sheet', async () => {
    const newSheet = vi.fn();
    await mount({ newNote: () => {}, newSheet, openSettings: () => {} });
    await setRoom(0, 800);
    expect(q('new-sheet')).toBeNull();
    const caret = q('caret')!;
    expect(caret).toBeTruthy();
    // New Note renders immediately before the caret wrap.
    expect(q('new-note')!.nextElementSibling).toBe(caret.parentElement);
    await fireEvent.click(caret);
    const items = Array.from(document.querySelectorAll('.sheet-caret-item'));
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('New Sheet');
    // The caret's row calls the very same handler the New Sheet button calls.
    await fireEvent.click(items[0]);
    await vi.waitFor(() => expect(newSheet).toHaveBeenCalledTimes(1));
    expect(document.querySelector('.sheet-caret-menu')).toBeNull();
  });

  it('the caret menu is above the chat panel: its z-index is the shared --z-above-chat', () => {
    expect(SOURCE).toMatch(/\.sheet-caret-menu \{[^}]*z-index: var\(--z-above-chat\)/);
  });

  it('the button is wired through the registry: a click calls the page\'s registered New Sheet handler once', async () => {
    const newSheet = vi.fn();
    await mount({ newNote: () => {}, newSheet, openSettings: () => {} });
    await fireEvent.click(q('new-sheet')!);
    await vi.waitFor(() => expect(newSheet).toHaveBeenCalledTimes(1));
  });

  it('no per-width number and no hand-typed colour is in the band\'s script or markup', () => {
    const body = SOURCE.slice(0, SOURCE.indexOf('<style')).replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(body).not.toMatch(/\b(900|720)\b/);
    expect(body).not.toMatch(/['"`]#[0-9a-fA-F]{3,8}['"`]/);
  });
  it('#1164 the shared box .desk-btn comes before the fills, so a fill\'s border colour is not overridden by the box\'s transparent one', () => {
    const at = (needle: string) => APP_CSS.search(new RegExp(`^${needle.replace(/[.]/g, '\\.')} \\{`, 'm'));
    const box = at('.desk-btn');
    expect(box, '.desk-btn is in app.css').toBeGreaterThan(-1);
    for (const fill of ['.btn--outline', '.btn--primary', '.btn--quiet']) {
      const f = at(fill);
      expect(f, `${fill} is in app.css`).toBeGreaterThan(-1);
      expect(box, `.desk-btn (${box}) is above ${fill} (${f})`).toBeLessThan(f);
    }
  });
});
