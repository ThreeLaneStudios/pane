/**
 * #1416: dropdowns draw as white boxes with pale text on Linux, because nothing
 * turned off the system's own drawing. `src/app.css` owns the appearance and the
 * arrow of every native <select>; a screen owns only its colours and size.
 * jsdom has no layout, so these read the source; the drawn result is measured in
 * tests/e2e/c65-sidebar-overlay-visual.spec.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const SRC = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf-8');
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function svelteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? svelteFiles(join(dir, e.name)) : e.name.endsWith('.svelte') ? [join(dir, e.name)] : [],
  );
}

/** Every `selector { body }` of a stylesheet, nested at-rules flattened. */
function rules(css: string) {
  return [...noComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

const rule = (css: string, selector: string) => rules(css).find((r) => r.selector === selector)?.body ?? '';

const files = svelteFiles(SRC).map((path) => {
  const source = readFileSync(path, 'utf-8');
  const style = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  return { path: relative(SRC, path), source, style };
});

/** The classes worn by the <select> elements of one file. */
function selectClasses(source: string): string[] {
  return [...source.matchAll(/<select\b(?:[^>"{]|"[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\})*>/g)].flatMap(
    (m) => m[0].match(/\bclass="([^"{]*)"/)?.[1].split(/\s+/).filter(Boolean) ?? [],
  );
}

/** A rule styles a dropdown when its selector names `select` or a class a <select> of that file wears. */
function selectRules(file: (typeof files)[number]) {
  const classes = selectClasses(file.source);
  return rules(file.style).filter(({ selector }) =>
    selector.split(',').some(
      (s) => /(^|[\s>+~])select(?![\w-])/.test(s) || classes.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(s)),
    ),
  );
}

describe('#1416 one shared rule owns every dropdown', () => {
  it('app.css takes over appearance and arrow, with !important on all six', () => {
    const body = rule(read('app.css'), 'select:not([multiple])');
    for (const declaration of [
      '-webkit-appearance: none',
      'appearance: none',
      'background-image: var(--select-chevron)',
      'background-repeat: no-repeat',
      'background-position: right var(--select-arrow-inset) center',
      'padding-right: var(--select-pad-right)',
    ]) {
      expect(body.split(';').map((d) => d.trim()), declaration).toContain(`${declaration} !important`);
    }
  });

  it('no component gives a dropdown its own arrow or the system drawing back', () => {
    const found = files.reduce((n, f) => n + (f.source.match(/<select\b/g)?.length ?? 0), 0);
    expect(found, 'the scan finds dropdowns').toBeGreaterThan(0);
    const offenders = files.flatMap((f) =>
      selectRules(f)
        .filter(({ body }) => /appearance:\s*auto|(^|;)\s*background(-image)?:[^;]*url\(/.test(body))
        .map(({ selector }) => `${f.path}: ${selector}`),
    );
    expect(offenders).toEqual([]);
  });

  /** The Smart Features model dropdown (SearchableSelect) is the reference for a full-size dropdown. */
  it.each([
    ['lib/components/ProjectSettings.svelte', 'select.input'],
    ['lib/components/ChatPanel.svelte', '.save-memory-select'],
    ['lib/components/AddConnectionFlow.svelte', '.field select'],
    ['lib/components/ScheduledPanel.svelte', 'select.inp'],
  ])('full-size dropdown %s %s takes the model dropdown values', (path, selector) => {
    const body = rule(files.find((f) => f.path === path)!.style, selector);
    expect(body).toMatch(/padding:\s*10px 32px 10px 12px/);
    expect(body).toMatch(/background-color:\s*var\(--bg-secondary\)/);
    expect(body).toMatch(/border:\s*1px solid var\(--border-color\)/);
    expect(body).toMatch(/border-radius:\s*8px/);
    expect(body).toMatch(/(^|;)\s*color:\s*var\(--text-primary\)/);
    expect(body).toMatch(/font-size:\s*14px/);
  });

  it('a compact Settings dropdown keeps its size and takes the model dropdown fill and radius', () => {
    const body = rule(files.find((f) => f.path === 'lib/components/Settings.svelte')!.style, '.select-input');
    expect(body).toMatch(/background-color:\s*var\(--bg-secondary\)/);
    expect(body).toMatch(/border-radius:\s*8px/);
    expect(body).toMatch(/padding:\s*8px 28px 8px 12px/);
    expect(body).toMatch(/font-size:\s*13px/);
  });
});
