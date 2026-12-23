/**
 * historyChip.test.ts: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import deskViews from '$lib/stores/deskViews.json';
import { PAGE_TITLES } from './deskPageTitles';
import {
  CHIP_RULES,
  NOTE_NOT_FOUND,
  _resetHistoryChipCachesForTest,
  chipIcon,
  chipLabel,
  chipNavigation,
  isShowing,
  lookupNote,
  missingChipRules,
  offerLabel,
  placeWords,
  readOffers,
  readOpened,
} from './historyChip';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

// vitest-setup.ts's `window` is a stub: bind its events to the real globalThis, as other suites here do.
beforeAll(() => {
  const win = globalThis.window as any;
  win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
  win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
  win.document ??= globalThis.document;
});

const PROJECTS = [
  { id: 'p-1', name: 'Alpha', parent_id: null },
  { id: 'f-1', name: 'Scripts', parent_id: 'p-1' },
  { id: 'p-2', name: 'Beta', parent_id: null },
] as any[];

const NOW = new Date(2026, 11, 12, 12, 0, 0);

const calls = (...opened: Array<unknown>) =>
  JSON.stringify(opened.map((o, i) => ({ id: `c${i}`, name: 'tool', params: {}, ...(o ? { opened: o } : {}) })));
const read = (opened: unknown) => readOpened(calls(opened));
const state = (view: string, context: Record<string, unknown> = {}) => ({ view, data: {}, context }) as any;

const BOARD = { view: 'kanban', project_id: 'p-1', project_name: 'Old name' };
const FOLDER_BOARD = { ...BOARD, folder_id: 'f-1', folder_name: 'Old folder' };
const NOTE = { note_id: 'n-1', project_id: 'p-1', note_title: 'Saved title', project_name: 'Alpha' };
const SETTINGS = { view: 'project_config', project_id: 'p-1' };
const DUE = { view: 'due_today', date: '2026-12-12' };

describe('#924 reading the target from the saved call', () => {
  it('reads `opened` from the one stamped call', () => {
    const got = readOpened(calls(null, BOARD, null));
    expect(got).toMatchObject({ view: 'kanban', projectId: 'p-1' });
  });

  it('never reads params, names, or anything else', () => {
    const fromParams = JSON.stringify([{ id: 'a', name: 'show_view', params: { view: 'kanban', project_id: 'p-1' } }]);
    expect(readOpened(fromParams)).toBeNull();
  });

  it('takes the last of two stamps', () => {
    expect(readOpened(calls(BOARD, DUE))?.view).toBe('due_today');
  });

  it('is null for nothing, bad JSON, a non-array, or a non-object stamp', () => {
    for (const raw of [undefined, null, '', 'not json', '{}', '[]', calls('kanban'), calls(null)]) {
      expect(readOpened(raw as any), String(raw)).toBeNull();
    }
  });

  it('the saved object must pass the real navigation decision', () => {
    for (const bad of [
      { error: 'no' },
      { note_id: 'n-1', project_id: '' },
      { view: 'due_today', date: 'tomorrow' },
      { view: 'kanban' },
      { view: 'blursday' },
      {},
    ]) {
      expect(read(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('draws none for Home, Settings, or New Project', () => {
    expect(read({ view: 'home' })).toBeNull();
    expect(read({ view: 'settings' })).toBeNull();
    expect(read({ view: 'project_config' })).toBeNull();
  });
});

describe('#1215 reading the offers from the saved calls', () => {
  const offers = (...targets: unknown[]) =>
    JSON.stringify(targets.map((o, i) => ({ id: `c${i}`, name: 'tool', params: {}, ...(o ? { offered: o } : {}) })));
  const BETA = { view: 'kanban', project_id: 'p-2', project_name: 'Beta' };
  const BETA_NOTE = { note_id: 'n-2', project_id: 'p-2', note_title: 'Beta plan', project_name: 'Beta' };

  it('#1215 two refused projects are two offers, and the same project once, with what was asked for first', () => {
    const got = readOffers(offers(null, BETA_NOTE, NOTE, BETA));
    expect(got.map((o) => [o.projectId, o.view, o.noteId])).toEqual([['p-2', 'note_editor', 'n-2'], ['p-1', 'note_editor', 'n-1']]);
  });

  it('Home is an offer, once, and never a chip', () => {
    expect(readOffers(offers({ view: 'home' }, { view: 'home' })).map((o) => o.view)).toEqual(['home']);
    expect(readOpened(calls({ view: 'home' }))).toBeNull();
  });

  it('an offer is not a chip, a chip is not an offer, and a bad one is nothing', () => {
    expect(readOpened(offers(BETA))).toBeNull();
    expect(readOffers(calls(BETA))).toEqual([]);
    for (const raw of [undefined, null, '', 'not json', '{}', '[]', offers('home', { view: 'trash' }, { view: 'kanban' }, {})]) {
      expect(readOffers(raw as any), String(raw)).toEqual([]);
    }
  });

  it('#1215 an offer reads "Open <project>", with the live name, and Home reads "Go to Home"', () => {
    const text = (o: unknown, note: any = null, projects = PROJECTS) => offerLabel(readOffers(offers(o))[0], projects, note);
    expect(text({ ...BETA, project_name: 'Old name' })).toBe('Open Beta');
    expect(text(BETA_NOTE)).toBe('Open Beta');
    expect(text({ view: 'project_config', project_id: 'p-2', project_name: 'Beta' })).toBe('Open Beta');
    expect(text(BETA, null, []), 'before the projects load').toBe('Open Beta');
    expect(text(BETA_NOTE, { project_id: 'p-1' }), 'a note that has moved').toBe('Open Alpha');
    expect(text({ view: 'home' })).toBe('Go to Home');
  });
});

describe('#924 labels and icons', () => {
  const label = (opened: unknown, note: any = null, projects = PROJECTS, now = NOW) =>
    chipLabel(read(opened)!, projects, note, now);

  it('board: the live project name, then the live folder', () => {
    expect(label(BOARD)).toBe('Alpha');
    expect(label(FOLDER_BOARD)).toBe('Alpha › Scripts');
  });

  it('board: before the projects load it uses the saved names; a deleted folder is left out', () => {
    expect(label(FOLDER_BOARD, null, [])).toBe('Old name › Old folder');
    expect(label(FOLDER_BOARD, null, PROJECTS.filter((p) => p.id !== 'f-1'))).toBe('Alpha');
  });

  it('note: the live title, else the saved one, else Untitled', () => {
    expect(label(NOTE, { title: 'Live title' })).toBe('Live title');
    expect(label(NOTE)).toBe('Saved title');
    expect(label({ note_id: 'n-1', project_id: 'p-1' })).toBe('Untitled');
  });

  it('settings, due today, another date, and the pages', () => {
    expect(label(SETTINGS)).toBe('Alpha › Project settings');
    expect(label(DUE)).toBe('Due today › Saturday, December 12');
    expect(label(DUE, null, PROJECTS, new Date(2026, 11, 13, 1, 0, 0))).toBe('Due › Saturday, December 12');
    for (const view of ['project_list', 'all_tasks', 'trash', 'jobs']) expect(label({ view })).toBe(PAGE_TITLES[view]);
    expect(PAGE_TITLES.trash).toBe('Trash');
  });

  it('icons: panel, note, grid for a sheet, checked box, and the menu glyphs', () => {
    expect(chipIcon(read(BOARD)!, null)).toBe('board');
    expect(chipIcon(read(SETTINGS)!, null)).toBe('board');
    expect(chipIcon(read(NOTE)!, null)).toBe('note');
    expect(chipIcon(read(NOTE)!, { note_type: 'sheet' } as any)).toBe('sheet');
    expect(chipIcon(read(DUE)!, null)).toBe('due');
    expect(chipIcon(read({ view: 'project_list' })!, null)).toBe('all-projects');
    expect(chipIcon(read({ view: 'all_tasks' })!, null)).toBe('all-tasks');
    expect(chipIcon(read({ view: 'trash' })!, null)).toBe('trash');
    expect(PAGE_TITLES.jobs).toBe('Jobs');
    expect(chipIcon(read({ view: 'jobs' })!, null)).toBe('jobs');
  });
});

describe('#924 every view the Desk can show has a chip rule', () => {
  /** Each page tool's view. A new page tool with no entry here fails the test below. */
  const PAGE_TOOL_VIEW: Record<string, string> = {
    navigate_home: 'home',
    navigate_all_projects: 'project_list',
    navigate_all_tasks: 'all_tasks',
    navigate_trash: 'trash',
    navigate_jobs: 'jobs',
  };
  const allViews = () => [
    ...deskViews.views.map((v) => v.view),
    ...deskViews.showViewPages,
    ...deskViews.pageTools.map((t) => PAGE_TOOL_VIEW[t] ?? `unmapped page tool ${t}`),
    ...Object.keys(PAGE_TITLES),
  ];

  it('each has a rule or an explicit "none"', () => {
    expect(allViews().length).toBeGreaterThan(8);
    expect(missingChipRules(allViews())).toEqual([]);
    expect(CHIP_RULES.home).toBe('none');
    expect(CHIP_RULES.settings).toBe('none');
  });

  it('INJECTION PROOF: a view added without a rule is named', () => {
    expect(missingChipRules([...allViews(), 'calendar'])).toEqual(['calendar']);
    expect(missingChipRules(['toString'])).toEqual(['toString']);
  });
});

