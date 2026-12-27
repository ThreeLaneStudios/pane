/**
 * GettingStarted.test.ts: #1303 (Part of #1182), spec `docs/spec/onboarding.md` §6.8.
 *
 * The "Getting started" page on the Desk, with the real header band beside it. Every word of a
 * lesson and the page's title come from the state, so the fixtures here are made up.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import GettingStarted from './GettingStarted.svelte';
import { mountBand } from './_mountBand';
import { deskActions } from '$lib/stores/deskActions';
import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
import { canvasState } from '$lib/stores/canvas';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

/** The state `help_tour_state` returns, with `current` the lesson the tour is on. */
function state(status: string, current: number, numbers = [1, 2, 3, 4]) {
  const done = status === 'done';
  return {
    status,
    agent_id: 'a-1',
    session_id: 's-1',
    lesson_id: `l-${current}`,
    lesson_number: current,
    agent_name: 'Helper',
    agent_description: 'Helps',
    session_name: 'Help',
    list_title: 'Start here',
    lesson_count: 4,
    lessons: numbers.map((number) => ({
      id: `l-${number}`,
      number,
      title: `Title ${number}`,
      subtitle: `Subtitle ${number}`,
      done: done || number < current,
      current: !done && number === current,
    })),
  };
}

let answer: () => Promise<unknown>;

beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  answer = async () => null;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'help_tour_state' ? answer() : []));
  helpTour.set({ tour: null, loaded: false, error: null });
  deskActions.set(null);
  canvasState.set({ view: 'getting_started', data: {}, context: {} } as any);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

