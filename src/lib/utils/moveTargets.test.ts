/**
 * moveTargets.test.ts: #914 (part of #799), spec `docs/spec/home-views.md` §42.4.
 * The pure parts of "Move to...": the target list, the in-place patch, and the
 * clamp that keeps a menu inside the window.
 */
import { describe, it, expect } from 'vitest';
import type { Project, Task } from '$lib/types';
import { HOME_PROJECT_ID } from '$lib/stores/sessionGroups';
import { moveTargetGroups, applyMoveToTasks, clampMenuToViewport } from './moveTargets';

const NOW = '2026-12-17T00:00:00Z';
function proj(id: string, name: string, extra: Partial<Project> = {}): Project {
  return { id, name, sort_order: 0, created_at: NOW, updated_at: NOW, ...extra };
}
function folder(id: string, name: string, parent: string, extra: Partial<Project> = {}): Project {
  return proj(id, name, { parent_id: parent, ...extra });
}

const PROJECTS: Project[] = [
  proj('p-zeta', 'Zeta', { color: '#111111' }),
  proj('p-board', 'Board Project', { color: '#222222' }),
  proj('p-alpha', 'Alpha'),
  proj('p-sys', 'Sys', { is_system: true }),
  proj('p-pane', 'Pane System'),
  proj(HOME_PROJECT_ID, 'Home Sentinel'),
  // Folders. The Attachments folders are system folders and never offered.
  folder('f-b-2', 'Two', 'p-board'),
  folder('f-b-1', 'One', 'p-board'),
  folder('f-b-att', 'Attachments', 'p-board', { is_system: true }),
  folder('f-a-1', 'Drafts', 'p-alpha'),
  folder('f-a-2', 'Published', 'p-alpha'),
  folder('f-z-1', 'Inbox', 'p-zeta'),
  folder('f-sys-1', 'Hidden', 'p-sys'),
  folder('f-pane-1', 'Hidden too', 'p-pane'),
  folder('f-home-1', 'Hidden three', HOME_PROJECT_ID),
  // A row nested two deep is not a root project and not a direct folder.
  folder('f-deep', 'Deep', 'f-a-1'),
];

const names = (r: ReturnType<typeof moveTargetGroups>) => r.groups.map((g) => g.name);
const labels = (r: ReturnType<typeof moveTargetGroups>, group: string) =>
  r.groups.find((g) => g.name === group)?.options.map((o) => o.label);

describe('moveTargetGroups (#914)', () => {
  it("the board's project comes first, then other projects by name; system projects, the Home sentinel, \"Pane System\", non-root rows, and system folders are never listed", () => {
    const r = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', '');
    expect(names(r)).toEqual(['Board Project', 'Alpha', 'Zeta']);
    expect(labels(r, 'Board Project')).toEqual(['One', 'Two']);
    expect(labels(r, 'Alpha')).toEqual(['Drafts', 'Published']);
    expect(labels(r, 'Zeta')).toEqual(['Inbox']);
    const everyId = r.groups.flatMap((g) => g.options.map((o) => o.id));
    for (const bad of ['f-b-att', 'f-sys-1', 'f-pane-1', 'f-home-1', 'f-deep', 'p-sys', 'p-pane', HOME_PROJECT_ID]) {
      expect(everyId).not.toContain(bad);
    }
    // Group colours come from the project.
    expect(r.groups[0].color).toBe('#222222');
    // The map answers which project a folder belongs to.
    expect(r.projectOfFolder.get('f-a-2')).toBe('p-alpha');
    expect(r.projectOfFolder.get('f-b-1')).toBe('p-board');
  });

  it("the card's current folder is present and disabled, and no other option is", () => {
    const r = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', '');
    const opts = r.groups.flatMap((g) => g.options);
    const disabled = opts.filter((o) => o.disabled).map((o) => o.id);
    expect(disabled).toEqual(['f-b-1']);
    expect(opts.map((o) => o.id)).toContain('f-b-1');
    // A card with no folder has nothing disabled.
    const loose = moveTargetGroups(PROJECTS, 'p-board', null, '');
    expect(loose.groups.flatMap((g) => g.options).some((o) => o.disabled)).toBe(false);
  });

  it("typing matches a folder name or its project's name without regard to case, drops empty groups, and keeps the board's project first", () => {
    const byFolder = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', 'PUBLI');
    expect(names(byFolder)).toEqual(['Alpha']);
    expect(labels(byFolder, 'Alpha')).toEqual(['Published']);

    const byProject = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', 'zEtA');
    expect(names(byProject)).toEqual(['Zeta']);
    expect(labels(byProject, 'Zeta')).toEqual(['Inbox']);

    // "o" is in the board project's name (so all its folders show) and in the
    // folder "Inbox"; Alpha has no folder or project name with an "o". The
    // board's project stays first even though "Zeta" has a match too.
    const several = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', 'o');
    expect(names(several)).toEqual(['Board Project', 'Zeta']);
    expect(labels(several, 'Board Project')).toEqual(['One', 'Two']);
  });

  it('no match gives an empty list', () => {
    // Control: the same data does list targets when the query matches.
    expect(moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', 'inbox').groups.length).toBeGreaterThan(0);
    const r = moveTargetGroups(PROJECTS, 'p-board', 'f-b-1', 'zzz-no-such-thing');
    expect(r.groups).toEqual([]);
    expect(r.projectOfFolder.size).toBe(0);
  });
});

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id, title: id, status: 'todo', priority: 'high', tags: [], sort_order: 7,
    created_at: NOW, updated_at: NOW, project_id: 'p-board', folder_id: 'f-b-1', ...extra,
  };
}

