/**
 * SearchableSelect.test.ts — #3171 PR 2, C51/C57.
 *
 * SearchableSelect is the generic extraction of SearchableModelSelect's
 * core mechanics (search input, fixed-position dropdown, selection,
 * close-on-outside-click) — item-agnostic: callers supply `filterItem`/
 * `sortItems`/`renderItem`/`getDisplayText`. This file covers the generic
 * mechanics directly with a minimal `{id, label}` item shape (no model
 * concerns — those stay covered by SearchableModelSelect.test.ts, which
 * must keep passing unchanged against this component as its backing
 * implementation).
 */

import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import { createRawSnippet } from 'svelte';
import SearchableSelect from './SearchableSelect.svelte';

(globalThis.window as any).addEventListener = () => {};
(globalThis.window as any).removeEventListener = () => {};

const items = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Bravo' },
  { id: 'c', label: 'Charlie' },
];

function labelSnippet() {
  return createRawSnippet((item: () => { id: string; label: string }) => ({
    render: () => `<span class="item-label">${item().label}</span>`,
  }));
}

function byLabel(id: string) {
  return items.find((i) => i.id === id)?.label ?? '';
}

describe('SearchableSelect (generic core, #3171 PR 2)', () => {
  it('renders the placeholder and no value when nothing is selected', () => {
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        placeholder: 'Pick one...',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => [...list].sort((a, b) => a.label.localeCompare(b.label)),
        renderItem: labelSnippet(),
      },
    });

    const input = container.querySelector('.select-input-field') as HTMLInputElement;
    expect(input.placeholder).toBe('Pick one...');
    expect(input.value).toBe('');
  });

  it('uses getDisplayText to resolve the closed-state value for a selected id', () => {
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: 'b',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
      },
    });

    const input = container.querySelector('.select-input-field') as HTMLInputElement;
    expect(input.value).toBe('Bravo');
    expect(input.title).toBe('Bravo');
  });

  it('opens on focus and lists items sorted via the supplied sortItems', async () => {
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => [...list].sort((a, b) => b.label.localeCompare(a.label)), // reverse
        renderItem: labelSnippet(),
      },
    });

    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);

    const labels = Array.from(container.querySelectorAll('.item-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('filters items via the supplied filterItem predicate while searchText is non-empty', async () => {
    const filterItem = vi.fn((item: any, lower: string) => item.label.toLowerCase().includes(lower));
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem,
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
      },
    });

    const input = container.querySelector('.select-input-field') as HTMLInputElement;
    await fireEvent.focus(input);
    await fireEvent.input(input, { target: { value: 'bra' } });

    const labels = Array.from(container.querySelectorAll('.item-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Bravo']);
    expect(filterItem).toHaveBeenCalled();
  });

  it('clicking an item calls onSelect with its id and closes the dropdown', async () => {
    const onSelect = vi.fn();
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        onSelect,
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
      },
    });

    const input = container.querySelector('.select-input-field') as HTMLInputElement;
    await fireEvent.focus(input);

    const charlieBtn = Array.from(container.querySelectorAll('.dropdown-item')).find(
      (el) => el.textContent?.includes('Charlie')
    ) as HTMLButtonElement;
    await fireEvent.mouseDown(charlieBtn);

    expect(onSelect).toHaveBeenCalledWith('c');
    expect(container.querySelector('.dropdown-list')).toBeNull();
  });

  it('renders the selected item with the "selected" class', async () => {
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: 'b',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
      },
    });

    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);
    const items_ = Array.from(container.querySelectorAll('.dropdown-item'));
    const selected = items_.filter((el) => el.classList.contains('selected'));
    expect(selected.length).toBe(1);
    expect(selected[0].textContent).toContain('Bravo');
  });

  it('a footer snippet renders inside the dropdown and its closeDropdown callback closes it', async () => {
    const footerClick = vi.fn();
    const footer = createRawSnippet((close: () => () => void) => ({
      render: () => `<button type="button" class="footer-btn">Add new...</button>`,
      setup: (node: HTMLElement) => {
        node.addEventListener('mousedown', (e) => {
          e.preventDefault();
          footerClick();
          close()();
        });
      },
    }));

    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
        footer,
      },
    });

    const input = container.querySelector('.select-input-field') as HTMLInputElement;
    await fireEvent.focus(input);
    expect(container.querySelector('.footer-btn')).toBeTruthy();

    await fireEvent.mouseDown(container.querySelector('.footer-btn') as HTMLButtonElement);
    expect(footerClick).toHaveBeenCalled();
    expect(container.querySelector('.dropdown-list')).toBeNull();
  });

  it('with no searchText, filterItem is never called — the full (sorted) list renders unfiltered', async () => {
    const filterItem = vi.fn(() => false);
    const { container } = render(SearchableSelect, {
      props: {
        items,
        selectedId: '',
        onSelect: vi.fn(),
        getDisplayText: byLabel,
        filterItem,
        sortItems: (list: any[]) => list,
        renderItem: labelSnippet(),
      },
    });

    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);
    const labels = Array.from(container.querySelectorAll('.item-label')).map((el) => el.textContent);
    expect(labels).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(filterItem).not.toHaveBeenCalled();
  });
});

