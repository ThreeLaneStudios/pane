import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * #905 / #799 / #1074: the six `toHaveScreenshot` comparisons in the C65
 * sidebar-overlay spec were switched off for the one chat, one Desk
 * milestone and are switched back on under #1074. This scan keeps them on:
 * no `skip`, `fixme`, or `only` may turn any of the six off.
 */
const SPEC = resolve(__dirname, '../../tests/e2e/c65-sidebar-overlay-visual.spec.ts');

function screenshotSection(src: string): { before: string; section: string } {
  // Start at the comment block above the loop, so the comment is in scope.
  const marker = src.indexOf('test.describe(`#3190 C65 final');
  const start = marker < 0 ? -1 : src.lastIndexOf('\n\n', marker);
  const end = src.indexOf('#905 piece 905b');
  expect(start, 'screenshot describe block not found').toBeGreaterThan(-1);
  expect(end, '#905b marker not found').toBeGreaterThan(start);
  return { before: src.slice(0, start), section: src.slice(start, end) };
}

/** Every line that would stop one of the six from running. */
function disablers(src: string): string[] {
  const code = (text: string) => text.split('\n').filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l));
  const { before, section } = screenshotSection(src);
  return [
    // On the six themselves, or above them where it applies to the whole file.
    ...code(before + section).filter((l) => /\.(?:skip|fixme|only)\b/.test(l)),
    // Below them: `only` anywhere drops the six, and so does a top-level
    // `test.skip(...)` or `test.fixme(...)` with no test title.
    ...code(src.slice(before.length + section.length)).filter(
      (l) =>
        /\b(?:test|describe)(?:\.\w+)*\.only\b/.test(l) ||
        /^test\.(?:skip|fixme)\((?!\s*['"`])/.test(l),
    ),
  ].map((l) => l.trim());
}

describe('c65 sidebar overlay visual spec: the six comparisons stay on (#1074)', () => {
  const src = readFileSync(SPEC, 'utf8');
  const fixture = (above: string, inside: string, below: string) =>
    `${above}\n\nfor (;;) {\n  test.describe(\`#3190 C65 final\`, () => {\n${inside}\n  });\n}\n// #905 piece 905b\n${below}\n`;

  it('still holds the screenshot comparisons (not deleted)', () => {
    const { section } = screenshotSection(src);
    expect(section).toContain('toHaveScreenshot(`c65-${band}-rest.png`');
    expect(section).toContain('toHaveScreenshot(`c65-${band}-hover.png`');
  });

  it('has no skip, fixme, or only on the six', () => {
    expect(disablers(src)).toEqual([]);
  });

  it('the scan catches every way of turning the six off', () => {
    for (const line of ["test.skip(true, '#1074');", 'test.fixme();', "test.only('x', f);", "test.describe.skip('x', f);"]) {
      expect(disablers(fixture('', line, '')), `inside: ${line}`).toEqual([line]);
      expect(disablers(fixture(line, '', '')), `above: ${line}`).toEqual([line]);
    }
    for (const line of ['test.skip(true);', 'test.fixme();', "test.only('x', f);"]) {
      expect(disablers(fixture('', '', line)), `below: ${line}`).toEqual([line]);
    }
  });

  it('the scan ignores comments and a skip on another test below', () => {
    expect(disablers(fixture('// test.skip(true)', '    // test.only(', "  test.skip(isLinux, 'x');"))).toEqual([]);
  });
});