describe('#924 Showing', () => {
  const showing = (opened: unknown, s: any) => isShowing(read(opened)!, s, PROJECTS);

  it('board: the same project and folder tab; no folder means All cards', () => {
    expect(showing(BOARD, state('kanban', { projectId: 'p-1' }))).toBe(true);
    expect(showing(BOARD, state('kanban', { projectId: 'p-2' }))).toBe(false);
    expect(showing(BOARD, state('kanban', { projectId: 'p-1', folderId: 'f-1' }))).toBe(false);
    expect(showing(FOLDER_BOARD, state('kanban', { projectId: 'p-1', folderId: 'f-1' }))).toBe(true);
    expect(showing(FOLDER_BOARD, state('kanban', { projectId: 'p-1' }))).toBe(false);
    expect(showing(BOARD, state('project_config', { projectId: 'p-1' }))).toBe(false);
  });

  it('note, settings, due, and pages', () => {
    expect(showing(NOTE, state('note_editor', { noteId: 'n-1' }))).toBe(true);
    expect(showing(NOTE, state('note_editor', { noteId: 'n-2' }))).toBe(false);
    expect(showing(SETTINGS, state('project_config', { projectId: 'p-1' }))).toBe(true);
    expect(showing(SETTINGS, state('project_config', { projectId: 'p-2' }))).toBe(false);
    expect(showing(DUE, state('due_today', { date: '2026-12-12' }))).toBe(true);
    expect(showing(DUE, state('due_today', { date: '2026-12-13' }))).toBe(false);
    expect(showing({ view: 'trash' }, state('trash'))).toBe(true);
    expect(showing({ view: 'trash' }, state('home'))).toBe(false);
  });
});

