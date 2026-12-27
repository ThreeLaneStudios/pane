/**
 * newSheetButtonLayout.test.ts: #1139 PR 2. `resolveBandLayout` is the one seam
 * that decides how the Desk's header band steps its buttons down. It is fed
 * measured numbers, never window sizes: no width appears in the rule, and no
 * width appears in this file's cases either (every case is built from the boxes).
 *
 * The rule (Matt's Dec 19 ruling, #1139): the project name gives way first. While
 * the name is being cut, the buttons step down one at a time: "Project settings"
 * shortens to "Settings", New Sheet to icon, Board to icon, New Note to icon,
 * then New Sheet folds into the caret. Project settings is always words (never
 * an icon) and never folds. Board never folds.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveBandLayout, buttonsWidth, type BandBoxes } from './newSheetButtonLayout';

// Box sizes, in the units of whatever was measured (the function never reads a unit).
const GAP = 10;
const boxes = (over: Partial<BandBoxes> = {}): BandBoxes => ({
  left: 100,
  gap: GAP,
  board: { full: 80, icon: 30 },
  newSheet: { full: 100, icon: 30 },
  newNote: { full: 90, icon: 30 },
  settings: { full: 120, short: 60 },
  caret: 20,
  ...over,
});

type Layout = ReturnType<typeof resolveBandLayout>;
/** A layout literal: `settings` is 'full' (Project settings) or 'short' (Settings). */
const L = (step: number, settings: Layout['settings'], newSheet: Layout['newSheet'], board: Layout['board'], newNote: Layout['newNote']): Layout =>
  ({ settings, newSheet, board, newNote, step });
const need = (layout: Layout, b: BandBoxes) => b.left + GAP + buttonsWidth(layout, b);

// The whole order, every step, for a band that has all four buttons.
const ORDER: Layout[] = [
  L(0, 'full', 'full', 'full', 'full'),
  L(1, 'short', 'full', 'full', 'full'),
  L(2, 'short', 'icon', 'full', 'full'),
  L(3, 'short', 'icon', 'icon', 'full'),
  L(4, 'short', 'icon', 'icon', 'icon'),
  L(5, 'short', 'menu', 'icon', 'icon'),
];

describe('resolveBandLayout: the steps and their order', () => {
  it('with room for everything, nothing steps down', () => {
    const b = boxes();
    const full = need(ORDER[0], b);
    expect(resolveBandLayout(full, b)).toEqual(ORDER[0]);
    expect(resolveBandLayout(full + 500, b).step).toBe(0);
  });

  it('one unit short of everything: "Project settings" becomes "Settings" first, and both create buttons keep their labels', () => {
    const b = boxes();
    const got = resolveBandLayout(need(ORDER[0], b) - 1, b);
    expect(got).toEqual(ORDER[1]);
    expect(got.newSheet).toBe('full');
    expect(got.newNote).toBe('full');
  });

  it('the order is Settings, New Sheet icon, Board icon, New Note icon, then New Sheet folds into the caret', () => {
    const b = boxes();
    for (const layout of ORDER) {
      // The room that holds exactly this step (and no less) lands on it.
      expect(resolveBandLayout(need(layout, b), b), `step ${layout.step} exactly fits`).toEqual(layout);
    }
    // Each step is narrower than the one before it (so every step is progress).
    for (let i = 1; i < ORDER.length; i++) expect(need(ORDER[i], b)).toBeLessThan(need(ORDER[i - 1], b));
  });

  it('"Settings" comes before any create button loses its label, at every room', () => {
    const b = boxes();
    for (let room = 0; room <= 800; room += 7) {
      const got = resolveBandLayout(room, b);
      if (got.newSheet !== 'full' || got.newNote !== 'full' || got.board !== 'full') {
        expect(got.settings, `room ${room}: a button lost its label, so settings is already short`).toBe('short');
      }
    }
  });

  it('the project name gives way first: it is the buttons that step only while the name is cut', () => {
    // A short name leaves room for every button labelled: nothing steps.
    const short = boxes({ left: 20 });
    expect(resolveBandLayout(need(ORDER[0], short), short).step).toBe(0);
    // A long name does not fit even with every step taken: all steps are used, and the name is what is cut.
    const long = boxes({ left: 5000 });
    expect(resolveBandLayout(300, long)).toEqual(ORDER[5]);
  });

  it('Project settings never becomes an icon and never folds: its form is full or short, and it is always counted', () => {
    const b = boxes();
    for (const room of [0, 50, 200, 400, 800, 5000]) {
      const layout = resolveBandLayout(room, b);
      expect(Object.keys(layout).sort()).toEqual(['board', 'newNote', 'newSheet', 'settings', 'step']);
      expect(['full', 'short']).toContain(layout.settings);
      expect(buttonsWidth(layout, b)).toBeGreaterThanOrEqual(b.settings!.short);
    }
  });

  it('Board never folds into a menu: its form is full or icon, at any room', () => {
    for (const room of [0, 60, 200, 400, 5000]) {
      expect(['full', 'icon']).toContain(resolveBandLayout(room, boxes()).board);
    }
  });

  it('is pure: the same boxes and room give the same answer, and the boxes are not changed', () => {
    const b = boxes();
    const copy = JSON.stringify(b);
    expect(resolveBandLayout(300, b)).toEqual(resolveBandLayout(300, b));
    expect(JSON.stringify(b)).toBe(copy);
  });
});

