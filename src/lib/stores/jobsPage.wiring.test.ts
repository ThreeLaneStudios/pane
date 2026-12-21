/**
 * jobsPage.wiring.test.ts: #927 (Part of #799). Jobs is a view a user can open and an agent can
 * show: the lists, the agent's navigate path, and the page that no longer draws it on Home.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RENDERED_CANVAS_VIEWS, USER_REACHABLE_VIEWS, DESK_VIEWS } from './canvas';
import deskViews from './deskViews.json';
import { decideNavigationAction } from '$lib/utils/navigationDispatch';

const src = (p: string) => readFileSync(resolve(__dirname, '..', '..', p), 'utf-8').replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '');

describe('#927 Jobs is a page on the Desk', () => {
  it('is drawn, is opened by a user control, and is a page, not a fifth Desk view', () => {
    expect(RENDERED_CANVAS_VIEWS).toContain('jobs');
    expect(USER_REACHABLE_VIEWS).toContain('jobs');
    expect(deskViews.pageTools).toContain('navigate_jobs');
    expect(DESK_VIEWS).not.toContain('jobs');
  });

  it('the agent\'s action reaches the view', () => {
    expect(decideNavigationAction({ view: 'jobs' })).toEqual({ kind: 'open_view', view: 'jobs' });
  });

  it('the Desk draws it, and the app page holds no column', () => {
    expect(src('lib/components/CanvasRenderer.svelte')).toMatch(/view === 'jobs'\}\s*<ScheduledPanel \/>/);
    const page = src('routes/+page.svelte');
    expect(page).not.toContain('ScheduledPanel');
    expect(page).toContain('chatNoRoom.set(chatLayout.noRoom)');
  });

  it('opening Jobs leaves no project active', () => {
    expect(src('lib/services/navigation.ts')).toMatch(/destination\.view === 'jobs'/);
  });
});
