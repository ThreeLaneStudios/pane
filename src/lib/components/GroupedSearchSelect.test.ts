/**
 * GroupedSearchSelect.test.ts: #913 and #914 (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The New session window's own behaviour is pinned by its unedited tests in
 * NewSessionSheet.test.ts. These cover only what the shared component adds:
 * disabled options, `alwaysOpen`, and the roles and keys the move list relies
 * on.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte/svelte5';
import GroupedSearchSelect, { type GroupedOptionGroup, type GroupedOption } from './GroupedSearchSelect.svelte';

afterEach(() => cleanup());

const GROUPS: GroupedOptionGroup[] = [
  {
    name: 'North',
    color: '#00aa00',
    options: [
      { id: 'n1', label: 'Alpha' },
      { id: 'n2', label: 'Bravo', disabled: true },
      { id: 'n3', label: 'Charlie' },
    ],
  },
  { name: 'South', color: null, options: [{ id: 's1', label: 'Delta' }] },
];

function mount(extra: Record<string, unknown> = {}) {
  const onChoose = vi.fn();
  const result = render(GroupedSearchSelect, {
    props: {
      groups: GROUPS,
      selectedId: null,
      onChoose,
      ariaLabel: 'Target',
      placeholder: 'Search targets',
      testId: 'gss-input',
      listTestId: 'gss-list',
      emptyText: (q: string) => `Nothing matches "${q}"`,
      ...extra,
    },
  });
  const input = () => result.container.querySelector<HTMLInputElement>('input[role="combobox"]');
  const list = () => result.container.querySelector<HTMLElement>('[role="listbox"]');
  const options = () => Array.from(result.container.querySelectorAll<HTMLElement>('[role="option"]'));
  const active = () => options().find((o) => o.classList.contains('ns-opt--active'));
  return { ...result, onChoose, input, list, options, active };
}

describe('GroupedSearchSelect (#913, #914)', () => {
  it('a disabled option is shown with aria-disabled, is skipped by ArrowUp and ArrowDown, and cannot be chosen by Enter or click', async () => {
    const m = mount({ alwaysOpen: true });
    const opts = m.options();
    expect(opts.map((o) => o.textContent?.trim())).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
    expect(opts[1].getAttribute('aria-disabled')).toBe('true');
    expect(opts[0].getAttribute('aria-disabled')).toBeNull();

    const input = m.input()!;
    expect(input).not.toBeNull();
    // Starts on the first enabled row.
    expect(m.active()?.textContent?.trim()).toBe('Alpha');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(m.active()?.textContent?.trim()).toBe('Charlie');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(m.active()?.textContent?.trim()).toBe('Delta');
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(m.active()?.textContent?.trim()).toBe('Alpha');

    // Click on the disabled row chooses nothing.
    await fireEvent.click(m.options()[1]);
    expect(m.onChoose).not.toHaveBeenCalled();
    // Enter chooses the active, enabled row.
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(m.onChoose).toHaveBeenCalledTimes(1);
    expect(m.onChoose).toHaveBeenCalledWith('n3');
  });

  it('Enter chooses nothing when every row is disabled', async () => {
    const allDisabled: GroupedOptionGroup[] = [{ name: 'Only', color: null, options: [{ id: 'x', label: 'Locked', disabled: true }] }];
    const m = mount({ alwaysOpen: true, groups: allDisabled });
    expect(m.options()).toHaveLength(1);
    await fireEvent.keyDown(m.input()!, { key: 'Enter' });
    await fireEvent.click(m.options()[0]);
    expect(m.onChoose).not.toHaveBeenCalled();
  });

  it('alwaysOpen renders the list at once with the field focused and no closed state, and Escape is not consumed (it reaches the host)', async () => {
    const m = mount({ alwaysOpen: true });
    expect(m.list()).not.toBeNull();
    expect(m.input()).not.toBeNull();
    expect(document.activeElement).toBe(m.input());
    expect(m.input()!.getAttribute('aria-expanded')).toBe('true');
    expect(m.container.querySelector('.ns-chev')).toBeNull();

    let hostSaw: KeyboardEvent | null = null;
    const host = (e: Event) => { hostSaw = e as KeyboardEvent; };
    document.addEventListener('keydown', host);
    try {
      await fireEvent.keyDown(m.input()!, { key: 'Escape' });
    } finally {
      document.removeEventListener('keydown', host);
    }
    expect(hostSaw).not.toBeNull();
    expect((hostSaw as unknown as KeyboardEvent).defaultPrevented).toBe(false);
    // And it did not close: there is no closed state.
    expect(m.list()).not.toBeNull();
  });

  it('without alwaysOpen the list is closed until the field is clicked, and Escape is consumed while it is open', async () => {
    const m = mount({ selectedLabel: 'Pick one' });
    expect(m.input()).not.toBeNull();
    expect(m.list()).toBeNull();
    expect(m.input()!.value).toBe('Pick one');
    await fireEvent.click(m.input()!);
    expect(m.list()).not.toBeNull();
    let hostSaw = false;
    const host = () => { hostSaw = true; };
    document.addEventListener('keydown', host);
    try {
      await fireEvent.keyDown(m.input()!, { key: 'Escape' });
    } finally {
      document.removeEventListener('keydown', host);
    }
    expect(hostSaw).toBe(false);
    expect(m.list()).toBeNull();
  });

  it('leading options render with no heading, and group headings render with role group', () => {
    const leading: GroupedOption[] = [{ id: 'home', label: 'Home' }];
    const m = mount({ alwaysOpen: true, leading });
    const options = m.options();
    expect(options.length).toBe(5);
    expect(options[0].textContent?.trim()).toBe('Home');
    // The leading row is not inside any group.
    expect(options[0].closest('[role="group"]')).toBeNull();
    const groups = Array.from(m.container.querySelectorAll<HTMLElement>('[role="group"]'));
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['North', 'South']);
    for (const g of groups) {
      expect(g.querySelector('.ns-opt-g')?.textContent?.trim()).toBe(g.getAttribute('aria-label'));
    }
    expect(options[1].closest('[role="group"]')?.getAttribute('aria-label')).toBe('North');
  });

  it('the active option follows the arrow keys and aria-activedescendant names it', async () => {
    const m = mount({ alwaysOpen: true, groups: [{ name: 'G', color: null, options: [
      { id: 'a', label: 'One' }, { id: 'b', label: 'Two' }, { id: 'c', label: 'Three' },
    ] }] });
    expect(m.input()).not.toBeNull();
    const input = m.input()!;
    const idOf = () => input.getAttribute('aria-activedescendant');
    expect(idOf()).toBe(m.options()[0].id);
    expect(m.options()[0].id).not.toBe('');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(idOf()).toBe(m.options()[1].id);
    expect(m.active()).toBe(m.options()[1]);
    // Clamped at the ends.
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(idOf()).toBe(m.options()[2].id);
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(idOf()).toBe(m.options()[1].id);
    expect(input.getAttribute('aria-controls')).toBe(m.list()!.id);
  });

  it("no match shows the caller's empty text and no option", () => {
    const m = mount({ alwaysOpen: true, groups: [], query: 'zzz' });
    expect(m.list()).not.toBeNull();
    expect(m.options()).toHaveLength(0);
    expect(m.list()!.textContent).toContain('Nothing matches "zzz"');
    expect(m.input()).not.toBeNull();
    expect(m.input()!.hasAttribute('aria-activedescendant')).toBe(false);
  });
});