describe('resolveBandLayout: buttons that are not there', () => {
  it('on the board there is no Board button: that step is skipped, the rest keep their order', () => {
    const b = boxes({ board: null });
    const l1 = L(1, 'short', 'full', 'full', 'full');
    const l2 = L(2, 'short', 'icon', 'full', 'full');
    const l3 = L(3, 'short', 'icon', 'full', 'icon');
    const l4 = L(4, 'short', 'menu', 'full', 'icon');
    for (const l of [l1, l2, l3, l4]) expect(resolveBandLayout(need(l, b), b)).toEqual(l);
    expect(resolveBandLayout(0, b).step).toBe(4);
  });

  it('a note with no project has only Board: it steps to its icon and nothing else', () => {
    const b = boxes({ newSheet: null, newNote: null, settings: null, left: 0 });
    expect(resolveBandLayout(1000, b).step).toBe(0);
    expect(resolveBandLayout(0, b)).toEqual(L(1, 'full', 'full', 'icon', 'full'));
  });

  it('with no buttons at all, nothing steps', () => {
    const b = boxes({ board: null, newSheet: null, newNote: null, settings: null });
    expect(resolveBandLayout(0, b).step).toBe(0);
  });

  it('zero measured widths (nothing measured yet) leave every button labelled', () => {
    const zero = { full: 0, icon: 0 };
    const b = boxes({ left: 0, gap: 0, board: zero, newSheet: zero, newNote: zero, settings: { full: 0, short: 0 }, caret: 0 });
    expect(resolveBandLayout(0, b).step).toBe(0);
  });
});

describe('the rule has no widths in it', () => {
  it('the source names no breakpoint constant, no per-width mode, and no px number', () => {
    const src = readFileSync(resolve(__dirname, 'newSheetButtonLayout.ts'), 'utf-8')
      .replace(/\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/THRESHOLD/);
    expect(src).not.toMatch(/resolveHeaderButtonMode/);
    expect(src).not.toMatch(/\b\d+\s*px\b/);
    expect(src).not.toMatch(/\b(900|720)\b/);
  });
});

describe('resolveBandLayout: the caret as wide as the icon it replaces', () => {
  it('the fold is the last step: it is used exactly when no earlier step stops the name being cut', () => {
    const b = boxes({ caret: 30, newSheet: { full: 100, icon: 30 } });
    const fits4 = need(ORDER[4], b);
    // Room for step 4 exactly: step 4, the fold is not needed.
    expect(resolveBandLayout(fits4, b).step).toBe(4);
    // One unit less: nothing fits, so every step is taken, the fold included.
    expect(resolveBandLayout(fits4 - 1, b)).toEqual(ORDER[5]);
  });
});

describe('resolveBandLayout: a page action (New Project, Empty Trash) is counted, never stepped', () => {
  it('buttonsWidth counts the page action and one gap for it', () => {
    const b = boxes({ board: null, newSheet: null, newNote: null, settings: null });
    const none = buttonsWidth(L(0, 'full', 'full', 'full', 'full'), b);
    expect(none).toBe(0);
    const withAction = buttonsWidth(L(0, 'full', 'full', 'full', 'full'), { ...b, pageAction: 140 });
    expect(withAction).toBe(140);
    const both = buttonsWidth(L(0, 'full', 'full', 'full', 'full'), { ...b, board: { full: 80, icon: 30 }, pageAction: 140 });
    expect(both, 'the action, a gap, and Board').toBe(140 + GAP + 80);
  });

  it('a wide page action makes the buttons step down sooner than without it, and it never steps itself', () => {
    const b = boxes();
    const room = need(ORDER[0], b);
    expect(resolveBandLayout(room, b)).toEqual(ORDER[0]);
    const withAction = { ...b, pageAction: 140 };
    const got = resolveBandLayout(room, withAction);
    expect(got.step, 'the same room is now too small for every label').toBeGreaterThan(0);
    // It has no form to step to: every layout counts its whole width.
    for (const l of ORDER) expect(buttonsWidth(l, withAction) - buttonsWidth(l, b)).toBe(140 + GAP);
  });

  it('a page whose only button is its action never steps anything', () => {
    const only = boxes({ board: null, newSheet: null, newNote: null, settings: null, pageAction: 140 });
    expect(resolveBandLayout(1, only).step).toBe(0);
  });
});

