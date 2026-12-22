/**
 * paneDriverProof.paths.test.ts: #1192 (part of #799). The pane-driver proof
 * runs on a pull request only when a file in its `paths` list changed, so every
 * file that defines something the proof clicks or waits for must be in that list.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/pane-driver-proof.yml'), 'utf8');

const listed = [...WORKFLOW.slice(WORKFLOW.indexOf('\n    paths:'), WORKFLOW.indexOf('\npermissions:')).matchAll(/^\s+- '([^']+)'/gm)].map((m) => m[1]);
const inPaths = (file: string) => listed.some((p) => (p.endsWith('/**') ? file.startsWith(p.slice(0, -2)) : p === file));

/** The selectors the steps use: the run lines and the node snippets, never the comments. */
const code = WORKFLOW.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const selectors = [...new Set(
  [
    ...[...code.matchAll(/cli\.ts (?:click|press|select) "((?:testid=|title=|css=)[^"]+)"/g)].map((m) => m[1]),
    ...[...code.matchAll(/cli\.ts (?:click|press|select) '((?:testid=|title=|css=)[^']+)'/g)].map((m) => m[1]),
    ...[...code.matchAll(/query === '((?:testid|title)=[^']+)'/g)].map((m) => m[1]),
  ],
)];

/** What a selector asks the source to hold. */
function needle(selector: string): string {
  if (selector.startsWith('testid=')) return `data-testid="${selector.slice(7)}"`;
  if (selector.startsWith('title=')) return `title="${selector.slice(6)}"`;
  const title = selector.match(/\[title="([^"]+)"\]/);
  if (title) return `title="${title[1]}"`;
  const cls = selector.match(/^css=\.([\w-]+)$/);
  if (cls) return `class="${cls[1]}"`;
  throw new Error(`no rule for the selector ${selector}: add one here`);
}

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return svelteFiles(path);
    return name.endsWith('.svelte') ? [path] : [];
  });
}
const sources = svelteFiles(join(ROOT, 'src')).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));
const ownersOf = (selector: string) => sources.filter((s) => s.text.includes(needle(selector))).map((s) => s.file);

describe('pane-driver-proof reruns when a file it depends on changes (#1192)', () => {
  it('reads the selectors the steps use', () => {
    expect(selectors).toEqual(expect.arrayContaining(['title=Jobs', 'testid=desk-band-page-action', 'testid=ss-new-line', 'testid=ns-scrim', 'testid=ns-sheet', 'css=.scrim']));
    expect(listed.length).toBeGreaterThan(5);
  });

  it('every selector is defined by some component', () => {
    expect(selectors.filter((s) => ownersOf(s).length === 0)).toEqual([]);
  });

  it('every component that defines one is in the paths list', () => {
    const missing = selectors.flatMap((s) => ownersOf(s).filter((f) => !inPaths(f)).map((f) => `${s} -> ${f}`));
    expect(missing).toEqual([]);
  });

  it('a selector nothing defines has no owner (the check can fail)', () => {
    expect(ownersOf('testid=no-such-control')).toEqual([]);
    expect(inPaths('src/lib/components/NoSuch.svelte')).toBe(false);
  });
});
