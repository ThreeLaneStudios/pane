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

/** A row whose scrollWidth at each compaction level comes from a table. */
function fakeRow(required: number[], available: number): HTMLElement {
  const row = document.createElement('div');
  Object.defineProperty(row, 'clientWidth', { get: () => available });
  Object.defineProperty(row, 'scrollWidth', {
    get: () => {
      const level = Number(row.dataset.compact ?? '0');
      return Math.max(available, required[level]);
    },
  });
  return row;
}

describe('measureCompactionLevel', () => {
  it('sets the attribute to the first level that fits, measured from level 0', () => {
    const row = fakeRow([500, 440, 380, 330, 300], 400);
    row.dataset.compact = '4'; // a stale deeper level must not matter
    expect(measureCompactionLevel(row)).toBe(2);
    expect(row.dataset.compact).toBe('2');
  });

  it('gives the same level when run again (no oscillation)', () => {
    const row = fakeRow([500, 440, 380, 330, 300], 400);
    const a = measureCompactionLevel(row);
    const b = measureCompactionLevel(row);
    expect(a).toBe(b);
    expect(row.dataset.compact).toBe(String(a));
  });

  it('uses the deepest level when nothing fits', () => {
    const row = fakeRow([900, 800, 700, 600, 500], 300);
    expect(measureCompactionLevel(row)).toBe(MAX_COMPACT_LEVEL);
  });

  it('stays at 0 when it fits', () => {
    const row = fakeRow([300, 290, 280, 270, 260], 400);
    expect(measureCompactionLevel(row)).toBe(0);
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
    const required = [500, 440, 380, 330, 300];
    const row = document.createElement('div');
    Object.defineProperty(row, 'clientWidth', { get: () => available });
    Object.defineProperty(row, 'scrollWidth', {
      get: () => Math.max(available, required[Number(row.dataset.compact ?? '0')]),
    });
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