describe('resolveBandLayout: Back (#1222)', () => {
  const BACK = { words: 160, floor: 120, arrow: 25 };
  const FOLDER = 60; // the slash, the folder, and their gaps, inside `left`
  const withBack = (over: Partial<BandBoxes> = {}) => boxes({ left: 200, back: BACK, folder: FOLDER, ...over });
  /** The room a step needs with Back this wide, and the name whole. */
  const room = (i: number, back: number, b: BandBoxes) => back + GAP + need(ORDER[i], b);

  it('#1222 buttons step down to keep Back\'s words; the words are cut to their floor; then the arrow, and the buttons come back; then the folder', () => {
    const b = withBack();
    for (let i = 0; i < ORDER.length; i++) {
      expect(resolveBandLayout(room(i, BACK.words, b), b), `step ${i} keeps the words`).toEqual({ ...ORDER[i], back: 'words' });
    }
    // Past every step the words are cut, and the buttons stay as small as they get.
    const last = ORDER.length - 1;
    expect(resolveBandLayout(room(last, BACK.words, b) - 1, b)).toEqual({ ...ORDER[last], back: 'words' });
    expect(resolveBandLayout(room(last, BACK.floor, b), b)).toEqual({ ...ORDER[last], back: 'words' });
    // One unit under the floor: the arrow, and the buttons start again from full.
    const arrow = resolveBandLayout(room(last, BACK.floor, b) - 1, b);
    expect(arrow.back).toBe('arrow');
    expect(arrow.step).toBeLessThan(last);
    expect(arrow.folderHidden).toBeUndefined();
    for (let i = arrow.step; i < ORDER.length; i++) {
      expect(resolveBandLayout(room(i, BACK.arrow, b), b), `the arrow, step ${i}`).toEqual({ ...ORDER[i], back: 'arrow' });
    }
    // Last, the note's folder.
    expect(resolveBandLayout(room(last, BACK.arrow, b) - 1, b)).toEqual({ ...ORDER[last], back: 'arrow', folderHidden: true });
    expect(resolveBandLayout(0, b)).toEqual({ ...ORDER[last], back: 'arrow', folderHidden: true });
  });

  it('a short place is never made wider than its own words', () => {
    const short = withBack({ back: { words: 90, floor: 90, arrow: 25 } });
    expect(resolveBandLayout(room(5, 90, short), short).back).toBe('words');
    expect(resolveBandLayout(room(5, 90, short) - 1, short).back).toBe('arrow');
  });

  it('a step that takes no room is not used to cut the words', () => {
    const b = withBack({ caret: 30 });
    expect(resolveBandLayout(room(4, BACK.floor, b), b)).toEqual({ ...ORDER[4], back: 'words' });
  });

  it('no folder, nothing to hide; no Back, the folder is never hidden and the answer is as before', () => {
    expect(resolveBandLayout(0, withBack({ folder: 0 }))).toEqual({ ...ORDER[5], back: 'arrow' });
    expect(resolveBandLayout(0, boxes({ folder: FOLDER }))).toEqual(ORDER[5]);
    expect(resolveBandLayout(0, boxes({ folder: FOLDER, back: null }))).toEqual(ORDER[5]);
  });
});

describe('#1304 a page note gives way before the name is cut', () => {
  const noted = () => boxes({ board: null, newSheet: null, newNote: null, settings: null, caret: 0, note: 80 });

  it('is kept while the name and the note both fit', () => {
    const b = noted();
    expect(resolveBandLayout(b.left + GAP + 80, b).noteHidden).toBeUndefined();
  });

  it('is hidden one unit short of that, and takes no room', () => {
    const b = noted();
    const got = resolveBandLayout(b.left + GAP + 80 - 1, b);
    expect(got.noteHidden).toBe(true);
    expect(buttonsWidth(got, b)).toBe(0);
  });

  it('with no note there is no step for it', () => {
    const b = boxes({ board: null, newSheet: null, newNote: null, settings: null, caret: 0, note: null });
    expect(resolveBandLayout(0, b).noteHidden).toBeUndefined();
    expect(resolveBandLayout(0, b).step).toBe(0);
  });

  it('with Back on the band the note goes before the words of Back are cut', () => {
    const b = { ...noted(), back: { words: 100, floor: 40, arrow: 20 } };
    const got = resolveBandLayout(100 + GAP + b.left + GAP, b);
    expect(got).toMatchObject({ noteHidden: true, back: 'words' });
  });
});