describe('#924 the navigation a click sends', () => {
  const nav = (opened: unknown, note: any = null) => chipNavigation(read(opened)!, PROJECTS, note);

  it('uses live names', () => {
    expect(nav(FOLDER_BOARD)).toEqual({ view: 'kanban', project_id: 'p-1', project_name: 'Alpha', folder_id: 'f-1', folder_name: 'Scripts' });
    expect(nav(SETTINGS)).toEqual({ view: 'project_config', project_id: 'p-1', project_name: 'Alpha' });
    expect(nav(DUE)).toEqual({ view: 'due_today', date: '2026-12-12' });
    expect(nav({ view: 'trash' })).toEqual({ view: 'trash' });
  });

  it('a moved note opens where it is now', () => {
    expect(nav(NOTE, { title: 'Moved', project_id: 'p-2', folder_id: null })).toEqual({
      note_id: 'n-1', project_id: 'p-2', project_name: 'Beta', note_title: 'Moved',
    });
    expect(nav(NOTE, { title: 'T', project_id: 'p-1', folder_id: 'f-1' })).toMatchObject({ folder_id: 'f-1', folder_name: 'Scripts' });
  });

  it('with no live note it uses the saved target', () => {
    expect(nav(NOTE)).toEqual({ note_id: 'n-1', project_id: 'p-1', project_name: 'Alpha', note_title: 'Saved title' });
  });
});

