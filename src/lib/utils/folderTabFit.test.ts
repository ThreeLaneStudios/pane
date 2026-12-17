/**
 * #910: which folder tabs fit the row, from measured widths.
 */
import { describe, it, expect } from 'vitest';
import { pickVisibleFolderTabs, type FolderTabFitInput } from './folderTabFit';

const base = (over: Partial<FolderTabFitInput>): FolderTabFitInput => ({
  tabWidths: [100, 100, 100, 100, 100],
  moreWidth: 60,
  trailingWidth: 0,
  gap: 2,
  available: 1000,
  selectedIndex: 0,
  ...over,
});

/** Width the visible set takes, plus More when something is hidden, plus trailing. */
function used(input: FolderTabFitInput, fit: { visible: number[]; hidden: number[] }): number {
  const items = fit.visible.map(i => input.tabWidths[i]);
  if (fit.hidden.length > 0) items.push(input.moreWidth);
  if (input.trailingWidth > 0) items.push(input.trailingWidth);
  return items.reduce((a, b) => a + b, 0) + input.gap * Math.max(items.length - 1, 0);
}

describe('pickVisibleFolderTabs', () => {
  it('everything fits: all visible, no More', () => {
    const fit = pickVisibleFolderTabs(base({}));
    expect(fit.visible).toEqual([0, 1, 2, 3, 4]);
    expect(fit.hidden).toEqual([]);
  });

  it('overflow: the last ones go under More, the count equals the hidden number, and nothing is hidden that would fit', () => {
    // 5 tabs of 100 + 4 gaps = 508. With 300 available: More (60) + gaps.
    // 2 tabs + More = 100+100+60 + 2*2 = 264 fits; 3 tabs + More = 100*3+60+6 = 366 does not.
    const input = base({ available: 300 });
    const fit = pickVisibleFolderTabs(input);
    expect(fit.visible).toEqual([0, 1]);
    expect(fit.hidden).toEqual([2, 3, 4]);
    expect(fit.visible.length + fit.hidden.length).toBe(input.tabWidths.length);
    expect(used(input, fit)).toBeLessThanOrEqual(input.available);
    // One more tab would not have fit.
    const oneMore = { visible: [0, 1, 2], hidden: [3, 4] };
    expect(used(input, oneMore)).toBeGreaterThan(input.available);
  });

  it('a selected folder that is not among the first to fit takes the last visible place, keeps the order, and the displaced one goes under More', () => {
    const input = base({ available: 300, selectedIndex: 4 });
    const fit = pickVisibleFolderTabs(input);
    expect(fit.visible).toEqual([0, 4]);
    expect(fit.hidden).toEqual([1, 2, 3]);
    expect(used(input, fit)).toBeLessThanOrEqual(input.available);
  });

  it('a wider selected tab can push more than one earlier tab under More, and the selected is still visible', () => {
    const input = base({ tabWidths: [100, 100, 100, 100, 250], available: 430, selectedIndex: 4 });
    const fit = pickVisibleFolderTabs(input);
    expect(fit.visible).toEqual([0, 4]);
    expect(fit.hidden).toEqual([1, 2, 3]);
    expect(used(input, fit)).toBeLessThanOrEqual(input.available);
  });

  it('a selected folder inside the first ones that fit changes nothing', () => {
    const fit = pickVisibleFolderTabs(base({ available: 300, selectedIndex: 1 }));
    expect(fit.visible).toEqual([0, 1]);
    expect(fit.hidden).toEqual([2, 3, 4]);
  });

  it('All cards is visible even when nothing else fits', () => {
    const fit = pickVisibleFolderTabs(base({ available: 10 }));
    expect(fit.visible).toContain(0);
    expect(fit.visible[0]).toBe(0);
    expect(fit.hidden).toEqual([1, 2, 3, 4]);
  });

  it('All cards is visible and never hidden even when the selected one cannot fit beside it', () => {
    const fit = pickVisibleFolderTabs(base({ available: 10, selectedIndex: 3 }));
    expect(fit.visible).toEqual([0, 3]);
    expect(fit.hidden).toEqual([1, 2, 4]);
  });

  it('a nonzero trailingWidth is reserved: the result still fits and the selected tab stays visible', () => {
    const input = base({ available: 400, trailingWidth: 40, selectedIndex: 4 });
    const fit = pickVisibleFolderTabs(input);
    expect(fit.visible).toContain(4);
    expect(used(input, fit)).toBeLessThanOrEqual(input.available);
    // Without the trailing item one more tab fits; with it, fewer.
    const without = pickVisibleFolderTabs({ ...input, trailingWidth: 0 });
    expect(without.visible.length).toBeGreaterThan(fit.visible.length);
  });

  it('a nonzero trailingWidth is reserved when everything would otherwise fit', () => {
    // 5 tabs = 508 wide with their gaps. 540 fits with no trailing item, not with a 40 wide one.
    expect(pickVisibleFolderTabs(base({ available: 540 })).hidden).toEqual([]);
    const input = base({ available: 540, trailingWidth: 40 });
    const fit = pickVisibleFolderTabs(input);
    expect(fit.hidden.length).toBeGreaterThan(0);
    expect(used(input, fit)).toBeLessThanOrEqual(input.available);
  });

  it('a width exactly equal to the available width fits', () => {
    const exact = base({ available: 508 });
    expect(pickVisibleFolderTabs(exact).hidden).toEqual([]);
    // 2 tabs + More = 264 exactly.
    const exactMore = base({ available: 264 });
    expect(pickVisibleFolderTabs(exactMore).visible).toEqual([0, 1]);
  });

  it('half a pixel of slack is allowed, a whole pixel is not', () => {
    expect(pickVisibleFolderTabs(base({ available: 507.5 })).hidden).toEqual([]);
    expect(pickVisibleFolderTabs(base({ available: 507 })).hidden.length).toBeGreaterThan(0);
  });

  it('a single tab (only All cards) has nothing to hide', () => {
    const fit = pickVisibleFolderTabs(base({ tabWidths: [100], available: 10 }));
    expect(fit.visible).toEqual([0]);
    expect(fit.hidden).toEqual([]);
  });

  it('the same inputs give the same result', () => {
    const input = base({ available: 333, selectedIndex: 3 });
    expect(pickVisibleFolderTabs(input)).toEqual(pickVisibleFolderTabs({ ...input }));
  });

  it('seeded sweep: visible plus hidden is all, the total never exceeds the available width, the selected is always visible', () => {
    let seed = 910;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let n = 0; n < 400; n++) {
      const count = 1 + Math.floor(rnd() * 12);
      const tabWidths = Array.from({ length: count }, () => 50 + Math.floor(rnd() * 250));
      const input: FolderTabFitInput = {
        tabWidths,
        moreWidth: 40 + Math.floor(rnd() * 40),
        trailingWidth: rnd() < 0.3 ? 20 + Math.floor(rnd() * 40) : 0,
        gap: Math.floor(rnd() * 4),
        available: 200 + Math.floor(rnd() * 1500),
        selectedIndex: Math.floor(rnd() * count),
      };
      const fit = pickVisibleFolderTabs(input);
      expect([...fit.visible, ...fit.hidden].sort((a, b) => a - b)).toEqual(tabWidths.map((_, i) => i));
      expect(fit.visible).toContain(0);
      expect(fit.visible).toContain(input.selectedIndex);
      // Visible keeps the original order.
      expect([...fit.visible]).toEqual([...fit.visible].sort((a, b) => a - b));
      // It fits unless it is the forced minimum (All cards plus the selected).
      const minimal = input.selectedIndex === 0 ? [0] : [0, input.selectedIndex];
      const minimalFit = { visible: minimal, hidden: tabWidths.map((_, i) => i).filter(i => !minimal.includes(i)) };
      const forced = used(input, minimalFit) > input.available + 0.5;
      if (!forced) expect(used(input, fit)).toBeLessThanOrEqual(input.available + 0.5);
    }
  });
});
