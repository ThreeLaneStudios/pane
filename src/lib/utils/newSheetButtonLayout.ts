// #2339 PR 15c, replaced by #1139 PR 2 (part of #799): how the Desk's header
// band steps its buttons down when it is too narrow.
//
// Pure and DOM-free (same convention as sheetResize.ts / sheetView.ts /
// sheetCellRender.ts). There is no width in this file. The band measures its own
// boxes (its room, the left side's natural width, and each button's labelled and
// icon-only width, from a hidden measuring row) and hands the numbers here, the
// same method the folder tabs use (`pickVisibleFolderTabs`, spec §42.4: "never
// from a window width").
//
// The rule. The project name gives way first (the band cuts it with an
// ellipsis). While the name is being cut, the buttons step down, one step at a
// time, until it is not cut or no step is left (Matt's Dec 19 ruling, #1139):
//   1. "Project settings" becomes "Settings" (still words, never an icon)
//   2. New Sheet to its icon
//   3. Board to its icon
//   4. New Note to its icon
//   5. New Sheet folds into a caret menu beside New Note
// Project settings is never an icon and never folds, and Board never folds.

export type ButtonForm = 'full' | 'icon';

/** What a button is drawn as. New Sheet alone can fold into the caret menu. */
export interface BandLayout {
  /** 'full' reads "Project settings", 'short' reads "Settings". */
  settings: 'full' | 'short';
  newSheet: ButtonForm | 'menu';
  board: ButtonForm;
  newNote: ButtonForm;
  /** How many steps were taken (0 is everything labelled). */
  step: number;
}

export interface ButtonWidths {
  /** Width with its label. */
  full: number;
  /** Width as its icon alone. */
  icon: number;
}

/** Measured widths in pixels. A button that is not on the page is `null`. */
export interface BandBoxes {
  /** The left side (dot, project name, folder) at its natural, uncut width. */
  left: number;
  /** The space between the left side and the buttons, and between buttons. */
  gap: number;
  board: ButtonWidths | null;
  /** The page's own action (New Project, Empty Trash), which never steps down. `null` when there is none. */
  pageAction?: number | null;
  newSheet: ButtonWidths | null;
  newNote: ButtonWidths | null;
  /** Project settings: its two wordings. `null` when there is no project. */
  settings: { full: number; short: number } | null;
  /** The caret button New Sheet folds into. */
  caret: number;
}

type Step = 'settingsShort' | 'newSheetIcon' | 'boardIcon' | 'newNoteIcon' | 'newSheetMenu';
const STEP_ORDER: readonly Step[] = ['settingsShort', 'newSheetIcon', 'boardIcon', 'newNoteIcon', 'newSheetMenu'];

function stepApplies(step: Step, boxes: BandBoxes): boolean {
  if (step === 'settingsShort') return boxes.settings !== null;
  if (step === 'boardIcon') return boxes.board !== null;
  if (step === 'newNoteIcon') return boxes.newNote !== null;
  return boxes.newSheet !== null;
}

function layoutAfter(steps: readonly Step[]): BandLayout {
  const layout: BandLayout = { settings: 'full', newSheet: 'full', board: 'full', newNote: 'full', step: steps.length };
  for (const step of steps) {
    if (step === 'settingsShort') layout.settings = 'short';
    else if (step === 'newSheetIcon') layout.newSheet = 'icon';
    else if (step === 'boardIcon') layout.board = 'icon';
    else if (step === 'newNoteIcon') layout.newNote = 'icon';
    else layout.newSheet = 'menu';
  }
  return layout;
}

/** The width the buttons take in `layout`, gaps included. */
export function buttonsWidth(layout: BandLayout, boxes: BandBoxes): number {
  const widths: number[] = [];
  if (boxes.pageAction) widths.push(boxes.pageAction);
  if (boxes.board) widths.push(boxes.board[layout.board]);
  if (boxes.newSheet) widths.push(layout.newSheet === 'menu' ? 0 : boxes.newSheet[layout.newSheet]);
  if (boxes.newNote) widths.push(boxes.newNote[layout.newNote]);
  if (boxes.newSheet && layout.newSheet === 'menu') widths.push(boxes.caret);
  if (boxes.settings !== null) widths.push(boxes.settings[layout.settings]);
  const present = widths.filter((w) => w > 0);
  return present.reduce((sum, w) => sum + w, 0) + Math.max(0, present.length - 1) * boxes.gap;
}

/**
 * The fewest steps that stop the name being cut, or every step when none does.
 * `available` is the band's content width.
 */
export function resolveBandLayout(available: number, boxes: BandBoxes): BandLayout {
  const steps = STEP_ORDER.filter((s) => stepApplies(s, boxes));
  let layout = layoutAfter([]);
  for (let taken = 0; taken <= steps.length; taken++) {
    layout = layoutAfter(steps.slice(0, taken));
    const needed = boxes.left + boxes.gap + buttonsWidth(layout, boxes);
    if (needed <= available) return layout;
  }
  return layout;
}
