/** today.test.ts: the calendar day the history chip reads (Part of #799). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { today } from './today';

const heard: Record<string, Set<() => void>> = {};
const realWindow = [window.addEventListener, window.removeEventListener] as const;
const realDocument = [document.addEventListener, document.removeEventListener] as const;
const add = (type: string, fn: () => void) => { (heard[type] ??= new Set()).add(fn); };
const remove = (type: string, fn: () => void) => { heard[type]?.delete(fn); };
const fire = (type: string) => { for (const fn of [...(heard[type] ?? [])]) fn(); };

beforeEach(() => {
  for (const key of Object.keys(heard)) delete heard[key];
  Object.assign(window, { addEventListener: add, removeEventListener: remove });
  Object.assign(document, { addEventListener: add, removeEventListener: remove });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 12, 23, 59, 59));
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(window, { addEventListener: realWindow[0], removeEventListener: realWindow[1] });
  Object.assign(document, { addEventListener: realDocument[0], removeEventListener: realDocument[1] });
});

function watch() {
  const days: string[] = [];
  const stop = today.subscribe((d) => days.push(d.toDateString()));
  return { days, stop };
}

describe('today', () => {
  it('changes at local midnight, and again at the next one', async () => {
    const w = watch();
    expect(w.days).toEqual(['Sat Dec 12 2026']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.days).toEqual(['Sat Dec 12 2026', 'Sun Dec 13 2026']);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(w.days.at(-1)).toBe('Mon Dec 14 2026');
    w.stop();
  });

  it('catches up when the window wakes after its timer was late', () => {
    for (const type of ['focus', 'visibilitychange']) {
      vi.setSystemTime(new Date(2026, 11, 12, 12));
      const w = watch();
      vi.setSystemTime(new Date(2026, 11, 15, 8));
      fire(type);
      expect(w.days, type).toEqual(['Sat Dec 12 2026', 'Tue Dec 15 2026']);
      w.stop();
    }
  });

  it('waking on the same day says nothing, and the last unsubscribe leaves no timer and no listener', () => {
    const w = watch();
    fire('focus');
    expect(w.days).toHaveLength(1);
    w.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect([...Object.values(heard)].reduce((n, s) => n + s.size, 0)).toBe(0);
  });
});
