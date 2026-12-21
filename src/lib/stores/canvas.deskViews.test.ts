/**
 * canvas.deskViews.test.ts — #922 (Part of #799), spec §42.3.
 *
 * `deskViews.json` is the one list of what can be on the Desk. This reads the
 * file with a real parser (not the import, so a broken import cannot make a
 * check vacuous) and pins `canvas.ts` to it. The Rust side pins the same file
 * to the agent's tool list (`tests_922_desk_views` in tools.rs and chat.rs).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DESK_VIEWS,
  DESK_PROJECT_VIEWS,
  RENDERED_CANVAS_VIEWS,
  USER_REACHABLE_VIEWS,
  SHOW_VIEW_SCREENS,
} from './canvas';
import { checkDeskViews, type DeskViewsData } from './deskViewsCheck';
import { deskProjectForStamp } from '../utils/deskStamp';

const STORES = resolve(__dirname);
const data: DeskViewsData = JSON.parse(readFileSync(resolve(STORES, 'deskViews.json'), 'utf8'));
const canvasSource = readFileSync(resolve(STORES, 'canvas.ts'), 'utf8');
const clone = (): DeskViewsData => JSON.parse(JSON.stringify(data));

describe('deskViews.json <-> canvas.ts (#922)', () => {
  it('DESK_VIEWS is the JSON names, in order, and there are four', () => {
    expect(data.views.length).toBe(4);
    expect([...DESK_VIEWS]).toEqual(data.views.map((v) => v.view));
    expect(DESK_VIEWS.length).toBe(4);
  });

  it('due_today is a Desk view', () => {
    expect([...DESK_VIEWS]).toContain('due_today');
  });

  it('every Desk view is a member of the CanvasViewType union', () => {
    const union = canvasSource.slice(
      canvasSource.indexOf('export type CanvasViewType'),
      canvasSource.indexOf('export const RENDERED_CANVAS_VIEWS'),
    );
    for (const name of DESK_VIEWS) expect(union, name).toContain(`'${name}'`);
  });

  it('HAND-OFF PIN: the only Desk view not yet rendered is due_today (#923 renders it and changes this to empty)', () => {
    const rendered = new Set<string>(RENDERED_CANVAS_VIEWS);
    expect(DESK_VIEWS.filter((v) => !rendered.has(v))).toEqual(['due_today']);
  });

  it('no agent-only view is user-reachable', () => {
    const reachable = new Set<string>(USER_REACHABLE_VIEWS);
    for (const v of data.views.filter((x) => x.agentOnly)) expect(reachable.has(v.view), v.view).toBe(false);
  });

  it('SHOW_VIEW_SCREENS (canvas.ts) is the JSON set: show_view views plus showViewPages', () => {
    const fromJson = new Set([...data.views.filter((v) => v.tool === 'show_view').map((v) => v.view), ...data.showViewPages]);
    expect(new Set<string>(SHOW_VIEW_SCREENS)).toEqual(fromJson);
    expect(checkDeskViews(data, SHOW_VIEW_SCREENS)).toEqual([]);
  });

  it('DESK_PROJECT_VIEWS are the project views, and due_today stamps no project', () => {
    expect([...DESK_PROJECT_VIEWS]).toEqual(data.views.filter((v) => v.project).map((v) => v.view));
    expect([...DESK_PROJECT_VIEWS]).toEqual(['kanban', 'note_editor', 'project_config']);
    expect(deskProjectForStamp({ view: 'due_today', data: {}, context: { projectId: 'P' } } as any)).toBeNull();
  });
});

describe('the check can fail (injection proofs on the real parsed data)', () => {
  it('a fifth view is named', () => {
    const d = clone();
    d.views.push({ view: 'bogus', tool: 'navigate', project: false, agentOnly: false });
    expect(checkDeskViews(d, SHOW_VIEW_SCREENS).join('\n')).toContain('expected 4 views, found 5');
  });

  it('removing due_today is named', () => {
    const d = clone();
    d.views = d.views.filter((v) => v.view !== 'due_today');
    expect(checkDeskViews(d, SHOW_VIEW_SCREENS).join('\n')).toContain('expected 4 views, found 3');
  });

  it('a repeated view is named', () => {
    const d = clone();
    d.views[1].view = d.views[0].view;
    expect(checkDeskViews(d, SHOW_VIEW_SCREENS).join('\n')).toContain(`view repeated: ${d.views[0].view}`);
  });

  it('renaming a show_view tool is named (the screen is no longer declared)', () => {
    const d = clone();
    const shown = d.views.find((v) => v.tool === 'show_view')!;
    shown.tool = 'show_viewx';
    expect(checkDeskViews(d, SHOW_VIEW_SCREENS).join('\n')).toContain(`${shown.view} is offered by SHOW_VIEW_SCREENS but not declared`);
  });

  it('an empty tool is named', () => {
    const d = clone();
    d.views[0].tool = '';
    expect(checkDeskViews(d, SHOW_VIEW_SCREENS).join('\n')).toContain('names no tool');
  });

  it('adding or removing a showViewPages entry is named', () => {
    const added = clone();
    added.showViewPages.push('bogus_page');
    expect(checkDeskViews(added, SHOW_VIEW_SCREENS).join('\n')).toContain('bogus_page is declared for show_view');
    const removed = clone();
    removed.showViewPages = [];
    expect(checkDeskViews(removed, SHOW_VIEW_SCREENS).join('\n')).toContain('settings is offered by SHOW_VIEW_SCREENS but not declared');
  });
});
