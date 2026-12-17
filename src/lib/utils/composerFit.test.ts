/**
 * composerFit.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The composer row shrinks only when its content does not fit: the choice is
 * a pure function of the row's measured widths, with no window-width numbers.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { pickCompactionLevel, measureCompactionLevel, fitComposerRow, MAX_COMPACT_LEVEL } from './composerFit';

describe('pickCompactionLevel', () => {
  it('keeps level 0 (everything spelled out) when the row fits', () => {
    expect(pickCompactionLevel([420, 380, 340, 300, 280], 454)).toBe(0);
  });

  it('keeps level 0 when the content exactly fills the row', () => {
    expect(pickCompactionLevel([454, 400], 454)).toBe(0);
  });

  it('takes the first level that fits, never a deeper one than needed', () => {
    expect(pickCompactionLevel([500, 440, 380, 330, 300], 450)).toBe(1);
    expect(pickCompactionLevel([500, 440, 380, 330, 300], 400)).toBe(2);
    expect(pickCompactionLevel([500, 440, 380, 330, 300], 340)).toBe(3);
    expect(pickCompactionLevel([500, 440, 380, 330, 300], 305)).toBe(4);
  });

  it('falls to the last level when nothing fits', () => {
    expect(pickCompactionLevel([500, 440, 380, 330, 300], 100)).toBe(4);
  });

  it('a longer label (wider content at every level) never picks a shallower level', () => {
    const base = [420, 380, 340, 300, 280];
    for (let avail = 250; avail <= 480; avail += 10) {
      const longer = base.map((w) => w + 60);
      expect(pickCompactionLevel(longer, avail)).toBeGreaterThanOrEqual(pickCompactionLevel(base, avail));
    }
  });

  it('a crew chip (extra width at the levels before it compacts) deepens the level only as far as needed', () => {
    const without = [400, 360, 340, 300, 280];
    const withChip = [460, 420, 340, 300, 280];
    expect(pickCompactionLevel(without, 410)).toBe(0);
    expect(pickCompactionLevel(withChip, 425)).toBe(1);
    expect(pickCompactionLevel(withChip, 410)).toBe(2);
    expect(pickCompactionLevel(withChip, 345)).toBe(2);
    expect(pickCompactionLevel(withChip, 335)).toBe(3);
  });

  it('is monotone in the available width: a wider row never compacts more', () => {
    const req = [500, 440, 380, 330, 300];
    let prev = MAX_COMPACT_LEVEL;
    for (let avail = 200; avail <= 600; avail += 5) {
      const l = pickCompactionLevel(req, avail);
      expect(l).toBeLessThanOrEqual(prev);
      prev = l;
    }
  });

  it('does not oscillate: the answer depends only on the widths, so it is the same every time', () => {
    const req = [500, 440, 380, 330, 300];
    for (const avail of [299, 330, 331, 380, 441, 500]) {
      const first = pickCompactionLevel(req, avail);
      for (let i = 0; i < 5; i++) expect(pickCompactionLevel(req, avail)).toBe(first);
    }
  });

  it('accepts a measurement that is a hair over, from rounding', () => {
    expect(pickCompactionLevel([454.4, 400], 454)).toBe(0);
    expect(pickCompactionLevel([455.2, 400], 454)).toBe(1);
  });

  it('returns 0 for an empty measurement', () => {
    expect(pickCompactionLevel([], 400)).toBe(0);
  });
});

/**
 * A row whose items' right edges, per compaction level, come from a table. The
 * real boxes are what is measured, so scrollWidth is left at a lying value (it
 * always says the row fits) to prove it is not trusted.
 */
function rect(left: number, right: number): DOMRect {
  return { left, right, x: left, y: 0, top: 0, bottom: 44, width: right - left, height: 44, toJSON() {} } as DOMRect;
}
function fakeRow(required: number[], available: number): HTMLElement {
  const row = document.createElement('div');
  const first = document.createElement('button');
  const last = document.createElement('button');
  row.append(first, last);
  const level = () => Number(row.dataset.compact ?? '0');
  row.getBoundingClientRect = () => rect(10, 10 + available);
  first.getBoundingClientRect = () => rect(10, 54);
  last.getBoundingClientRect = () => rect(10 + required[level()] - 40, 10 + required[level()]);
  Object.defineProperty(row, 'clientWidth', { get: () => available });
  Object.defineProperty(row, 'scrollWidth', { get: () => available });
  return row;
}