/**
 * #597: the floating dropdown mounts its rows synchronously on focus
 * but defers `dropdownTop`/`Left`/`Width` behind a double
 * `requestAnimationFrame` (see `handleFocus`/`updateDropdownPosition`
 * in the component). For that one-to-two-frame window the list is
 * genuinely painted at the wrong place/size — a real reader (and
 * `e2e/journeys/_frame.ts`'s `document.elementFromPoint` occlusion
 * probe, and `tauri-plugin-playwright`'s own `wait_for_selector`/
 * `is_visible` commands, which both gate on `getComputedStyle(el)
 * .visibility !== 'hidden'`) would not find a real, usable dropdown
 * there. The fix: `.dropdown-list` carries `visibility: hidden` until
 * `dropdownPositioned` flips `true` (set only after BOTH
 * `updateDropdownPosition()` calls have run), so the window where the
 * dropdown is mounted-but-not-yet-positioned is now also a window
 * where it is absent from hit-testing/painting, not merely
 * mismeasured.
 *
 * Non-vacuity (reverting the component change reddens this test,
 * documented in the PR description rather than committed, per
 * §25.13's own "show both directions" bar): with the `visibility`
 * binding removed and `dropdownPositioned` always effectively `true`
 * (or the binding deleted outright), the FIRST assertion below —
 * "hidden immediately after focus, before either rAF has run" — fails
 * immediately: the real component (pre-fix) never sets
 * `visibility: hidden` at all, so `list.style.visibility` reads `''`
 * (the unset default, which `getComputedStyle` resolves to `'visible'`
 * — exactly the state the occlusion probe and `tauri-plugin-
 * playwright`'s auto-wait both currently treat as "there", wrongly, on
 * the old code path), never `'hidden'`.
 */
describe('SearchableSelect floating dropdown stays hidden until positioned (#597)', () => {
  function nextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  // Not `@testing-library/dom`'s own `waitFor` -- this file's
  // `vitest-setup.ts` (shared, every test file) replaces `globalThis
  // .window` with a plain Tauri-mock object that has no `document`
  // property, and that library's `waitFor` resolves its default
  // container via `window.document`, so it throws
  // ("Expected container to be an Element...") in THIS suite
  // specifically, unrelated to anything this test is actually
  // asserting. A small self-contained poll sidesteps that entirely.
  async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) {
        throw new Error('waitUntil: timed out');
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function baseProps(extra: Record<string, unknown> = {}) {
    return {
      items,
      selectedId: '',
      onSelect: vi.fn(),
      getDisplayText: byLabel,
      filterItem: (item: any, lower: string) => item.label.toLowerCase().includes(lower),
      sortItems: (list: any[]) => list,
      renderItem: labelSnippet(),
      ...extra,
    };
  }

  it('is visibility:hidden immediately after focus, before either positioning rAF has run', async () => {
    const { container } = render(SearchableSelect, { props: baseProps() });

    // Deliberately NOT awaited past the synchronous focus dispatch —
    // this is the exact instant `handleFocus` has mounted the rows
    // (isOpen=true) but has not yet run either queued
    // `updateDropdownPosition()` call. The real race #597 describes.
    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);

    const list = container.querySelector('.dropdown-list') as HTMLElement;
    expect(list).toBeTruthy();
    // Rows exist in the DOM already (unchanged — this fix does not
    // defer mounting, only visibility of the already-mounted list).
    expect(container.querySelectorAll('.dropdown-item').length).toBe(items.length);
    expect(list.style.visibility).toBe('hidden');
  });

  it('becomes visibility:visible only after both positioning rAFs have run', async () => {
    const { container } = render(SearchableSelect, { props: baseProps() });

    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);
    const list = container.querySelector('.dropdown-list') as HTMLElement;
    expect(list.style.visibility).toBe('hidden');

    // Flush the double rAF the component itself schedules in
    // `handleFocus` (one real frame per queued callback — matching the
    // implementation's own nesting, not a fixed sleep).
    await nextFrame();
    await nextFrame();

    await waitUntil(() => list.style.visibility === 'visible');
    expect(list.style.visibility).toBe('visible');
  });

  it('re-focusing (another handleFocus call) goes hidden again before re-positioning', async () => {
    const { container } = render(SearchableSelect, { props: baseProps() });
    const input = container.querySelector('.select-input-field') as HTMLInputElement;

    await fireEvent.focus(input);
    await nextFrame();
    await nextFrame();
    const list = () => container.querySelector('.dropdown-list') as HTMLElement;
    await waitUntil(() => list().style.visibility === 'visible');

    // A second `focus` (handleBlur's own 200ms close-on-outside-click
    // timer is irrelevant here — this asserts what `handleFocus` itself
    // does on every call, independent of whether the previous open was
    // ever formally closed): hidden again until the new round of
    // positioning completes — never briefly showing the PREVIOUS open's
    // (potentially stale) coordinates.
    await fireEvent.focus(input);
    expect(list().style.visibility).toBe('hidden');

    await nextFrame();
    await nextFrame();
    await waitUntil(() => list().style.visibility === 'visible');
    expect(list().style.visibility).toBe('visible');
  });

  it('inline mode is unaffected — no visibility binding, dropdown is visible on focus with no rAF to wait for', async () => {
    const { container } = render(SearchableSelect, { props: baseProps({ inline: true }) });

    await fireEvent.focus(container.querySelector('.select-input-field') as HTMLInputElement);

    const list = container.querySelector('.dropdown-list-inline') as HTMLElement;
    expect(list).toBeTruthy();
    expect(list.style.visibility).toBe('');
  });
});
