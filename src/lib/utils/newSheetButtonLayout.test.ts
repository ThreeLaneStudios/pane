/**
 * newSheetButtonLayout.test.ts: #1139 PR 2. `resolveBandLayout` is the one seam
 * that decides how the Desk's header band steps its buttons down. It is fed
 * measured numbers, never window sizes: no width appears in the rule, and no
 * width appears in this file's cases either (every case is built from the boxes).
 *
 * The rule: the project name gives way first. While the name is being cut, the
 * buttons step down one at a time: New Sheet to icon, Board to icon, New Note to
 * icon, then New Sheet folds into the caret. Project settings never steps down
 * and never folds. Board never folds.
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
  settings: 120,
  caret: 20,
  ...over,
});

describe('resolveBandLayout: the steps and their order', () => {
  it('with room for everything, nothing steps down', () => {
    const b = boxes();
    const full = b.left + GAP + buttonsWidth({ newSheet: 'full', board: 'full', newNote: 'full', step: 0 }, b);
    expect(resolveBandLayout(full, b)).toEqual({ newSheet: 'full', board: 'full', newNote: 'full', step: 0 });
    expect(resolveBandLayout(full + 500, b).step).toBe(0);
  });

  it('one unit short of everything: New Sheet is the first to go to its icon', () => {
    const b = boxes();
    const full = b.left + GAP + buttonsWidth({ newSheet: 'full', board: 'full', newNote: 'full', step: 0 }, b);
    expect(resolveBandLayout(full - 1, b)).toEqual({ newSheet: 'icon', board: 'full', newNote: 'full', step: 1 });
  });

  it('the order is New Sheet icon, Board icon, New Note icon, then New Sheet folds into the caret', () => {
    const b = boxes();
    const after = (layout: { newSheet: 'full' | 'icon' | 'menu'; board: 'full' | 'icon'; newNote: 'full' | 'icon'; step: number }) =>
      b.left + GAP + buttonsWidth(layout, b);
    const steps = [
      { newSheet: 'full', board: 'full', newNote: 'full', step: 0 },
      { newSheet: 'icon', board: 'full', newNote: 'full', step: 1 },
      { newSheet: 'icon', board: 'icon', newNote: 'full', step: 2 },
      { newSheet: 'icon', board: 'icon', newNote: 'icon', step: 3 },
      { newSheet: 'menu', board: 'icon', newNote: 'icon', step: 4 },
    ] as const;
    for (const layout of steps) {
      // The room that holds exactly this step (and no less) lands on it.
      expect(resolveBandLayout(after(layout), b), `step ${layout.step} exactly fits`).toEqual(layout);
    }
    // Each step is narrower than the one before it (so every step is progress).
    for (let i = 1; i < steps.length; i++) expect(after(steps[i])).toBeLessThan(after(steps[i - 1]));
  });

  it('the project name gives way first: it is the buttons that step only while the name is cut', () => {
    // A short name leaves room for every button labelled: nothing steps.
    const short = boxes({ left: 20 });
    const need = short.left + GAP + buttonsWidth({ newSheet: 'full', board: 'full', newNote: 'full', step: 0 }, short);
    expect(resolveBandLayout(need, short).step).toBe(0);
    // A long name does not fit even with every step taken: all steps are used, and the name is what is cut.
    const long = boxes({ left: 5000 });
    expect(resolveBandLayout(300, long)).toEqual({ newSheet: 'menu', board: 'icon', newNote: 'icon', step: 4 });
  });

  it('Project settings never steps down and never folds, at any room', () => {
    const b = boxes();
    for (const room of [0, 50, 200, 400, 800, 5000]) {
      const layout = resolveBandLayout(room, b);
      // The layout has no field for Project settings: it is always labelled, and it is always counted in full.
      expect(Object.keys(layout).sort()).toEqual(['board', 'newNote', 'newSheet', 'step']);
      expect(buttonsWidth(layout, b)).toBeGreaterThanOrEqual(b.settings!);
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
    const l1 = { newSheet: 'icon', board: 'full', newNote: 'full', step: 1 } as const;
    const l2 = { newSheet: 'icon', board: 'full', newNote: 'icon', step: 2 } as const;
    const l3 = { newSheet: 'menu', board: 'full', newNote: 'icon', step: 3 } as const;
    expect(resolveBandLayout(b.left + GAP + buttonsWidth(l1, b), b)).toEqual(l1);
    expect(resolveBandLayout(b.left + GAP + buttonsWidth(l2, b), b)).toEqual(l2);
    expect(resolveBandLayout(b.left + GAP + buttonsWidth(l3, b), b)).toEqual(l3);
    expect(resolveBandLayout(0, b).step).toBe(3);
  });

  it('a note with no project has only Board: it steps to its icon and nothing else', () => {
    const b = boxes({ newSheet: null, newNote: null, settings: null, left: 0 });
    expect(resolveBandLayout(1000, b).step).toBe(0);
    expect(resolveBandLayout(0, b)).toEqual({ newSheet: 'full', board: 'icon', newNote: 'full', step: 1 });
  });

  it('with no buttons at all, nothing steps', () => {
    const b = boxes({ board: null, newSheet: null, newNote: null, settings: null });
    expect(resolveBandLayout(0, b).step).toBe(0);
  });

  it('zero measured widths (nothing measured yet) leave every button labelled', () => {
    const zero = { full: 0, icon: 0 };
    const b = boxes({ left: 0, gap: 0, board: zero, newSheet: zero, newNote: zero, settings: 0, caret: 0 });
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
    const fits3 = b.left + GAP + buttonsWidth({ newSheet: 'icon', board: 'icon', newNote: 'icon', step: 3 }, b);
    // Room for step 3 exactly: step 3, the fold is not needed.
    expect(resolveBandLayout(fits3, b).step).toBe(3);
    // One unit less: nothing fits, so every step is taken, the fold included.
    expect(resolveBandLayout(fits3 - 1, b)).toEqual({ newSheet: 'menu', board: 'icon', newNote: 'icon', step: 4 });
  });
});
