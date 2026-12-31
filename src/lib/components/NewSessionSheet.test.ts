/**
 * NewSessionSheet.test.ts — §36.17.4 (#3050 PR 10, Captain & Crew UI).
 *
 * Replaces AgentPickerPopover.svelte at both call sites (Ruling 1). Covers:
 *   - DEFAULT agent pre-selected as captain; Start enabled on open, disabled
 *     for the duration of a create (§503 round 2, item 2)
 *   - Captain-only vs. captain+crew vs. OpenClaw-captain crew-section swap
 *   - Writes crew_agent_ids exactly as chosen (0/1/2/4+ crew)
 *   - Footer summary text (works alone / + N crew / own crew)
 *   - Ruling 2: the DEFAULT CAPTAIN constant renders on the captain chip
 *   - Ruling 3: search narrows BOTH the captain list and the crew chips,
 *     no threshold
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, within } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import NewSessionSheet from './NewSessionSheet.svelte';
import type { Agent } from '$lib/types';
import { DEFAULT_CAPTAIN_LABEL } from '$lib/constants';

// vitest-setup.ts swaps `window` for a mock with no listener registry, so the
// sheet's <svelte:window onkeydown> would never fire. Hand the mock's listener
// calls to the real jsdom window, so a key that is not stopped on its way up
// reaches the sheet's window handler, as it does in the app (#906's Escape test).
const realWindow = document.defaultView as Window;
(globalThis.window as any).addEventListener = (...a: Parameters<Window['addEventListener']>) => realWindow.addEventListener(...a);
(globalThis.window as any).removeEventListener = (...a: Parameters<Window['removeEventListener']>) => realWindow.removeEventListener(...a);

function mkAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a1',
    name: 'Research',
    slug: 'research',
    role: 'sub',
    model: 'claude-sonnet-4-5',
    is_default: false,
    is_active: true,
    workspace_path: '/tmp/research',
    config_json: '{}',
    runtime_ref: null,
    runtime_type: 'anthropic',
    source: 'local',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NewSessionSheet — crew pick made captain (#704)', () => {
  it('making a crew agent the captain removes it from the crew count and the footer avatars', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Scout', is_default: true }), mkAgent({ id: 'a2', name: 'Juno' })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    const byName = (selector: string) =>
      Array.from(container.querySelectorAll(selector)).find((e) => e.textContent?.includes('Juno')) as HTMLButtonElement;

    await fireEvent.click(byName('.ns-cc'));
    expect(container.querySelector('.ns-cnt2')?.textContent?.trim()).toBe('1 selected');

    await fireEvent.click(byName('.ns-ag'));
    expect(container.querySelector('.ns-cnt2')?.textContent?.trim()).toBe('None');
    expect(container.querySelectorAll('.ns-cl .ns-av')).toHaveLength(1);
  });
});

describe('NewSessionSheet — captain pre-selection and Start', () => {
  it('pre-selects the DEFAULT agent as captain, not just the first agent', async () => {
    const agents = [
      mkAgent({ id: 'a1', name: 'Astro', is_default: false }),
      mkAgent({ id: 'a2', name: 'Valencia', is_default: true }),
    ];
    const onConfirm = vi.fn();
    const { container } = render(NewSessionSheet, { agents, onConfirm, onCancel: vi.fn() });

    const selectedRow = container.querySelector('.ns-ag--on');
    expect(selectedRow?.textContent).toContain('Valencia');
  });

  // Mutation: dropped the `?? agents[0]` fallback AND the `is_default` find,
  // replaced with a hardcoded `''`. Result: red — no row carries `.ns-ag--on`
  // at all, and `querySelector('.ns-ag--on')` returns null, failing the
  // assertion above immediately (not just a wrong-agent mismatch). Reverted.

  it('Start session has no disabled attribute on open — enabled until actually clicked', async () => {
    // §503 round 2: this used to be titled "...always enabled" and
    // asserted that forever, before the guard below existed. Still true
    // on open (nothing has been clicked yet) — see the next `describe`
    // block for what happens once it IS clicked.
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
    expect(startBtn.hasAttribute('disabled')).toBe(false);
  });

  it('Start session stays enabled (pre-click) even with zero crew selected and zero search text', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true }), mkAgent({ id: 'a2', name: 'Vanessa' })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    expect(startBtn.hasAttribute('disabled')).toBe(false);
  });
});

describe('NewSessionSheet — §503 round 2, item 2: Start disables itself for the duration of a create, guarding a double-fire', () => {
  it('disables itself once clicked, and does not call onConfirm a second time for a second click', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true })];
    const onConfirm = vi.fn();
    const { container } = render(NewSessionSheet, { agents, onConfirm, onCancel: vi.fn() });
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;

    await fireEvent.click(startBtn);
    await tick();
    // The `disabled` binding itself, proven after a real re-render — not
    // inferred from onConfirm's call count alone.
    expect(startBtn.disabled).toBe(true);
    expect(startBtn.hasAttribute('disabled')).toBe(true);

    // A second real click on the now-disabled button. jsdom (like a real
    // browser) never dispatches a click's listeners for a disabled form
    // control, so this alone would already prove the point — but
    // `handleStart`'s own `starting` guard (checked first, synchronously)
    // is what's actually being tested here, not DOM-level suppression.
    await fireEvent.click(startBtn);
    await tick();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("guards a synchronous double-fire even before any re-render settles (handleStart's own flag, not DOM-disabled timing)", async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true })];
    const onConfirm = vi.fn();
    const { container } = render(NewSessionSheet, { agents, onConfirm, onCancel: vi.fn() });
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;

    // No `tick()` between these two — back-to-back, the way two click
    // events landing in the same task would arrive, before Svelte's own
    // reactive update to the `disabled` attribute has necessarily run.
    await fireEvent.click(startBtn);
    await fireEvent.click(startBtn);
    await tick();

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('NewSessionSheet — OpenClaw captain swaps the crew section', () => {
  it('crew section is ABSENT from the DOM (not just hidden) when captain is OpenClaw, and the write payload carries an empty crew array', async () => {
    const ocAgent = mkAgent({ id: 'oc-1', name: 'Brit Freed', runtime_ref: 'oc-1', runtime_type: 'openclaw', is_default: true });
    const apiAgent = mkAgent({ id: 'a1', name: 'Vanessa' });
    const onConfirm = vi.fn();
    const { container } = render(NewSessionSheet, { agents: [ocAgent, apiAgent], onConfirm, onCancel: vi.fn() });

    // DOM-presence assertion, not visibility — a display:none crew section
    // would NOT be caught by a toBeVisible()-only check (Reed's scope
    // audit's own caution); querySelector returning null is what proves
    // the section is actually absent.
    expect(container.querySelector('[data-testid="ns-crew-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="ns-crew-section-oc"]')).not.toBeNull();

    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(startBtn);

    expect(onConfirm).toHaveBeenCalledWith('oc-1', [], 'workspace', '');
  });

  it('switching captain back to an API agent restores the crew section', async () => {
    const ocAgent = mkAgent({ id: 'oc-1', name: 'Brit Freed', runtime_ref: 'oc-1', runtime_type: 'openclaw', is_default: true });
    const apiAgent = mkAgent({ id: 'a1', name: 'Vanessa' });
    const { container } = render(NewSessionSheet, { agents: [ocAgent, apiAgent], onConfirm: vi.fn(), onCancel: vi.fn() });

    expect(container.querySelector('[data-testid="ns-crew-section"]')).toBeNull();

    const apiRow = Array.from(container.querySelectorAll('.ns-ag')).find(r => r.textContent?.includes('Vanessa')) as HTMLButtonElement;
    await fireEvent.click(apiRow);
    await tick();

    expect(container.querySelector('[data-testid="ns-crew-section"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ns-crew-section-oc"]')).toBeNull();
  });
});

describe('NewSessionSheet — writes crew_agent_ids exactly as chosen (0/1/2/4+)', () => {
  function setup(crewCount: number) {
    const captain = mkAgent({ id: 'cap-1', name: 'Astro', is_default: true });
    const crewAgents = Array.from({ length: crewCount }, (_, i) => mkAgent({ id: `c${i}`, name: `Crew${i}` }));
    const onConfirm = vi.fn();
    const { container } = render(NewSessionSheet, { agents: [captain, ...crewAgents], onConfirm, onCancel: vi.fn() });
    return { container, onConfirm, crewAgents };
  }

  it('0 crew selected: Start fires with an empty array', async () => {
    const { container, onConfirm } = setup(2);
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(startBtn);
    expect(onConfirm).toHaveBeenCalledWith('cap-1', [], 'workspace', '');
  });

  it('1 crew selected: Start fires with exactly that one id', async () => {
    const { container, onConfirm, crewAgents } = setup(1);
    const chip = Array.from(container.querySelectorAll('.ns-cc')).find(c => c.textContent?.includes(crewAgents[0].name)) as HTMLButtonElement;
    await fireEvent.click(chip);
    await tick();
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(startBtn);
    expect(onConfirm).toHaveBeenCalledWith('cap-1', ['c0'], 'workspace', '');
  });

  it('2 crew selected: Start fires with both ids', async () => {
    const { container, onConfirm, crewAgents } = setup(2);
    for (const a of crewAgents) {
      const chip = Array.from(container.querySelectorAll('.ns-cc')).find(c => c.textContent?.includes(a.name)) as HTMLButtonElement;
      await fireEvent.click(chip);
      await tick();
    }
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(startBtn);
    expect(onConfirm).toHaveBeenCalledWith('cap-1', ['c0', 'c1'], 'workspace', '');
  });

  it('4+ crew selected (selecting all 4): Start fires with all 4 ids — no silent drop past the 3-row visual cap', async () => {
    const { container, onConfirm, crewAgents } = setup(4);
    for (const a of crewAgents) {
      const chip = Array.from(container.querySelectorAll('.ns-cc')).find(c => c.textContent?.includes(a.name)) as HTMLButtonElement;
      await fireEvent.click(chip);
      await tick();
    }
    const startBtn = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(startBtn);
    expect(onConfirm).toHaveBeenCalledWith('cap-1', ['c0', 'c1', 'c2', 'c3'], 'workspace', '');
  });
});

describe('NewSessionSheet — footer summary (three exact strings, not a generic template)', () => {
  it('"Home · <Captain> · works alone" when crew is empty', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Home · Astro · works alone');
  });

  it('"<Captain> + N crew" when N crew selected', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true }), mkAgent({ id: 'c1', name: 'Vanessa' }), mkAgent({ id: 'c2', name: 'Vernon' })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    for (const name of ['Vanessa', 'Vernon']) {
      const chip = Array.from(container.querySelectorAll('.ns-cc')).find(c => c.textContent?.includes(name)) as HTMLButtonElement;
      await fireEvent.click(chip);
      await tick();
    }
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Home · Astro + 2 crew');
  });

  it('"<Captain> · own crew" for an OpenClaw captain', async () => {
    const agents = [mkAgent({ id: 'oc-1', name: 'Brit Freed', runtime_ref: 'oc-1', runtime_type: 'openclaw', is_default: true })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Home · Brit Freed · own crew');
  });

  // Mutation: replaced the three-branch footerText derivation with a
  // generic template `${name} + ${selectedCrew.size} crew` unconditionally.
  // Result: red — the "works alone" test above failed:
  //   expected 'Astro + 0 crew' to be 'Astro · works alone'
  // Reverted.
});

describe('NewSessionSheet — Ruling 2: DEFAULT CAPTAIN constant on the captain chip', () => {
  it('renders the DEFAULT_CAPTAIN_LABEL constant text next to the default agent, not a hardcoded "Default" string', async () => {
    const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true })];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    const dfltChip = container.querySelector('.ns-dflt');
    expect(dfltChip?.textContent).toBe(DEFAULT_CAPTAIN_LABEL);
    expect(DEFAULT_CAPTAIN_LABEL).toBe('DEFAULT CAPTAIN');
  });
});

describe('NewSessionSheet — Ruling 3: search narrows BOTH the captain list and the crew chips, no threshold', () => {
  it('typing narrows the captain list', async () => {
    const agents = [
      mkAgent({ id: 'a1', name: 'Astro', is_default: true }),
      mkAgent({ id: 'a2', name: 'Vanessa' }),
    ];
    const { container } = render(NewSessionSheet, { agents, onConfirm: vi.fn(), onCancel: vi.fn() });
    const search = container.querySelector('[data-testid="ns-search"]') as HTMLInputElement;
    await fireEvent.input(search, { target: { value: 'Van' } });
    await tick();

    const aglist = container.querySelector('.ns-aglist') as HTMLElement;
    expect(within(aglist).queryByText('Vanessa')).not.toBeNull();
    expect(within(aglist).queryByText('Astro')).toBeNull();
  });

  it('typing ALSO narrows the crew chip pool — no 12-agent threshold gating it', async () => {
    // Only 3 agents total (well under any "~12" prose number) — proves the
    // filter applies unconditionally, not only past some agent-count gate.
    const captain = mkAgent({ id: 'cap-1', name: 'Astro', is_default: true });
    const crew1 = mkAgent({ id: 'c1', name: 'Vanessa' });
    const crew2 = mkAgent({ id: 'c2', name: 'Vernon' });
    const { container } = render(NewSessionSheet, { agents: [captain, crew1, crew2], onConfirm: vi.fn(), onCancel: vi.fn() });

    const search = container.querySelector('[data-testid="ns-search"]') as HTMLInputElement;
    await fireEvent.input(search, { target: { value: 'Van' } });
    await tick();

    const ccs = container.querySelector('.ns-ccs') as HTMLElement;
    expect(within(ccs).queryByText('Vanessa')).not.toBeNull();
    expect(within(ccs).queryByText('Vernon')).toBeNull();
  });

  // Mutation: gated the crew-pool filter behind `if (agents.length > 12)`
  // (the "real threshold" reading Reed's scope audit flagged as one of two
  // plausible-but-untestable-without-asking interpretations — Matt's
  // Ruling 3 resolved it as "always filters, no threshold"). Result: red —
  // the second test above failed (Vernon still rendered in the 3-agent
  // fixture, since 3 < 12 never triggers the mutated gate). Reverted.
});

// ─── #906 (part of #799): Name field and the Project dropdown ──────────────

import type { Project, CategoryWithColor } from '$lib/types';

function mkProject(id: string, name: string, o: Partial<Project> = {}): Project {
  return { id, name, sort_order: 0, created_at: '', updated_at: '', category: null, ...o };
}
const PROJECTS: Project[] = [
  mkProject('p-web', 'Website', { category: 'Work' }),
  mkProject('p-api', 'Api', { category: 'Work' }),
  mkProject('p-jrnl', 'Journal', { category: 'Personal' }),
  mkProject('p-loose', 'Loose notes'),
  mkProject('p-folder', 'Some folder', { parent_id: 'p-web', category: 'Work' }),
  mkProject('p-sys', 'Pane System', { is_system: true }),
];
const CATEGORIES: CategoryWithColor[] = [
  { category: 'Work', color: '#aa0000' },
  { category: 'Personal', color: '#00aa00' },
];

function setupSheet(extra: Record<string, unknown> = {}) {
  const agents = [mkAgent({ id: 'a1', name: 'Astro', is_default: true }), mkAgent({ id: 'a2', name: 'Vanessa' })];
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const utils = render(NewSessionSheet, { agents, onConfirm, onCancel, projects: PROJECTS, categories: CATEGORIES, ...extra });
  const combo = utils.container.querySelector('[role="combobox"]') as HTMLInputElement;
  return { ...utils, onConfirm, onCancel, combo };
}
const optionTexts = (c: HTMLElement) => Array.from(c.querySelectorAll('[role="option"]')).map((o) => o.textContent?.trim());

describe('NewSessionSheet — Name field (#906)', () => {
  it('has an optional Name field above the project picker, and the picker above the Captain', () => {
    const { container, combo } = setupSheet();
    const name = container.querySelector('[data-testid="ns-name"]') as HTMLInputElement;
    expect(name).not.toBeNull();
    expect(container.textContent).toContain('Optional. You can rename it later.');
    const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(name, combo)).toBe(true);
    expect(after(combo, container.querySelector('[role="radiogroup"]')!)).toBe(true);
  });

  it('a blank or whitespace name sends an empty title', async () => {
    const { container, onConfirm } = setupSheet();
    await fireEvent.input(container.querySelector('[data-testid="ns-name"]')!, { target: { value: '   ' } });
    await fireEvent.click(container.querySelector('[data-testid="ns-start-btn"]')!);
    expect(onConfirm).toHaveBeenCalledWith('a1', [], 'workspace', '');
  });

  it('a typed name is sent trimmed', async () => {
    const { container, onConfirm } = setupSheet();
    await fireEvent.input(container.querySelector('[data-testid="ns-name"]')!, { target: { value: '  Week 50 plan  ' } });
    await fireEvent.click(container.querySelector('[data-testid="ns-start-btn"]')!);
    expect(onConfirm).toHaveBeenCalledWith('a1', [], 'workspace', 'Week 50 plan');
  });
});

describe('NewSessionSheet — Project dropdown (#906)', () => {
  it('#1215 New session opens on the current place', () => {
    const { combo, container, unmount } = setupSheet({ initialProjectId: 'p-web' });
    expect(combo.value).toBe('Website');
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Website · Astro · works alone');
    unmount();
    // A place the list does not offer (one just deleted) falls back to Home, in the field and in what is sent.
    const gone = setupSheet({ initialProjectId: 'p-deleted' });
    expect(gone.combo.value).toBe('Home');
    gone.container.querySelector<HTMLElement>('[data-testid="ns-start-btn"]')!.click();
    expect(gone.onConfirm).toHaveBeenCalledWith('a1', [], 'workspace', '');
  });

  it('opens on Home when no place is given, with a combobox that has the right roles', () => {
    const { combo, container } = setupSheet();
    expect(combo.getAttribute('role')).toBe('combobox');
    expect(combo.getAttribute('aria-expanded')).toBe('false');
    expect(combo.value).toBe('Home');
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Home · Astro · works alone');
  });

  it('lists Home first, then categories A to Z with Other last, and leaves out folders and system projects', async () => {
    const { combo, container } = setupSheet();
    await fireEvent.focus(combo);
    await fireEvent.click(combo);
    expect(combo.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    expect(combo.getAttribute('aria-controls')).toBe(container.querySelector('[role="listbox"]')!.id);
    expect(optionTexts(container)).toEqual(['Home', 'Journal', 'Api', 'Website', 'Loose notes']);
    const groups = Array.from(container.querySelectorAll('[role="group"]')).map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(['Personal', 'Work', 'Other']);
  });

  it('typing narrows the list; a no-match search says so and shows no option', async () => {
    const { combo, container } = setupSheet();
    await fireEvent.click(combo);
    await fireEvent.input(combo, { target: { value: 'jou' } });
    expect(optionTexts(container)).toEqual(['Journal']);
    await fireEvent.input(combo, { target: { value: 'zzz' } });
    expect(optionTexts(container)).toEqual([]);
    expect(container.textContent).toContain('No project matches "zzz"');
  });

  it('ArrowDown, ArrowDown, Enter picks the second option, closes the list, and updates the footer', async () => {
    const { combo, container, onCancel } = setupSheet();
    // The first ArrowDown opens the list on the selected option (Home); the second moves to the second.
    await fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(combo.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(combo.getAttribute('aria-activedescendant')).toBe(container.querySelectorAll('[role="option"]')[1].id);
    await fireEvent.keyDown(combo, { key: 'Enter' });
    expect(combo.getAttribute('aria-expanded')).toBe('false');
    expect(combo.value).toBe('Journal');
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Journal · Astro · works alone');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('ArrowUp at the top stays on the first option; ArrowDown at the end stays on the last', async () => {
    const { combo, container } = setupSheet();
    await fireEvent.click(combo);
    const opts = () => Array.from(container.querySelectorAll('[role="option"]'));
    await fireEvent.keyDown(combo, { key: 'ArrowUp' });
    expect(combo.getAttribute('aria-activedescendant')).toBe(opts()[0].id);
    for (let i = 0; i < 10; i++) await fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(combo.getAttribute('aria-activedescendant')).toBe(opts()[opts().length - 1].id);
  });

  it('Escape with the list open closes only the list; a second Escape closes the window', async () => {
    const { combo, onCancel } = setupSheet();
    await fireEvent.click(combo);
    await fireEvent.keyDown(combo, { key: 'Escape' });
    expect(combo.getAttribute('aria-expanded')).toBe('false');
    expect(onCancel).not.toHaveBeenCalled();
    await fireEvent.keyDown(combo, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Escape on the Name field closes the window at once (no list to close)', async () => {
    const { container, onCancel } = setupSheet();
    await fireEvent.keyDown(container.querySelector('[data-testid="ns-name"]')!, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('reopening the list shows the picked project selected', async () => {
    const { combo, container } = setupSheet();
    await fireEvent.click(combo);
    await fireEvent.click(Array.from(container.querySelectorAll('[role="option"]')).find((o) => o.textContent?.includes('Website'))!);
    await fireEvent.click(combo);
    const selected = Array.from(container.querySelectorAll('[role="option"][aria-selected="true"]'));
    expect(selected.map((o) => o.textContent?.trim())).toEqual(['Website']);
  });

  it('clicking an option picks it, and Start sends that project with the title and crew', async () => {
    const { combo, container, onConfirm } = setupSheet();
    await fireEvent.click(combo);
    const web = Array.from(container.querySelectorAll('[role="option"]')).find((o) => o.textContent?.includes('Website'))!;
    await fireEvent.click(web);
    expect(combo.getAttribute('aria-expanded')).toBe('false');
    expect(combo.value).toBe('Website');
    const chip = Array.from(container.querySelectorAll('.ns-cc')).find((c) => c.textContent?.includes('Vanessa')) as HTMLElement;
    await fireEvent.click(chip);
    await fireEvent.input(container.querySelector('[data-testid="ns-name"]')!, { target: { value: 'Launch' } });
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Website · Astro + 1 crew');
    await fireEvent.click(container.querySelector('[data-testid="ns-start-btn"]')!);
    expect(onConfirm).toHaveBeenCalledWith('a1', ['a2'], 'p-web', 'Launch');
  });

  it('an OpenClaw captain keeps the group first in the own-crew footer', async () => {
    const oc = mkAgent({ id: 'oc', name: 'Gateway', runtime_type: 'openclaw', is_default: true });
    const { container, combo } = (() => {
      const r = render(NewSessionSheet, { agents: [oc], onConfirm: vi.fn(), onCancel: vi.fn(), projects: PROJECTS, categories: CATEGORIES });
      return { ...r, combo: r.container.querySelector('[role="combobox"]') as HTMLInputElement };
    })();
    await fireEvent.click(combo);
    await fireEvent.click(Array.from(container.querySelectorAll('[role="option"]')).find((o) => o.textContent?.includes('Api'))!);
    expect(container.querySelector('[data-testid="ns-footer-text"]')?.textContent).toBe('Api · Gateway · own crew');
  });

  it('with no projects the dropdown still offers Home and Start sends workspace', async () => {
    const { container, combo, onConfirm } = setupSheet({ projects: [], categories: [] });
    await fireEvent.click(combo);
    expect(optionTexts(container)).toEqual(['Home']);
    await fireEvent.click(container.querySelector('[data-testid="ns-start-btn"]')!);
    expect(onConfirm).toHaveBeenCalledWith('a1', [], 'workspace', '');
  });

  it('the window shows no project label under its title any more', () => {
    const { container } = setupSheet();
    expect(container.querySelector('.ns-h small')).toBeNull();
  });

  it('the Start double-fire guard still holds with the new fields', async () => {
    const { container, onConfirm } = setupSheet();
    const start = container.querySelector('[data-testid="ns-start-btn"]') as HTMLButtonElement;
    await fireEvent.click(start);
    await fireEvent.click(start);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
