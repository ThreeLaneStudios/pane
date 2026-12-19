/**
 * noFolderView.sourceScan.test.ts: #920 and #1121 (part of #799), spec
 * `docs/spec/home-views.md` §42.4, ADR-0072.
 *
 * The old two-column folder view is deleted, with its stores, its listeners, the
 * events only it listened to, and the unused components that carried the word
 * "Notebook". These scans walk `src` the way `userReachableViews.derived.test.ts`
 * does. Each regex is first run against a literal sample string, so a scan that
 * matches nothing cannot pass vacuously. Names are built from parts so this file
 * never matches its own scans (it is also skipped by path).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { stripComments } from './stores/userReachableScan';

const SRC = resolve(__dirname, '..');
const SELF = 'lib/noFolderView.sourceScan.test.ts';

const OLD_VIEW = ['Notes', 'Browser'].join('');
const OLD_VIEW_ID = ['notes', 'browser'].join('_');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { out.push(...walk(full)); continue; }
    if (!/\.(svelte|ts|css)$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

const all = walk(SRC)
  .map((full) => ({ path: relative(SRC, full).replace(/\\/g, '/'), raw: readFileSync(full, 'utf-8') }))
  .filter((f) => f.path !== SELF)
  .map((f) => ({
    ...f,
    isTest: /\.(test|spec)\.ts$/.test(f.path),
    code: stripComments(f.raw).replace(/<!--[\s\S]*?-->/g, ''),
  }));
const nonTest = all.filter((f) => !f.isTest);
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf-8');
const code = (rel: string) => stripComments(read(rel)).replace(/<!--[\s\S]*?-->/g, '');

describe('#920 the scans can match (not vacuous)', () => {
  it('each regex matches its literal sample and not a near miss', () => {
    expect(new RegExp(`\\b${OLD_VIEW}\\b`).test(`import ${OLD_VIEW} from './${OLD_VIEW}.svelte';`)).toBe(true);
    expect(new RegExp(`\\b${OLD_VIEW}\\b`).test('NotesBrowserLike')).toBe(false);
    expect(/\bNotebooks?\b/.test('title="Back to Notebooks"')).toBe(true);
    expect(/\bNotebooks?\b/.test('<option>Notebook…</option>')).toBe(true);
    for (const near of ['NotebookInfo', 'moveToNotebook', 'requireNotebook', 'syncProjectsWithNotebooks', 'activeNotebook']) {
      expect(/\bNotebooks?\b/.test(near), near).toBe(false);
    }
    expect(/\$activeView\b/.test('$activeView = "notes"')).toBe(true);
    expect(/\bactiveView\b/.test('activeViewTab')).toBe(false);
    expect(all.length).toBeGreaterThan(300);
    expect(nonTest.length).toBeGreaterThan(100);
  });
});

describe('#920 the old folder view is gone', () => {
  it('1: the component name appears nowhere in src, in code, comments, or tests', () => {
    const re = new RegExp(`\\b${OLD_VIEW}\\b`);
    expect(all.filter((f) => re.test(f.raw)).map((f) => f.path)).toEqual([]);
  });

  // Files that name the view id only to say it is rejected or never reached.
  const NEGATIVE_PINS = new Set([
    'lib/utils/navigationDispatch.test.ts',
    'lib/stores/canvas.showViewParity.test.ts',
    'lib/stores/userReachableViews.derived.test.ts',
    'lib/components/CanvasRenderer.deskNote.test.ts',
    'lib/components/CanvasRenderer.noFolderViewCallers.test.ts',
    'lib/components/Sidebar.noFolders.test.ts',
    'lib/components/NavPlayer.test.ts',
    'lib/components/CanvasRenderer.taskclick-completion.test.ts',
    'routes/page.quickSwitcher-direct.test.ts',
  ]);

  it('2: the view id appears in no non-test code outside comments, and in tests only in the negative pins', () => {
    const re = new RegExp(`\\b${OLD_VIEW_ID}\\b`);
    expect(re.test(`view: '${OLD_VIEW_ID}'`)).toBe(true);
    expect(nonTest.filter((f) => re.test(f.code)).map((f) => f.path)).toEqual([]);
    const strays = all.filter((f) => f.isTest && re.test(f.raw) && !NEGATIVE_PINS.has(f.path)).map((f) => f.path);
    expect(strays).toEqual([]);
  });

  it('3: the deleted files do not exist, and the board and settings page do', () => {
    for (const gone of ['NotesBrowser', 'SlideOver', 'Breadcrumb', 'NoteContextMenu', 'TaskCreatePage', 'TaskQuickAdd', 'NoteMetadata']) {
      expect(existsSync(resolve(SRC, `lib/components/${gone}.svelte`)), gone).toBe(false);
    }
    expect(existsSync(resolve(SRC, 'lib/components/KanbanBoard.svelte'))).toBe(true);
    expect(existsSync(resolve(SRC, 'lib/components/ProjectSettings.svelte'))).toBe(true);
  });

  it('4: canvas.ts has the view id in neither list nor the union; note_editor and kanban are in all three', () => {
    const canvas = code('lib/stores/canvas.ts');
    expect(canvas).not.toContain(OLD_VIEW_ID);
    const union = canvas.slice(canvas.indexOf('export type CanvasViewType'), canvas.indexOf('export const RENDERED_CANVAS_VIEWS'));
    const rendered = canvas.slice(canvas.indexOf('export const RENDERED_CANVAS_VIEWS'), canvas.indexOf('export const USER_REACHABLE_VIEWS'));
    const reachable = canvas.slice(canvas.indexOf('export const USER_REACHABLE_VIEWS'));
    for (const part of [union, rendered, reachable]) {
      expect(part).toContain("'note_editor'");
      expect(part).toContain("'kanban'");
    }
    expect(union.length).toBeGreaterThan(100);
  });

  it('5: CanvasRenderer has no old-view loader cases, no getBreadcrumb, and there is no spinner gate (#1139); the other branches stay', () => {
    const renderer = code('lib/components/CanvasRenderer.svelte');
    for (const gone of [OLD_VIEW_ID, 'project_detail', 'folder_detail', 'getBreadcrumb']) {
      expect(renderer, gone).not.toContain(gone);
    }
    // #1139: the centred Desk spinner and its `{#if isLoading && ...}` gate are gone (the frame never
    // unmounts for a load), so no render gate names an excluded view any more.
    const source = read('lib/components/CanvasRenderer.svelte');
    expect(source.split('\n').find((l) => l.includes('{#if isLoading &&')), 'no spinner gate is left').toBeUndefined();
    expect(source).not.toContain('loading-spinner');
    expect(source).toContain('<DeskFrame');
    for (const kept of ["'project_list'", "'note_editor'", "'kanban'", "'search_results'"]) {
      expect(renderer, kept).toContain(kept);
    }
  });

  it('6: the old stores are not named in non-test src; activeProject, activeFolder, activeNotebook, and activeNote are still exported', () => {
    for (const name of ['activeView', 'activeProjectTab', 'activeViewTab', 'editorListWidth', 'cardListCollapsed']) {
      const re = new RegExp(`\\b${name}\\b`);
      expect(nonTest.filter((f) => re.test(f.code)).map((f) => f.path), name).toEqual([]);
    }
    const app = code('lib/stores/app.ts');
    for (const kept of ['activeProject', 'activeFolder', 'activeNotebook', 'activeNote']) {
      expect(app, kept).toMatch(new RegExp(`export const ${kept}\\b`));
    }
  });

  it('7: pane-select-note, pane-note-saved, and task-fields-updated have no dispatcher and no listener in non-test src', () => {
    for (const ev of ['pane-select-note', 'pane-note-saved', 'task-fields-updated']) {
      expect(nonTest.filter((f) => f.code.includes(ev)).map((f) => f.path), ev).toEqual([]);
    }
    expect(nonTest.some((f) => f.code.includes('pane-new-task'))).toBe(true);
  });

  it('8: +page.svelte has no Shift+B shortcut; the Cmd+[ handler is still there', () => {
    const page = code('routes/+page.svelte');
    expect(page).not.toMatch(/shiftKey\s*&&\s*e\.key\s*===\s*'B'/);
    expect(/shiftKey\s*&&\s*e\.key\s*===\s*'B'/.test(`if (meta && e.shiftKey && e.key === 'B') {`)).toBe(true);
    expect(page).toMatch(/e\.key === '\['/);
  });

  it('9: no capital-N Notebook or Notebooks word in non-test src outside comments', () => {
    expect(nonTest.filter((f) => /\bNotebooks?\b/.test(f.code)).map((f) => f.path)).toEqual([]);
  });
});
