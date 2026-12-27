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
//   6. A page's note (#1304, the lesson list's "Lesson 3 of 12") is not drawn
// Project settings is never an icon and never folds, and Board never folds.
//
// With Back on the band (#1222) its words come first (Matt, Dec 23), then the buttons', in this order:
//   1. The steps above, until Back's whole words and the whole name fit.
//   2. Every step taken, the words are cut, down to their floor.
//   3. Back is its arrow alone, and the steps start again from full.
//   4. A note's folder leaves the band.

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
  /** Set only while Back is on the band. 'words' may still be cut, by what is left. */
  back?: 'words' | 'arrow';
  /** The note's folder and its slash are not drawn. */
  folderHidden?: true;
  /** The page's note is not drawn. */
  noteHidden?: true;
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
  /** The words a page adds at the right (#1304). `null` or absent when it has none. */
  note?: number | null;
  newSheet: ButtonWidths | null;
  newNote: ButtonWidths | null;
  /** Project settings: its two wordings. `null` when there is no project. */
  settings: { full: number; short: number } | null;
  /** The caret button New Sheet folds into. */
  caret: number;
  /** Back: with its whole words, with its words at their floor, and its arrow alone. `null` or absent when it is not there. */
  back?: { words: number; floor: number; arrow: number } | null;
  /** What the note's folder takes of `left`. */
  folder?: number;
}

type Step = 'settingsShort' | 'newSheetIcon' | 'boardIcon' | 'newNoteIcon' | 'newSheetMenu' | 'noteHidden';
const STEP_ORDER: readonly Step[] = ['settingsShort', 'newSheetIcon', 'boardIcon', 'newNoteIcon', 'newSheetMenu', 'noteHidden'];

function stepApplies(step: Step, boxes: BandBoxes): boolean {
  if (step === 'settingsShort') return boxes.settings !== null;
  if (step === 'boardIcon') return boxes.board !== null;
  if (step === 'newNoteIcon') return boxes.newNote !== null;
  if (step === 'noteHidden') return !!boxes.note;
  return boxes.newSheet !== null;
}

function layoutAfter(steps: readonly Step[]): BandLayout {
  const layout: BandLayout = { settings: 'full', newSheet: 'full', board: 'full', newNote: 'full', step: steps.length };
  for (const step of steps) {
    if (step === 'settingsShort') layout.settings = 'short';
    else if (step === 'newSheetIcon') layout.newSheet = 'icon';
    else if (step === 'boardIcon') layout.board = 'icon';
    else if (step === 'newNoteIcon') layout.newNote = 'icon';
    else if (step === 'newSheetMenu') layout.newSheet = 'menu';
    else layout.noteHidden = true;
  }
  return layout;
}

/** The width the buttons take in `layout`, gaps included. */
export function buttonsWidth(layout: BandLayout, boxes: BandBoxes): number {
  const widths: number[] = [];
  if (boxes.pageAction) widths.push(boxes.pageAction);
  if (boxes.note && !layout.noteHidden) widths.push(boxes.note);
  if (boxes.board) widths.push(boxes.board[layout.board]);
  if (boxes.newSheet) widths.push(layout.newSheet === 'menu' ? 0 : boxes.newSheet[layout.newSheet]);
  if (boxes.newNote) widths.push(boxes.newNote[layout.newNote]);
  if (boxes.newSheet && layout.newSheet === 'menu') widths.push(boxes.caret);
  if (boxes.settings !== null) widths.push(boxes.settings[layout.settings]);
  const present = widths.filter((w) => w > 0);
  return present.reduce((sum, w) => sum + w, 0) + Math.max(0, present.length - 1) * boxes.gap;
}

/** Every layout, from everything labelled to every step taken. */
function layouts(boxes: BandBoxes): BandLayout[] {
  const steps = STEP_ORDER.filter((s) => stepApplies(s, boxes));
  return Array.from({ length: steps.length + 1 }, (_, taken) => layoutAfter(steps.slice(0, taken)));
}

/**
 * The fewest steps that stop the name being cut, or every step when none does.
 * `available` is the band's content width.
 */
export function resolveBandLayout(available: number, boxes: BandBoxes): BandLayout {
  const all = layouts(boxes);
  const last = all[all.length - 1];
  const fits = (layout: BandLayout, before: number) => before + boxes.left + boxes.gap + buttonsWidth(layout, boxes) <= available;
  const { back } = boxes;
  if (!back) return all.find((l) => fits(l, 0)) ?? last;

  // Cut words take what is left, so the buttons are then as small as they get.
  const smallest = all.find((l) => buttonsWidth(l, boxes) <= buttonsWidth(last, boxes))!;
  const words = all.find((l) => fits(l, back.words + boxes.gap)) ?? (fits(smallest, back.floor + boxes.gap) ? smallest : undefined);
  if (words) return { ...words, back: 'words' };
  const arrow = all.find((l) => fits(l, back.arrow + boxes.gap));
  if (arrow) return { ...arrow, back: 'arrow' };
  return { ...last, back: 'arrow', ...(boxes.folder ? { folderHidden: true as const } : {}) };
}
