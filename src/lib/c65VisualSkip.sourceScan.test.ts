import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * #905 / #799 / #1074: the six `toHaveScreenshot` comparisons in the C65
 * sidebar-overlay spec are switched off for the one chat, one Desk
 * milestone (Matt's ruling, Dec 16, 2026). This scan makes sure the skip
 * can never be silent: IF the comparisons are skipped, the skip names
 * #1074, the issue that tracks switching them back on. It passes with no
 * skip too, so it stays green after #1074 removes the skip.
 */
const SPEC = resolve(__dirname, '../../tests/e2e/c65-sidebar-overlay-visual.spec.ts');

function screenshotSection(src: string): string {
  // Start at the comment block above the loop, so the comment is in scope.
  const marker = src.indexOf('test.describe(`#3190 C65 final');
  const start = marker < 0 ? -1 : src.lastIndexOf('\n\n', marker);
  const end = src.indexOf('#905 piece 905b');
  expect(start, 'screenshot describe block not found').toBeGreaterThan(-1);
  expect(end, '#905b marker not found').toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('c65 sidebar overlay visual spec: skip names #1074', () => {
  const src = readFileSync(SPEC, 'utf8');
  const section = screenshotSection(src);

  it('still holds the screenshot comparisons (not deleted)', () => {
    expect(section).toContain('toHaveScreenshot(`c65-${band}-rest.png`');
    expect(section).toContain('toHaveScreenshot(`c65-${band}-hover.png`');
  });

  it('every skip of the screenshot comparisons names #1074', () => {
    const skipLines = section
      .split('\n')
      .filter((l) => /\b(?:test|test\.describe)\.(?:skip|fixme)\b/.test(l) && !l.trim().startsWith('//'));
    for (const line of skipLines) {
      expect(line, `skip without #1074: ${line.trim()}`).toContain('#1074');
    }
  });

  it('a skipped section carries the comment naming #1074', () => {
    const skipped = /\b(?:test|test\.describe)\.(?:skip|fixme)\b/.test(section);
    if (skipped) {
      expect(section).toMatch(/\/\/[^\n]*#1074/);
    }
  });
});