describe('measureCompactionLevel', () => {
  it('sets the attribute to the first level that fits, measured from level 0', () => {
    const row = fakeRow([500, 440, 380, 330, 300, 290, 280, 270], 400);
    row.dataset.compact = '4'; // a stale deeper level must not matter
    expect(measureCompactionLevel(row)).toBe(2);
    expect(row.dataset.compact).toBe('2');
  });

  it('gives the same level when run again (no oscillation)', () => {
    const row = fakeRow([500, 440, 380, 330, 300, 290, 280, 270], 400);
    const a = measureCompactionLevel(row);
    const b = measureCompactionLevel(row);
    expect(a).toBe(b);
    expect(row.dataset.compact).toBe(String(a));
  });

  it('uses the deepest level when nothing fits', () => {
    const row = fakeRow([900, 800, 700, 600, 500, 450, 400, 350], 300);
    expect(measureCompactionLevel(row)).toBe(MAX_COMPACT_LEVEL);
  });

  it('stays at 0 when it fits', () => {
    const row = fakeRow([300, 290, 280, 270, 260, 250, 240, 230], 400);
    expect(measureCompactionLevel(row)).toBe(0);
  });
});

describe('measureCompactionLevel reads real boxes', () => {
  it('compacts when an item sticks out of the row even though scrollWidth says it fits', () => {
    const row = fakeRow([420, 380, 340, 300, 260, 250, 240, 230], 320);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    expect(measureCompactionLevel(row)).toBe(3);
  });

  it('looks through a display: contents wrapper and ignores items out of the flow', () => {
    const row = document.createElement('div');
    const wrap = document.createElement('div');
    wrap.style.display = 'contents';
    const inner = document.createElement('button');
    const popup = document.createElement('div');
    popup.style.position = 'absolute';
    wrap.append(inner, popup);
    row.append(wrap);
    row.getBoundingClientRect = () => rect(0, 300);
    inner.getBoundingClientRect = () => rect(0, 250);
    popup.getBoundingClientRect = () => rect(0, 900);
    wrap.getBoundingClientRect = () => rect(0, 0);
    expect(measureCompactionLevel(row)).toBe(0);
    inner.getBoundingClientRect = () => rect(0, 340);
    expect(measureCompactionLevel(row)).toBe(MAX_COMPACT_LEVEL);
  });
});

describe('fitComposerRow action', () => {
  const origRO = globalThis.ResizeObserver;
  const origMO = (globalThis as any).MutationObserver;
  afterEach(() => {
    globalThis.ResizeObserver = origRO;
    (globalThis as any).MutationObserver = origMO;
  });

  function stubObservers() {
    const cbs: { ro?: () => void; mo?: () => void } = {};
    const disconnect = vi.fn();
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) { cbs.ro = cb; }
      observe() {}
      disconnect = disconnect;
    } as any;
    (globalThis as any).MutationObserver = class {
      constructor(cb: () => void) { cbs.mo = cb; }
      observe() {}
      disconnect = disconnect;
    } as any;
    return { cbs, disconnect };
  }

  it('measures on mount, again when the row resizes, and again when its content changes', () => {
    const { cbs } = stubObservers();
    let available = 500;
    const required = [500, 440, 380, 330, 300, 290, 280, 270];
    const row = fakeRow(required, 0);
    row.getBoundingClientRect = () => rect(10, 10 + available);
    fitComposerRow(row);
    expect(row.dataset.compact).toBe('0');

    available = 400;
    cbs.ro!();
    expect(row.dataset.compact).toBe('2');

    required.forEach((_, i) => { required[i] += 80; }); // a longer label or a crew chip arrived
    cbs.mo!();
    expect(row.dataset.compact).toBe('4');

    available = 700;
    cbs.ro!();
    expect(row.dataset.compact).toBe('0');
  });

  it('disconnects its observers on destroy', () => {
    const { disconnect } = stubObservers();
    const row = fakeRow([300], 400);
    const handle = fitComposerRow(row);
    handle.destroy();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });
});

