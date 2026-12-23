/**
 * deskHistory.sourceScan.test.ts: #1222 (part of #799). The page starts the Desk's history once, and the
 * two older, unused histories are gone. Read from the sources, with an injection proof.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripComments } from './userReachableScan';

const SRC = resolve(__dirname, '../..');
const read = (path: string) => stripComments(readFileSync(resolve(SRC, path), 'utf8'));
const starts = (source: string) => source.match(/\bstartDeskHistory\(\)/g)?.length ?? 0;

describe('the Desk\'s history', () => {
  it('#1222 the page starts the history once', () => {
    const page = read('routes/+page.svelte');
    expect(starts(page)).toBe(1);
    expect(starts(page.replace('startDeskHistory()', 'startDeskHistory(); startDeskHistory()')), 'injection proof').toBe(2);
    expect(starts(page.replace('startDeskHistory()', '')), 'injection proof').toBe(0);
  });

  it('there is one history: the old store, its copy, and goBack are gone', () => {
    expect(existsSync(resolve(SRC, 'lib/stores/history.ts'))).toBe(false);
    for (const file of ['lib/stores/app.ts', 'routes/+page.svelte', 'lib/components/CanvasRenderer.svelte']) {
      expect(read(file), file).not.toMatch(/navigationHistory|function goBack/);
    }
  });
});
