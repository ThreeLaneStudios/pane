/**
 * folderTabFit: #910 (part of #799), spec `docs/spec/home-views.md` §42.4.
 *
 * Which folder tabs fit in the board's tab row, decided from measured boxes
 * (never from a guessed pixel number or a window width). The rest go under
 * "More". Same pattern as `composerFit.ts`: a pure function over measured
 * widths, and a Svelte action that reads the real boxes.
 */

export interface FolderTabFitInput {
  /** Widest (selected-weight) width of each tab. Index 0 is "All cards". */
  tabWidths: number[];
  /** Width of the More button, sized for the largest hidden count. */
  moreWidth: number;
  /** Width reserved after the last visible tab and More (0 when none). */
  trailingWidth: number;
  /** The row's gap between items. */
  gap: number;
  /** The row's content width. */
  available: number;
  /** Index into `tabWidths` of the selected tab (0 is All cards). */
  selectedIndex: number;
}

export interface FolderTabFit {
  /** Indices into `tabWidths`, in display order. */
  visible: number[];
  /** Indices of the tabs under More, in their original order. */
  hidden: number[];
}

/** Sub-pixel slack, as in `composerFit.ts`. */
const EPSILON = 0.5;

/**
 * Picks the tabs that fit, from measured widths. The same inputs always give
 * the same result (no oscillation). Everything fits: all visible, no More.
 * Otherwise More's width is reserved and the row is filled in order. "All
 * cards" (index 0) and the selected tab are always visible: a selected tab
 * that is not among the first to fit takes the last visible place and the
 * tabs it displaces go under More. `trailingWidth` is reserved after the last
 * visible tab and More. When even those two do not fit, they stay anyway (the
 * row cuts a long name with an ellipsis).
 */
export function pickVisibleFolderTabs(input: FolderTabFitInput): FolderTabFit {
  const { tabWidths, moreWidth, trailingWidth, gap, available } = input;
  const n = tabWidths.length;
  const range = (count: number) => Array.from({ length: count }, (_, i) => i);
  const selected = n === 0 ? 0 : Math.min(Math.max(Math.trunc(input.selectedIndex) || 0, 0), n - 1);

  const widthOf = (visible: number[]): number => {
    let w = 0;
    visible.forEach((tab, k) => { w += tabWidths[tab] + (k > 0 ? gap : 0); });
    if (visible.length < n) w += (visible.length > 0 ? gap : 0) + moreWidth;
    if (trailingWidth > 0) w += (visible.length > 0 || visible.length < n ? gap : 0) + trailingWidth;
    return w;
  };
  const fits = (visible: number[]) => widthOf(visible) <= available + EPSILON;
  const result = (visible: number[]): FolderTabFit => ({
    visible,
    hidden: range(n).filter(i => !visible.includes(i)),
  });

  const everything = range(n);
  if (n <= 1 || fits(everything)) return result(everything);

  // The first k tabs, plus the selected tab when it is not among them.
  const withSelected = (k: number) => (selected < k ? range(k) : [...range(k), selected]);

  for (let k = n - 1; k >= 1; k--) {
    const visible = withSelected(k);
    if (visible.length >= n) continue; // nothing hidden: the everything check already failed
    if (fits(visible)) return result(visible);
  }
  return result(withSelected(1));
}

export interface FolderTabFitParams {
  /** Changes when the names or counts change, so the row is measured again. */
  key: string;
  selectedIndex: number;
  onfit: (fit: FolderTabFit) => void;
}

/**
 * Reads the measuring row's real boxes. Returns null when the markup is not
 * there (the component is not rendered yet) or the row is not laid out.
 */
function readFitInput(container: HTMLElement, selectedIndex: number): FolderTabFitInput | null {
  const row = container.querySelector<HTMLElement>('[data-fit-row]');
  const measure = container.querySelector<HTMLElement>('[data-fit-measure]');
  if (!row || !measure) return null;
  // A row with no width is not laid out (display: none, or no layout engine):
  // there is nothing to measure, so the last fit stands.
  if (row.getBoundingClientRect().width <= 0) return null;
  const width = (el: Element | null) => (el ? el.getBoundingClientRect().width : 0);
  const style = getComputedStyle(row);
  const px = (v: string) => parseFloat(v) || 0;
  const tabWidths = Array.from(measure.querySelectorAll('[data-measure="tab"]')).map(width);
  return {
    tabWidths,
    moreWidth: width(measure.querySelector('[data-measure="more"]')),
    trailingWidth: width(measure.querySelector('[data-measure="trailing"]')),
    gap: px(style.columnGap),
    available:
      row.getBoundingClientRect().width
      - px(style.paddingLeft) - px(style.paddingRight)
      - px(style.borderLeftWidth) - px(style.borderRightWidth),
    selectedIndex,
  };
}

/**
 * Svelte action for the tab row's container. Reads the hidden measuring row
 * inside it (`[data-fit-measure]`: every tab at its widest weight, a More
 * button, an optional trailing item) and the real row (`[data-fit-row]`), and
 * reports the fit. Re-measures when the row resizes, when the measuring row's
 * content changes, when the params change, and when fonts finish loading.
 * The real row's own content is not observed, so applying a fit cannot
 * retrigger it.
 */
export function fitFolderTabs(container: HTMLElement, initial: FolderTabFitParams): {
  update: (params: FolderTabFitParams) => void;
  destroy: () => void;
} {
  let params = initial;
  let alive = true;
  const run = () => {
    if (!alive) return;
    const input = readFitInput(container, params.selectedIndex);
    if (input) params.onfit(pickVisibleFolderTabs(input));
  };
  run();

  const row = container.querySelector('[data-fit-row]');
  const measure = container.querySelector('[data-fit-measure]');
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
  if (row) ro?.observe(row);
  const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(run) : null;
  if (measure) mo?.observe(measure, { childList: true, subtree: true, characterData: true });
  try {
    void document.fonts?.ready?.then(run);
  } catch {
    /* no font API in this environment: the observers still cover it */
  }

  return {
    update(next) {
      params = next;
      run();
    },
    destroy() {
      alive = false;
      ro?.disconnect();
      mo?.disconnect();
    },
  };
}