async function open(value: unknown) {
  answer = async () => value;
  mountBand();
  const page = render(GettingStarted, { props: {} });
  await settle();
  return page;
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="help-lesson"]'));
const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const title = () => text(q('desk-band-title'));
const note = () => text(q('desk-band-note'));
const marked = (word: string) => rows().filter((r) => text(r).includes(word)).map((r) => r.getAttribute('value'));
const progress = () => {
  const bar = q('help-progress');
  return bar && [bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')];
};

describe('#1303 the Getting started page', () => {
  for (const status of ['active', 'starting']) {
    it(`${status}: the title and "Lesson N of M" are in the band, and the list marks done and current`, async () => {
      await open(state(status, 3));
      expect(title()).toBe('Start here');
      expect(note()).toBe('Lesson 3 of 4');
      expect(rows()).toHaveLength(4);
      for (const [i, row] of rows().entries()) {
        expect(row.getAttribute('value')).toBe(String(i + 1));
        expect(text(row)).toContain(`Title ${i + 1}`);
        expect(text(row)).toContain(`Subtitle ${i + 1}`);
      }
      expect(marked('Done')).toEqual(['1', '2']);
      expect(marked('You are here')).toEqual(['3']);
      expect(rows()[2].getAttribute('aria-current')).toBe('step');
      // A finished lesson wears a tick where the others wear their number.
      expect(rows().map((r) => !!r.querySelector('svg'))).toEqual([true, true, false, false]);
      expect(rows().map((r) => text(r.querySelector('[data-testid="help-lesson-mark"]')))).toEqual(['', '', '3', '4']);
      expect(progress()).toEqual(['2', '4']);
      expect((q('help-progress')!.firstElementChild as HTMLElement).style.width).toBe('50%');
    });
  }

  it('the status is on the title line, and the subtitle has the full width under both', async () => {
    await open(state('active', 2));
    for (const [row, word] of [[rows()[0], 'Done'], [rows()[1], 'You are here']] as const) {
      const head = row.querySelector('.gs__head')!;
      expect(text(head.querySelector('.gs__title'))).toMatch(/^Title /);
      expect(text(head.querySelector('.gs__status'))).toBe(word);
      expect(head.querySelector('.gs__subtitle')).toBeNull();
      expect(row.querySelector('.gs__subtitle')!.parentElement).toBe(head.parentElement);
    }
  });

  it('when the band is too narrow for the name and the note, the note goes and the name stays', async () => {
    const widths: Record<string, number> = { left: 120, 'page-note': 90 };
    let room = 400;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { width: widths[this.dataset.measure ?? ''] ?? 0 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room);
    const observers: Array<() => void> = [];
    (globalThis as any).ResizeObserver = class {
      constructor(cb: () => void) { observers.push(cb); }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    await open(state('active', 2));
    expect(note()).toBe('Lesson 2 of 4');
    room = 150;
    observers.forEach((cb) => cb());
    await settle();
    expect(q('desk-band-note')).toBeNull();
    expect(title()).toBe('Start here');
    room = 400;
    observers.forEach((cb) => cb());
    await settle();
    expect(note()).toBe('Lesson 2 of 4');
  });

  const buttons = () => rows().map((r) => r.querySelector('button')?.getAttribute('aria-label') ?? null);

  it('done and current rows are named buttons, and upcoming rows are not controls', async () => {
    await open(state('active', 2));
    expect(buttons()).toEqual(['Show lesson 1, Title 1, Done', 'Show lesson 2, Title 2, You are here', null, null]);
    for (const row of rows().slice(2)) {
      expect(row.querySelectorAll('button, a, input, [tabindex], [role="button"]')).toHaveLength(0);
    }
    for (const b of q('help-lessons')!.querySelectorAll('button')) expect(b.getAttribute('type')).toBe('button');
  });

  it('every row of a finished tour is a button', async () => {
    await open(state('done', 4));
    expect(buttons().every(Boolean)).toBe(true);
  });

  it('with no tour session yet, no row is a button', async () => {
    await open({ ...state('starting', 1), session_id: null });
    expect(q('help-lessons')!.querySelectorAll('button')).toHaveLength(0);
  });

  it('a click that cannot open the session says why, above the list', async () => {
    await open(state('active', 2));
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'switch_session') throw 'no such session';
      return cmd === 'help_tour_state' ? state('active', 2) : [];
    });
    rows()[0].querySelector('button')!.click();
    await vi.waitFor(() => expect(text(q('help-open-error'))).toBe('no such session'));
    expect(q('help-open-error')!.getAttribute('role')).toBe('alert');
    expect(rows()).toHaveLength(4);
  });

  it('done: every lesson is ticked and the band says how many', async () => {
    await open(state('done', 4));
    expect(note()).toBe('All 4 lessons done');
    expect(marked('Done')).toEqual(['1', '2', '3', '4']);
    expect(marked('You are here')).toEqual([]);
    expect(progress()).toEqual(['4', '4']);
  });

  it('a shorter list (OpenClaw) keeps its numbers, and a finished one names no count', async () => {
    await open(state('done', 4, [1, 2, 4]));
    expect(rows().map((r) => r.getAttribute('value'))).toEqual(['1', '2', '4']);
    expect(note()).toBe('All lessons done');
    expect(progress()).toEqual(['3', '3']);
  });

  it('a shorter list in progress still counts out of the whole', async () => {
    await open(state('active', 4, [1, 2, 4]));
    expect(note()).toBe('Lesson 4 of 4');
    expect(marked('You are here')).toEqual(['4']);
  });

  it('skipped: the list as it was left, with "You are here"', async () => {
    await open(state('skipped', 2));
    expect(note()).toBe('Lesson 2 of 4');
    expect(marked('Done')).toEqual(['1']);
    expect(marked('You are here')).toEqual(['2']);
  });

  it('no tour: one line, and no title, note, or list', async () => {
    await open(null);
    expect(text(q('help-empty'))).toBe('No lessons to show.');
    expect(q('desk-band-title')).toBeNull();
    expect(q('desk-band-note')).toBeNull();
    expect(q('help-lessons')).toBeNull();
    expect(q('help-progress')).toBeNull();
  });

  it('draws nothing while the first read runs', async () => {
    let finish!: (value: unknown) => void;
    answer = () => new Promise((resolve) => (finish = resolve));
    render(GettingStarted, { props: {} });
    await settle();
    expect(q('help-empty')).toBeNull();
    expect(q('help-error')).toBeNull();
    expect(q('help-lessons')).toBeNull();
    finish(state('active', 1));
    await settle();
    expect(rows()).toHaveLength(4);
  });

  it('a failed read shows its error, never "No lessons to show."', async () => {
    mountBand();
    answer = async () => {
      throw 'The saved help tour cannot be read: unknown version 9';
    };
    render(GettingStarted, { props: {} });
    await settle();
    expect(text(q('help-error'))).toBe('The saved help tour cannot be read: unknown version 9');
    expect(q('help-error')!.getAttribute('role')).toBe('alert');
    expect(q('help-empty')).toBeNull();
    expect(q('desk-band-note')).toBeNull();
  });

  it('a refresh after the tour moved redraws the page and the band', async () => {
    await open(state('active', 1));
    answer = async () => state('active', 2);
    await refreshHelpTour();
    await settle();
    expect(note()).toBe('Lesson 2 of 4');
    expect(marked('You are here')).toEqual(['2']);
  });

  it('the note is measured with the band, and goes when the page goes', async () => {
    const page = await open(state('active', 1));
    expect(document.querySelector('[data-measure="page-note"] [data-label="Lesson 1 of 4"]')).not.toBeNull();
    page.unmount();
    expect(get(deskActions)).toBeNull();
  });
});
