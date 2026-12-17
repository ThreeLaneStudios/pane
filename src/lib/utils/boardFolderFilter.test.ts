/**
 * #910 / #911: the board's folder tabs as pure functions.
 */
import { describe, it, expect } from 'vitest';
import type { Project, Task } from '$lib/types';
import {
  boardTabFolders,
  showsTabRow,
  filterCardsByFolder,
  folderTabCounts,
  effectiveBoardFolder,
  reorderIntoSlots,
} from './boardFolderFilter';

const P = 'proj-1';
const now = '2026-12-17T00:00:00Z';

function folder(id: string, name: string, extra: Partial<Project> = {}): Project {
  return { id, name, parent_id: P, sort_order: 0, created_at: now, updated_at: now, is_system: false, ...extra };
}
function card(id: string, folder_id: string | undefined, status: Task['status'] = 'cabinet'): Task {
  return { id, title: id, status, priority: 'medium', tags: [], sort_order: 0, created_at: now, updated_at: now, folder_id } as Task;
}

const project: Project = { id: P, name: 'Project', sort_order: 0, created_at: now, updated_at: now };

describe('boardTabFolders', () => {
  it('tab folders are direct children, not system, ordered by name', () => {
    const all: Project[] = [
      project,
      folder('f-b', 'Banana'),
      folder('f-a', 'apple'),
      folder('f-sys', 'Attachments', { is_system: true }),
      folder('f-other', 'Other project folder', { parent_id: 'proj-2' }),
      folder('f-nested', 'Nested', { parent_id: 'f-b' }),
      folder('f-c', 'Cherry'),
    ];
    expect(boardTabFolders(all, P).map(f => f.id)).toEqual(['f-a', 'f-b', 'f-c']);
  });

  it('is empty when there is no project id', () => {
    expect(boardTabFolders([folder('f', 'F')], undefined)).toEqual([]);
  });

  it('does not mutate the input list', () => {
    const all = [folder('f-b', 'B'), folder('f-a', 'A')];
    boardTabFolders(all, P);
    expect(all.map(f => f.id)).toEqual(['f-b', 'f-a']);
  });
});

describe('showsTabRow', () => {
  it('a project with fewer than two folders shows no tab row', () => {
    expect(showsTabRow([])).toBe(false);
    expect(showsTabRow([folder('a', 'A')])).toBe(false);
    expect(showsTabRow([folder('a', 'A'), folder('b', 'B')])).toBe(true);
  });
});

describe('filterCardsByFolder', () => {
  const cards = [card('1', 'f-a'), card('2', 'f-b'), card('3', undefined), card('4', 'f-nested')];

  it("a folder tab keeps only cards whose folder_id equals it, with no descendants", () => {
    expect(filterCardsByFolder(cards, 'f-a').map(c => c.id)).toEqual(['1']);
    expect(filterCardsByFolder(cards, 'f-b').map(c => c.id)).toEqual(['2']);
  });

  it('All cards keeps every card, including a card with no folder', () => {
    expect(filterCardsByFolder(cards, null).map(c => c.id)).toEqual(['1', '2', '3', '4']);
  });
});

describe('folderTabCounts', () => {
  const folders = [folder('f-a', 'A'), folder('f-b', 'B')];
  const cards = [
    card('1', 'f-a', 'cabinet'), card('2', 'f-a', 'todo'), card('3', 'f-b', 'done'),
    card('4', undefined, 'cabinet'), card('5', 'f-gone', 'review'),
  ];

  it("a tab's count equals the sum of its column counts, and All equals the total", () => {
    const counts = folderTabCounts(cards, folders);
    const statuses: Task['status'][] = ['cabinet', 'todo', 'in_progress', 'review', 'done'];
    for (const f of folders) {
      const perColumn = statuses.reduce(
        (n, s) => n + filterCardsByFolder(cards, f.id).filter(c => c.status === s).length, 0);
      expect(counts.byFolder.get(f.id)).toBe(perColumn);
    }
    expect(counts.byFolder.get('f-a')).toBe(2);
    expect(counts.byFolder.get('f-b')).toBe(1);
    expect(counts.all).toBe(5);
  });

  it('a card with no folder, or in a folder that is not a tab, is counted under All cards only and is still shown there', () => {
    const counts = folderTabCounts(cards, folders);
    const tabTotal = [...counts.byFolder.values()].reduce((a, b) => a + b, 0);
    expect(counts.all - tabTotal).toBe(2); // the folderless card and the one in a gone folder
    const shown = filterCardsByFolder(cards, null).map(c => c.id);
    expect(shown).toContain('4');
    expect(shown).toContain('5');
  });

  it('a folder with no cards counts zero', () => {
    expect(folderTabCounts([], folders).byFolder.get('f-a')).toBe(0);
  });
});

describe('effectiveBoardFolder', () => {
  const tabs = [folder('f-a', 'A'), folder('f-b', 'B')];

  it('a folder id that is one of the tabs is effective', () => {
    expect(effectiveBoardFolder('f-b', tabs)).toBe('f-b');
  });

  it('a folder id that is a system folder, another project\'s folder, a deleted folder, or stale is not an effective folder', () => {
    // None of these is in the tab list (the tab list excludes system,
    // foreign, and deleted folders by construction).
    expect(effectiveBoardFolder('f-sys', tabs)).toBeNull();
    expect(effectiveBoardFolder('f-other-project', tabs)).toBeNull();
    expect(effectiveBoardFolder('f-deleted', tabs)).toBeNull();
    expect(effectiveBoardFolder('', tabs)).toBeNull();
    expect(effectiveBoardFolder(undefined, tabs)).toBeNull();
    expect(effectiveBoardFolder(null, tabs)).toBeNull();
  });

  it('nothing is effective while the tab list is empty (projects not loaded)', () => {
    expect(effectiveBoardFolder('f-a', [])).toBeNull();
  });
});

describe('reorderIntoSlots', () => {
  const o = (id: string) => ({ id });

  it('the folder cards swap into the slots they hold, and the others stay put', () => {
    // Slots: A1 X A2 Y A3. Move A3 to the front of the A cards.
    const full = [o('A1'), o('X'), o('A2'), o('Y'), o('A3')];
    const out = reorderIntoSlots(full, [o('A3'), o('A1'), o('A2')]);
    expect(out.map(c => c.id)).toEqual(['A3', 'X', 'A1', 'Y', 'A2']);
  });

  it('the other cards keep their relative order and nothing is duplicated or lost', () => {
    const full = [o('X1'), o('A1'), o('X2'), o('A2'), o('X3')];
    const out = reorderIntoSlots(full, [o('A2'), o('A1')]);
    expect(out.filter(c => c.id.startsWith('X')).map(c => c.id)).toEqual(['X1', 'X2', 'X3']);
    expect(new Set(out.map(c => c.id)).size).toBe(full.length);
    expect(out.map(c => c.id)).toEqual(['X1', 'A2', 'X2', 'A1', 'X3']);
  });

  it('an unchanged subset order returns the same order', () => {
    const full = [o('A1'), o('X'), o('A2')];
    expect(reorderIntoSlots(full, [o('A1'), o('A2')]).map(c => c.id)).toEqual(['A1', 'X', 'A2']);
  });

  it('a subset card that is not in the full list is ignored, never added', () => {
    const full = [o('A1'), o('X')];
    expect(reorderIntoSlots(full, [o('A1'), o('ghost')]).map(c => c.id)).toEqual(['A1', 'X']);
  });
});
