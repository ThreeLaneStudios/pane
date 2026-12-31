/**
 * #1420: on Linux the system drew the tool list's checkboxes as solid black
 * squares, ticked or not. Pane draws them itself: an outlined box, filled with
 * the accent color and a tick when chosen. jsdom has no layout, so this reads
 * the source, as selectStyle.sourceScan.test.ts does.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(__dirname, 'ConnectionDetail.svelte'), 'utf-8');
const css = (source.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every declaration that applies to `selector`, from each rule that lists it. */
function declarations(selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some((s) => s.trim() === selector))
    .flatMap(([, , body]) => body.split(';').map((d) => d.trim().replace(/\s+/g, ' ')))
    .filter(Boolean);
}

/** The value of one property, the last one declared. */
const value = (selector: string, property: string) =>
  declarations(selector)
    .filter((d) => d.startsWith(`${property}:`))
    .at(-1)
    ?.slice(property.length + 1)
    .trim();

describe('#1420 the tool list draws its own checkboxes', () => {
  it('covers every checkbox in the file', () => {
    const boxes = [...source.matchAll(/<input\b[^>]*?type="checkbox"[\s\S]*?\/>/g)].map((m) => m[0]);
    expect(boxes).toHaveLength(2);
    expect(boxes.filter((b) => b.includes('class="tool-tick"'))).toHaveLength(1);
    expect(source).toMatch(/<label class="select-all">\s*<input\s+type="checkbox"/);
  });

  it.each(['.select-all input', '.tool-tick'])('%s is an outlined box, not the system control', (selector) => {
    expect(value(selector, 'appearance')).toBe('none');
    expect(value(selector, '-webkit-appearance')).toBe('none');
    expect(value(selector, 'background')).toBe('transparent');
    expect(value(selector, 'border')).toMatch(/^1\.5px solid rgba\(255, 255, 255, 0\.\d+\)$/);
    expect(value(selector, 'width')).toBe(value(selector, 'height'));
    expect(value(selector, 'width')).toMatch(/^\d+px$/);
    expect(value(selector, 'outline'), 'the keyboard focus ring stays').toBeUndefined();
  });

  it.each(['.select-all input', '.tool-tick'])('%s fills with the accent color and shows a tick when chosen', (selector) => {
    expect(value(`${selector}:checked`, 'background')).toBe('var(--accent)');
    expect(value(`${selector}:checked`, 'border-color')).toBe('var(--accent)');
    expect(value(`${selector}:checked::after`, 'content')).toBe("''");
    expect(value(`${selector}:checked::after`, 'transform')).toBe('rotate(45deg)');
  });
});
