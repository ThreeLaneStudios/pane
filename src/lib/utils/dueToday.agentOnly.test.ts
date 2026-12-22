/**
 * dueToday.agentOnly.test.ts: #923 (Part of #799), spec `docs/spec/home-views.md` §42.6.
 *
 * Only an agent can open the due-today view. Three checks hold that: `due_today` is not in
 * USER_REACHABLE_VIEWS (canvas.deskViews.test.ts and userReachableViews.derived.test.ts), this
 * source scan, and the agent path in navigationDispatch.test.ts.
 *
 * The scan: over every non-test `.ts` and `.svelte` file under `src`, the name `due_today`
 * stands alone (not inside `get_due_today_items`) only in the files below. A file that opens
 * menus, shortcuts, the quick switcher, or any other control, and names it, is not on the
 * list, so the test fails and names the file.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const SRC_ROOT = resolve(__dirname, '../../');

/** Where the name may appear, and why. */
export const ALLOWED: Record<string, string> = {
  'lib/stores/canvas.ts': 'the view union and RENDERED_CANVAS_VIEWS',
  'lib/components/CanvasRenderer.svelte': 'the render branch, the band, and the page key',
  'lib/components/DueTodayView.svelte': 'the view itself',
  'lib/utils/dueTodayGroups.ts': 'the helpers',
  'lib/services/navigation.ts': 'the destination date',
  'lib/utils/navigationDispatch.ts': 'the agent path: the date check',
  'lib/components/ChatSidebar.svelte': 'the open_view case hands the date on',
  // Not the Desk view: the id of the Due Today note block, in the highlight hand-off (#919).
  'lib/stores/pendingSubtaskHighlight.ts': 'the highlight block id of the in-note block',
  'lib/components/DueTodayNodeView.svelte': 'the in-note block claims its own highlight',
  // #924: the chip reopens what an agent opened; it is not a user entry.
  'lib/utils/historyChip.ts': 'the chip reopens what an agent opened; it is not a user entry',
};

/** The name on its own: not part of a longer name such as `get_due_today_items`. */
const NAME = /(?<![A-Za-z0-9_])due_today(?![A-Za-z0-9_])/;

export interface SourceFile {
  path: string;
  source: string;
}

/** Every file that names `due_today` and is not on the list, each named in the message. */
export function findStrayNames(files: SourceFile[]): string[] {
  return files
    .filter((f) => NAME.test(f.source) && !(f.path in ALLOWED))
    .map((f) => `${f.path} names due_today but is not on the list of files that may; only an agent opens that view`);
}

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collect(full));
      continue;
    }
    if (!/\.(svelte|ts)$/.test(entry) || /\.(test|spec)\.ts$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

const real: SourceFile[] = collect(SRC_ROOT).map((full) => ({
  path: relative(SRC_ROOT, full).split('\\').join('/'),
  source: readFileSync(full, 'utf-8'),
}));

describe('only an agent can open the due-today view (#923)', () => {
  it('sanity: the scan read a real tree and found the name where it must be', () => {
    expect(real.length).toBeGreaterThan(100);
    for (const must of ['lib/stores/canvas.ts', 'lib/components/CanvasRenderer.svelte', 'lib/utils/navigationDispatch.ts']) {
      const f = real.find((x) => x.path === must);
      expect(f, must).toBeDefined();
      expect(NAME.test(f!.source), `${must} names due_today`).toBe(true);
    }
  });

  it('every allowed file exists (the list cannot rot)', () => {
    for (const path of Object.keys(ALLOWED)) expect(real.some((f) => f.path === path), path).toBe(true);
  });

  it('no file outside the list names due_today', () => {
    expect(findStrayNames(real)).toEqual([]);
  });

  it('the name inside get_due_today_items is not a hit', () => {
    expect(findStrayNames([{ path: 'lib/components/Other.svelte', source: "invoke('get_due_today_items', { date })" }])).toEqual([]);
  });

  it('INJECTION PROOF: a menu file that opens it fails, and the message names the file', () => {
    const menu = real.find((f) => /(^|\/)Sidebar\.svelte$/.test(f.path)) ?? real.find((f) => /Menu|Switcher|Palette/.test(f.path));
    expect(menu, 'a real menu-like file to copy').toBeDefined();
    const injected = { path: menu!.path, source: menu!.source + "\n<script>navigateTo({ view: 'due_today' })</script>" };
    const errors = findStrayNames([injected]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(menu!.path);
  });

  it('INJECTION PROOF: a new file naming it fails too', () => {
    const errors = findStrayNames([{ path: 'lib/components/NewShortcut.svelte', source: 'view = "due_today"' }]);
    expect(errors[0]).toContain('lib/components/NewShortcut.svelte');
  });
});
