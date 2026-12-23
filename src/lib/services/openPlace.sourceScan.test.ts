/**
 * openPlace.sourceScan.test.ts: #1215 PR 2 (part of #799). A place's name moves you there through the
 * one function, and the page starts the one rule once. Read from the sources, with injection proofs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripComments } from '$lib/stores/userReachableScan';

const read = (path: string) => stripComments(readFileSync(resolve(__dirname, '../..', path), 'utf8'));

/** Every control that names a place, by file, with the text its handler starts at. */
const CALLERS: Array<[string, string, string]> = [
  ['the menu\'s projects, and Open in the right-click menu', 'lib/components/Sidebar.svelte', 'function selectProject('],
  ['the menu\'s Home', 'lib/components/Sidebar.svelte', 'function openHome('],
  ['Cmd+1', 'routes/+page.svelte', "e.key === '1'"],
  ['a row on All Projects', 'lib/components/ProjectsView.svelte', 'function openProject('],
  ['the board after Create Project', 'lib/components/ProjectSettings.svelte', 'async function handleCreate('],
  ['closing Trash', 'lib/components/CanvasRenderer.svelte', '<Trash onClose='],
  ['the project name in the Desk\'s band', 'lib/components/DeskHeader.svelte', 'data-testid="desk-band-name"'],
];

/** The handler's own text: from its start to the next blank line. */
function handler(source: string, start: string): string {
  const at = source.indexOf(start);
  if (at < 0) return '';
  const rest = source.slice(at);
  const next = rest.slice(1).search(/\n {0,4}(?:async )?function |\n\s*\/>|<\/h2>|\n {4}if \(meta/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}
const moves = (text: string) => /\bopenPlace\(/.test(text) && !/navigateTo\(\{\s*view:\s*'(?:home|kanban)'|goToBoard\(/.test(text);
const starts = (source: string) => source.match(/\bstartPlaceRule\(\)/g)?.length ?? 0;

describe('one way to move to a place', () => {
  it.each(CALLERS)('#1215 every place click goes through openPlace: %s', (_name, file, start) => {
    const text = handler(read(file), start);
    expect(text, `${start} is in ${file}`).not.toBe('');
    expect(moves(text), text).toBe(true);
  });

  it('the scan fails on a handler that moves only the Desk (injection proof)', () => {
    expect(moves("function openHome() { navigateTo({ view: 'home' }); }")).toBe(false);
    expect(moves("function openHome() { openPlace(HOME_PROJECT_ID); navigateTo({ view: 'home' }); }")).toBe(false);
    expect(moves('function openHome() { openPlace(HOME_PROJECT_ID); }')).toBe(true);
  });

  it('#1215 the page starts the place rule, once', () => {
    const page = read('routes/+page.svelte');
    expect(starts(page)).toBe(1);
    expect(page, 'and opens the launch place through it').toMatch(/\bopenLaunchPlace\(\)/);
    expect(starts(page.replace('startPlaceRule()', 'startPlaceRule(); startPlaceRule()')), 'injection proof').toBe(2);
    expect(starts(page.replace('startPlaceRule()', '')), 'injection proof').toBe(0);
  });

  it('only a finished reply is wrapped as the agent\'s, never a chip or a link', () => {
    const chat = read('lib/components/ChatSidebar.svelte');
    expect(chat.match(/handleNavigateFromStream\(navigate, true\)/g)?.length).toBe(1);
    expect(chat.match(/handleNavigateFromStream\([^)]*true\)/g)?.length).toBe(1);
  });
});