describe('applyMoveToTasks (#914)', () => {
  it('same project changes only folder_id and keeps status, priority, and sort_order; another project removes the card; an unknown id changes nothing; the input array is not mutated', () => {
    const input = [task('a'), task('b', { status: 'review', priority: 'low', sort_order: 3 }), task('c')];
    const snapshot = JSON.parse(JSON.stringify(input));

    const same = applyMoveToTasks(input, 'b', 'p-board', 'f-b-2', 'p-board');
    expect(same).toHaveLength(3);
    const moved = same.find((t) => t.id === 'b')!;
    expect(moved.folder_id).toBe('f-b-2');
    expect(moved.status).toBe('review');
    expect(moved.priority).toBe('low');
    expect(moved.sort_order).toBe(3);
    expect(moved.project_id).toBe('p-board');
    expect(same.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(same.find((t) => t.id === 'a')).toBe(input[0]);

    const other = applyMoveToTasks(input, 'b', 'p-alpha', 'f-a-1', 'p-board');
    expect(other.map((t) => t.id)).toEqual(['a', 'c']);

    const unknown = applyMoveToTasks(input, 'nope', 'p-board', 'f-b-2', 'p-board');
    expect(unknown.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(unknown.find((t) => t.id === 'b')!.folder_id).toBe('f-b-1');

    expect(JSON.parse(JSON.stringify(input))).toEqual(snapshot);
  });
});

describe('clampMenuToViewport (#914)', () => {
  const VP = { width: 800, height: 600 };
  const BOX = { width: 200, height: 300 };

  it('keeps a box inside the window at all four edges and corners', () => {
    const margin = 0;
    const corners: Array<[number, number]> = [[0, 0], [800, 0], [0, 600], [800, 600], [400, 0], [400, 600], [0, 300], [800, 300]];
    for (const [px, py] of corners) {
      const c = clampMenuToViewport(BOX, { x: px, y: py }, VP, margin);
      expect(c.x, `x at ${px},${py}`).toBeGreaterThanOrEqual(0);
      expect(c.y, `y at ${px},${py}`).toBeGreaterThanOrEqual(0);
      expect(c.x + BOX.width, `right at ${px},${py}`).toBeLessThanOrEqual(VP.width);
      expect(c.y + BOX.height, `bottom at ${px},${py}`).toBeLessThanOrEqual(VP.height);
      expect(c.maxHeight).toBeNull();
    }
    // A point that already fits is left where it is.
    expect(clampMenuToViewport(BOX, { x: 100, y: 50 }, VP, 0)).toEqual({ x: 100, y: 50, maxHeight: null });
  });

  it('a box taller than the room is capped, and a nonzero margin is kept', () => {
    const tall = clampMenuToViewport({ width: 200, height: 900 }, { x: 300, y: 400 }, VP, 8);
    expect(tall.y).toBe(8);
    expect(tall.maxHeight).toBe(600 - 16);

    const edge = clampMenuToViewport(BOX, { x: 800, y: 600 }, VP, 8);
    expect(edge.x).toBe(800 - 8 - 200);
    expect(edge.y).toBe(600 - 8 - 300);
    const topLeft = clampMenuToViewport(BOX, { x: -50, y: -50 }, VP, 8);
    expect(topLeft.x).toBe(8);
    expect(topLeft.y).toBe(8);
  });
});
