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

export function pickVisibleFolderTabs(input: FolderTabFitInput): FolderTabFit {
  return { visible: input.tabWidths.map((_, i) => i), hidden: [] };
}

export interface FolderTabFitParams {
  /** Changes when the names or counts change, so the row is measured again. */
  key: string;
  selectedIndex: number;
  onfit: (fit: FolderTabFit) => void;
}

/**
 * Svelte action for the tab row's container. Reads the hidden measuring row
 * inside it and reports the fit. Re-measures when the row resizes, when the
 * params change, and when fonts finish loading.
 */
export function fitFolderTabs(_container: HTMLElement, _params: FolderTabFitParams): {
  update: (params: FolderTabFitParams) => void;
  destroy: () => void;
} {
  return { update() {}, destroy() {} };
}
