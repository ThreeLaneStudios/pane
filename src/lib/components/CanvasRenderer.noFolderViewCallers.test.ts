/**
 * #918 (part of #799): nothing a user or the agent can do opens the old folder
 * view (`notes_browser`). The code stays until #920 deletes it, but no caller
 * writes the view and nothing dispatches `pane-select-note`.
 *
 * Source scans use stripComments (userReachableScan.ts) so comment text never
 * counts, and each regex is first run against a literal sample so a scan that
 * matches nothing cannot pass vacuously.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import CanvasRenderer from './CanvasRenderer.svelte';
import * as api from '$lib/api';
import { canvasState } from '$lib/stores/canvas';
import { projects } from '$lib/stores/app';
import { stripComments } from '$lib/stores/userReachableScan';

const SRC = resolve(__dirname, '../../');

function nonTestFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { out.push(...nonTestFiles(full)); continue; }
    if (!/\.(svelte|ts)$/.test(entry)) continue;
    if (/\.(test|spec)\.ts$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

const files = nonTestFiles(SRC).map((full) => ({
  path: relative(SRC, full).replace(/\\/g, '/'),
  code: stripComments(readFileSync(full, 'utf-8')),
}));

const DISPATCH_RE = /CustomEvent\(\s*['"`]pane-select-note['"`]/;
const VIEW_WRITE_RE = /view:\s*['"`]notes_browser['"`]/;

describe('#918 the scans can match (not vacuous)', () => {
  it('the dispatch regex matches a literal dispatch and the view regex matches a literal write', () => {
    expect(DISPATCH_RE.test(`window.dispatchEvent(new CustomEvent('pane-select-note', { detail: {} }))`)).toBe(true);
    expect(VIEW_WRITE_RE.test(`navigateTo({ view: 'notes_browser', projectId: p })`)).toBe(true);
    expect(VIEW_WRITE_RE.test(`canvasState.update(s => ({ ...s, view: "notes_browser" }))`)).toBe(true);
    expect(files.length).toBeGreaterThan(100);
  });
});

describe('#918 nothing opens the folder view', () => {
  it('8: no non-test file in src dispatches pane-select-note', () => {
    const hits = files.filter((f) => DISPATCH_RE.test(f.code)).map((f) => f.path);
    expect(hits).toEqual([]);
  });

  it('9: no non-test file in src writes view: notes_browser outside comments', () => {
    const hits = files.filter((f) => VIEW_WRITE_RE.test(f.code)).map((f) => f.path);
    expect(hits).toEqual([]);
  });
});

describe('#918 the dead filtered project list is gone', () => {
  const renderer = stripComments(readFileSync(resolve(__dirname, 'CanvasRenderer.svelte'), 'utf-8'));
  const canvasTs = stripComments(readFileSync(resolve(SRC, 'lib/stores/canvas.ts'), 'utf-8'));

  it('10: CanvasRenderer has no handleProjectClick, filteredProjects, or projectFilter; canvas.ts has no projectFilter', () => {
    // #1139: the Desk frame passes the sync state in, so the loading line is the page's own.
    expect(renderer).toMatch(/<ProjectsView( syncing=\{isLoading\})? \/>/);
    expect(renderer).not.toContain('handleProjectClick');
    expect(renderer).not.toContain('filteredProjects');
    expect(renderer).not.toContain('projectFilter');
    expect(canvasTs).not.toContain('projectFilter');
  });

  describe('paired: the plain project list still renders', () => {
    beforeEach(() => {
      projects.set([]);
      vi.spyOn(api, 'listProjects').mockResolvedValue([]);
    });
    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
      canvasState.set({ view: 'home', data: {}, context: {} } as any);
      projects.set([]);
    });

    it('10b: project_list draws ProjectsView', async () => {
      canvasState.set({ view: 'project_list', data: {}, context: {} } as any);
      render(CanvasRenderer, { props: {} });
      for (let i = 0; i < 4; i++) { await Promise.resolve(); await tick(); }
      expect(document.querySelector('.all-projects-view')).not.toBeNull();
    });
  });
});
