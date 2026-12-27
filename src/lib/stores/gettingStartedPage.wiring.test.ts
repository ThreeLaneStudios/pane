/**
 * gettingStartedPage.wiring.test.ts: #1303 (Part of #1182). "Getting started" is a view the Desk
 * draws. Nothing opens it yet: the "All lessons" button and `show_view` are #1304.
 */
import './../components/_window-event-shim';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RENDERED_CANVAS_VIEWS, USER_REACHABLE_VIEWS, SHOW_VIEW_SCREENS, DESK_VIEWS } from './canvas';
import { helpTour } from './helpTour';
import { decideNavigationAction } from '$lib/utils/navigationDispatch';
import { PAGE_TITLES } from '$lib/utils/deskPageTitles';
import { CHIP_RULES, chipIcon, chipLabel, placeWords, readOpened } from '$lib/utils/historyChip';
import HistoryChip from '$lib/components/HistoryChip.svelte';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const src = (p: string) => readFileSync(resolve(__dirname, '..', '..', p), 'utf-8').replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '');
const VIEW = 'getting_started';
const loaded = () => helpTour.set({ tour: { list_title: 'Start here' } as any, loaded: true, error: null });
const saved = () => readOpened(JSON.stringify([{ id: 'c', name: 'tool', params: {}, opened: { view: VIEW } }]));

afterEach(() => {
  cleanup();
  helpTour.set({ tour: null, loaded: false, error: null });
});

describe('#1303 Getting started is a page on the Desk', () => {
  it('is drawn, has no user control or `show_view` screen, and is not a Desk view', () => {
    expect(RENDERED_CANVAS_VIEWS).toContain(VIEW);
    expect(USER_REACHABLE_VIEWS).not.toContain(VIEW);
    expect(SHOW_VIEW_SCREENS).not.toContain(VIEW);
    expect(DESK_VIEWS).not.toContain(VIEW);
    expect(PAGE_TITLES).not.toHaveProperty(VIEW);
  });

  it('a navigation to it is accepted', () => {
    expect(decideNavigationAction({ view: VIEW })).toEqual({ kind: 'open_view', view: VIEW });
  });

  it('the Desk draws it under the band', () => {
    const renderer = src('lib/components/CanvasRenderer.svelte');
    expect(renderer).toMatch(/view === 'getting_started'\}\s*<GettingStarted \/>/);
    expect(renderer.match(/const BAND_VIEWS = \[[^\]]*\]/)?.[0]).toContain("'getting_started'");
  });

  it('opening it leaves no project active', () => {
    expect(src('lib/services/navigation.ts')).toMatch(/destination\.view === 'getting_started'/);
  });

  it('the app reads the tour once at launch', () => {
    expect(src('routes/+page.svelte').match(/refreshHelpTour\(\)/g)).toHaveLength(1);
  });

  it('its chip and its Back words are the title from the state', () => {
    expect(CHIP_RULES).toHaveProperty(VIEW);
    loaded();
    const target = saved()!;
    expect(chipLabel(target, [], null, new Date())).toBe('Start here');
    expect(chipIcon(target, null)).toBe('getting-started');
    expect(placeWords({ view: VIEW }, [], new Date())).toBe('Start here');
  });

  it('a chip drawn before the tour is read takes the title when it arrives', async () => {
    const chip = saved();
    expect(chip).not.toBeNull();
    render(HistoryChip, { props: { chip: chip!, onOpen: () => {} } });
    await tick();
    loaded();
    await tick();
    expect(document.querySelector('.history-chip__label')!.textContent).toBe('Start here');
    expect(document.querySelector('[data-icon="getting-started"] path')).not.toBeNull();
  });
});