/**
 * #1078: a box inside a row item can paint past the item's own box (the
 * switcher's tag and chevron past the trigger). The row's children alone say
 * it fits, so the descendants' right edges count too.
 */
describe('measureCompactionLevel counts what is inside each item (#1078)', () => {
  function nested(innerRight: (level: number) => number, tweak?: (inner: HTMLElement) => void) {
    const row = document.createElement('div');
    const item = document.createElement('button');
    const inner = document.createElement('span');
    item.append(inner);
    row.append(item);
    tweak?.(inner);
    const level = () => Number(row.dataset.compact ?? '0');
    row.getBoundingClientRect = () => rect(0, 300);
    item.getBoundingClientRect = () => rect(0, 200);
    inner.getBoundingClientRect = () => rect(150, innerRight(level()));
    return row;
  }

  it('a child that sticks out of its item raises the level above 0, though the item itself fits', () => {
    const row = nested((lvl) => (lvl >= 3 ? 250 : 380));
    expect(measureCompactionLevel(row)).toBe(3);
  });

  it('the same row with the child inside its item stays at level 0', () => {
    const row = nested(() => 190);
    expect(measureCompactionLevel(row)).toBe(0);
  });

  it('does not count a hidden, out-of-flow, or empty descendant', () => {
    for (const tweak of [
      (e: HTMLElement) => { e.style.display = 'none'; },
      (e: HTMLElement) => { e.style.position = 'absolute'; },
      (e: HTMLElement) => { e.style.position = 'fixed'; },
    ]) {
      expect(measureCompactionLevel(nested(() => 900, tweak))).toBe(0);
    }
    const row = nested(() => 900);
    (row.querySelector('span') as HTMLElement).getBoundingClientRect = () => ({ ...rect(900, 900), height: 0 }) as DOMRect;
    expect(measureCompactionLevel(row)).toBe(0);
  });

  it('counts a deeply nested descendant', () => {
    const row = nested(() => 190);
    const deep = document.createElement('i');
    row.querySelector('span')!.append(deep);
    deep.getBoundingClientRect = () => rect(180, 420);
    expect(measureCompactionLevel(row)).toBe(MAX_COMPACT_LEVEL);
  });
});

it('does not count what a clipping box hides', () => {
  const row = document.createElement('div');
  const item = document.createElement('button');
  const clip = document.createElement('span');
  const inner = document.createElement('i');
  clip.style.overflow = 'hidden';
  clip.append(inner);
  item.append(clip);
  row.append(item);
  row.getBoundingClientRect = () => rect(0, 300);
  item.getBoundingClientRect = () => rect(0, 200);
  clip.getBoundingClientRect = () => rect(100, 200);
  inner.getBoundingClientRect = () => rect(150, 900);
  expect(measureCompactionLevel(row)).toBe(0);
});

describe('the levels run 0 to 7, in order (#1078)', () => {
  it('MAX_COMPACT_LEVEL is 7', () => {
    expect(MAX_COMPACT_LEVEL).toBe(7);
  });

  it('measures each level from 0 up to 7 when only the last one fits', () => {
    const seen: number[] = [];
    const row = document.createElement('div');
    const item = document.createElement('button');
    row.append(item);
    row.getBoundingClientRect = () => rect(0, 300);
    item.getBoundingClientRect = () => {
      const l = Number(row.dataset.compact);
      seen.push(l);
      return rect(0, l === 7 ? 280 : 400);
    };
    expect(measureCompactionLevel(row)).toBe(7);
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('picks level 7 from an eight-entry measurement when nothing fits', () => {
    expect(pickCompactionLevel([9, 9, 9, 9, 9, 9, 9, 9], 1)).toBe(7);
  });
});
