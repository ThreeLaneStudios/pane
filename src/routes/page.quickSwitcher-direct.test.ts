/**
 * #918: +page.svelte's handleQuickSwitcherSelect hands the note to
 * openNoteFromSwitcher and does nothing else: no timer, no folder view, no
 * pane-select-note event, no $activeView write.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { stripComments } from '$lib/stores/userReachableScan';

const src = stripComments(readFileSync(resolve('src/routes/+page.svelte'), 'utf-8'));

function body(name: string): string {
  const start = src.indexOf(`function ${name}(`);
  expect(start, `${name} must exist`).toBeGreaterThan(-1);
  const open = src.indexOf('{', src.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error('unbalanced');
}

describe('#918 handleQuickSwitcherSelect goes direct', () => {
  const fn = body('handleQuickSwitcherSelect');

  it('6: calls openNoteFromSwitcher, and has no setTimeout, no notes_browser, no pane-select-note, no $activeView write', () => {
    expect(fn).toContain('openNoteFromSwitcher(');
    expect(fn).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
    expect(fn).not.toContain('notes_browser');
    expect(fn).not.toContain('pane-select-note');
    expect(fn).not.toMatch(/\$activeView\s*=/);
  });

  it('the page imports the helper from the utils folder', () => {
    expect(src).toMatch(/import\s*\{[^}]*openNoteFromSwitcher[^}]*\}\s*from\s*'\$lib\/utils\/quickSwitcherOpen'/);
  });
});
