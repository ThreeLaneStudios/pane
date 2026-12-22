/**
 * ScheduledPanel.presetIcons.test.ts — #477.
 *
 * Every preset in `PRESETS` now carries a required `icon` field (inline
 * SVG shape markup, matching the left menu's icon family — see the
 * `Preset` interface doc comment in ScheduledPanel.svelte). BOTH render
 * sites that iterate PRESETS — the Jobs panel's empty-state quick-start
 * tiles (`data-testid="preset-card-{id}"`) and the New job modal's
 * "Start from" cards (`data-testid="modal-preset-{id}"`) — must render
 * that icon from the single PRESETS source. Neither site may hardcode a
 * fallback glyph of its own (both used to render an identical
 * placeholder dot, `<circle cx="12" cy="12" r="3"/>`, independently of
 * `preset.icon` — removed by this same change).
 *
 * Non-vacuous by construction — both failure modes were run for real
 * while writing this test (see /tmp/477-icons-report.md for the actual
 * command transcripts):
 *   (a) blanking one preset's `icon` field to `''` in the component →
 *       that preset's card renders an empty `<svg></svg>` with zero
 *       shape children, failing its `expectIconShapes(...)` assertion
 *       below while every other card stays green.
 *   (b) reverting ONE render site (e.g. the modal "Start from" cards)
 *       back to the old hardcoded placeholder markup, independent of
 *       `preset.icon` → only that site's `it()` reddens (every card on
 *       that site renders a lone `<circle r="3">` instead of the real
 *       icon's shapes); the OTHER site's `it()` stays green — proving
 *       the two sites are checked independently, the same method
 *       `ScheduledPanel.newJobFieldsInline.test.ts` already uses for the
 *       Project/Agent inline-dropdown wiring (#503/#515's standard).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, within } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';
import { openNewJob } from './scheduledPanel.testHelpers';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: writable(null) };
});

const { listScheduledJobsMock, getAgentsMock } = vi.hoisted(() => ({
  listScheduledJobsMock: vi.fn(),
  getAgentsMock: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: listScheduledJobsMock,
  waitForRunningJobToStop: vi.fn().mockResolvedValue(undefined),
  pauseScheduledJob: vi.fn().mockResolvedValue(undefined),
  resumeScheduledJob: vi.fn().mockResolvedValue(undefined),
  deleteScheduledJob: vi.fn().mockResolvedValue(undefined),
  getAgents: getAgentsMock,
  createScheduledJob: vi.fn(),
  updateScheduledJob: vi.fn(),
  runJobNow: vi.fn(),
  switchSession: vi.fn(),
}));

beforeEach(() => {
  listScheduledJobsMock.mockReset().mockResolvedValue([]);
  getAgentsMock.mockReset().mockResolvedValue([]);
});

// The exact set of presets PRESETS must contain, and for each, the
// shape tags its wired `icon` markup must produce — NOT the placeholder
// dot (`circle` alone with no sibling shapes, r="3"). Listed as tag
// sequences (not full attribute strings), matching the final icons Matt
// chose from pass 1's candidates (sun / clock / clipboard-list / pencil)
// without pinning the test to their exact path data.
const EXPECTED_PRESET_SHAPE_TAGS: Record<string, string[]> = {
  'morning-brief': ['circle', 'line', 'line', 'line', 'line', 'line', 'line', 'line', 'line'],
  'check-in': ['circle', 'polyline'],
  'weekly-review': ['rect', 'path', 'path', 'path', 'path', 'path'],
  custom: ['path', 'path'],
};

const PRESET_IDS = Object.keys(EXPECTED_PRESET_SHAPE_TAGS);

function shapeTagsOf(svg: SVGElement): string[] {
  return Array.from(svg.children).map((el) => el.tagName.toLowerCase());
}

function isPlaceholderDot(svg: SVGElement): boolean {
  const tags = shapeTagsOf(svg);
  if (tags.length !== 1 || tags[0] !== 'circle') return false;
  const circle = svg.children[0];
  return circle.getAttribute('r') === '3' && circle.getAttribute('cx') === '12' && circle.getAttribute('cy') === '12';
}

describe('#477 — every PRESETS entry renders its required icon at both render sites', () => {
  it('Jobs panel empty-state quick-start tiles (data-testid="preset-card-{id}") show every preset with its own real icon, not the old placeholder dot', async () => {
    const { container } = render(ScheduledPanel, {});
    await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('.qs')).toBeTruthy());

    // Exactly the presets in the list — no fewer, no extras.
    const cards = container.querySelectorAll('.qs [data-testid^="preset-card-"]');
    expect(cards.length).toBe(PRESET_IDS.length);

    for (const id of PRESET_IDS) {
      const card = container.querySelector(`[data-testid="preset-card-${id}"]`) as HTMLElement;
      expect(card, `preset-card-${id} should exist`).toBeTruthy();
      const svg = card.querySelector('.qi svg') as unknown as SVGElement;
      expect(svg, `preset-card-${id} should have an icon <svg>`).toBeTruthy();
      expect(isPlaceholderDot(svg), `preset-card-${id} must not still be the placeholder dot`).toBe(false);
      expect(shapeTagsOf(svg), `preset-card-${id} icon shapes`).toEqual(EXPECTED_PRESET_SHAPE_TAGS[id]);
    }
  });

  it('New job modal "Start from" cards (data-testid="modal-preset-{id}") show every preset with its own real icon, not the old placeholder dot', async () => {
    const { getByText, container } = render(ScheduledPanel, {});
    await waitFor(() => expect(listScheduledJobsMock).toHaveBeenCalled());
    await openNewJob();

    const modal = container.querySelector('[data-testid="new-schedule-modal"]') as HTMLElement;
    expect(modal).toBeTruthy();

    const cards = within(modal).getAllByTestId(/^modal-preset-/);
    expect(cards.length).toBe(PRESET_IDS.length);

    for (const id of PRESET_IDS) {
      const card = within(modal).getByTestId(`modal-preset-${id}`) as HTMLElement;
      const svg = card.querySelector('.qi svg') as unknown as SVGElement;
      expect(svg, `modal-preset-${id} should have an icon <svg>`).toBeTruthy();
      expect(isPlaceholderDot(svg), `modal-preset-${id} must not still be the placeholder dot`).toBe(false);
      expect(shapeTagsOf(svg), `modal-preset-${id} icon shapes`).toEqual(EXPECTED_PRESET_SHAPE_TAGS[id]);
    }
  });
});