describe('#924 looking a note up', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    _resetHistoryChipCachesForTest();
  });

  it('pins the "not found" text the backend sends', () => {
    const rust = readFileSync(resolve(__dirname, '../../../src-tauri/src/notes.rs'), 'utf-8');
    const meta = rust.slice(rust.indexOf('pub(crate) fn get_note_meta'));
    expect(NOTE_NOT_FOUND).toBe('Note not found');
    expect(meta.slice(0, meta.indexOf('\nfn '))).toContain(`.ok_or_else(|| "${NOTE_NOT_FOUND}".to_string())?`);
    // #1183: the command the chip calls says the same words.
    const ref = rust.slice(rust.indexOf('pub fn get_note_ref('));
    expect(ref.slice(0, ref.indexOf('\n}\n'))).toContain(`.ok_or_else(|| "${NOTE_NOT_FOUND}".to_string())`);
  });

  it('found, trashed, missing, and any other failure', async () => {
    invokeMock.mockResolvedValueOnce({ title: 'A', deleted_at: null });
    expect(await lookupNote('a')).toMatchObject({ state: 'found', note: { title: 'A' } });
    invokeMock.mockResolvedValueOnce({ title: 'B', deleted_at: '2026-01-01' });
    expect((await lookupNote('b')).state).toBe('gone');
    invokeMock.mockRejectedValueOnce(NOTE_NOT_FOUND);
    expect((await lookupNote('c')).state).toBe('gone');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce('Failed to query note: database is locked');
    expect((await lookupNote('d')).state).toBe('unknown');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('one lookup per note, a fresh one when asked, and an unknown result is not kept', async () => {
    invokeMock.mockResolvedValue({ title: 'A' });
    await Promise.all([lookupNote('a'), lookupNote('a')]);
    await lookupNote('a');
    expect(invokeMock.mock.calls.length).toBe(1);
    await lookupNote('a', true);
    expect(invokeMock.mock.calls.length).toBe(2);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce('boom');
    await lookupNote('z');
    await lookupNote('z');
    expect(invokeMock.mock.calls.length).toBe(4);
    warn.mockRestore();
  });

  it('a data change for the note drops the cached answer', async () => {
    invokeMock.mockResolvedValue({ title: 'A' });
    await lookupNote('a');
    globalThis.dispatchEvent(new CustomEvent('pane-data-changed', { detail: { entity_id: 'a', entity_type: 'note', reason: 'deleted', origin_tag: 't' } }));
    await lookupNote('a');
    expect(invokeMock.mock.calls.length).toBe(2);
  });
});

describe('#1222 where Back goes', () => {
  const words = (place: any, projects = PROJECTS) => placeWords(place, projects, NOW);

  it('#1222 the words for each kind of place', () => {
    expect(words({ view: 'kanban', projectId: 'p-1', projectName: 'Old name', folderId: 'f-1' }), 'the live name, no folder').toBe('Alpha');
    expect(words({ view: 'kanban', projectId: 'p-1', projectName: 'Old name' }, []), 'before the projects load').toBe('Old name');
    expect(words({ view: 'note_editor', projectId: 'p-1', noteId: 'n-1', noteTitle: 'Launch checklist' })).toBe('Launch checklist');
    expect(words({ view: 'note_editor', projectId: 'p-1', noteId: 'n-1', noteTitle: '' })).toBe('Untitled');
    expect(words({ view: 'project_config', projectId: 'p-2' })).toBe('Beta › Project settings');
    expect(words({ view: 'due_today', date: '2026-12-12' })).toBe('Due today');
    expect(words({ view: 'due_today', date: '2026-12-25' })).toBe('Due Dec 25');
    expect(words({ view: 'due_today' })).toBe('Due');
    for (const [view, title] of Object.entries(PAGE_TITLES)) expect(words({ view }), view).toBe(title);
  });

  it('every view the Desk can show has words', () => {
    for (const { view } of deskViews.views) {
      expect(words({ view, projectId: 'p-1', noteId: 'n-1', noteTitle: 'A note' }), view).not.toBe('');
    }
  });
});
