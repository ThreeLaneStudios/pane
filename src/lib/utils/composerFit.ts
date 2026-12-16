/**
 * composerFit: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The composer's bottom row shrinks only when its content does not fit. The
 * row is measured, not guessed from a window or container width, so the words
 * stay spelled out whenever they fit and the rule holds for a long session
 * name, a crew chip, or a job cue.
 *
 * Levels, each applied only when the ones before it were not enough (the CSS
 * keys off `data-compact` on the row):
 *   0  nothing compacted. The session label already shortens with an ellipsis
 *      down to its own minimum (plain flex shrink), so this level covers step 1.
 *   1  "+ New session" becomes "+".
 *   2  the crew chip compacts, the job cue and the captain ring hide.
 *   3  Send and Stop show the icon only.
 *   4  the switcher trigger's minimum width and padding tighten.
 */

export const MAX_COMPACT_LEVEL = 4;

/** Rounding slack: scrollWidth and clientWidth are integers. */
const EPSILON = 0.5;

/**
 * `required[i]` is the row's content width at level i. Returns the first level
 * whose content fits `available`, or the last measured level when none does.
 * It depends only on its inputs, so the same measurement always gives the same
 * level (no oscillation).
 */
export function pickCompactionLevel(required: number[], available: number): number {
  for (let i = 0; i < required.length; i++) {
    if (required[i] <= available + EPSILON) return i;
  }
  return Math.max(required.length - 1, 0);
}

/**
 * Measures the row at each level, starting from level 0 every time (so a stale
 * deeper level never skews the result), stops at the first level that fits,
 * and leaves the row at the chosen level. All the reads happen before paint.
 * The row's own size does not depend on its level, so this does not feed back
 * into the observers.
 */
export function measureCompactionLevel(row: HTMLElement): number {
  const available = row.clientWidth;
  const required: number[] = [];
  for (let level = 0; level <= MAX_COMPACT_LEVEL; level++) {
    row.dataset.compact = String(level);
    // scrollWidth is the content's extent, and never less than clientWidth.
    required.push(row.scrollWidth);
    if (required[level] <= available + EPSILON) break;
  }
  const chosen = pickCompactionLevel(required, available);
  row.dataset.compact = String(chosen);
  return chosen;
}

/**
 * Svelte action for the composer row. Re-measures when the row is resized and
 * when its content changes (the label, the crew chip, or the job cue), and
 * once more when fonts finish loading. The row's own attributes are not
 * observed, so setting the level cannot retrigger it.
 */
export function fitComposerRow(row: HTMLElement): { destroy: () => void } {
  const run = () => { measureCompactionLevel(row); };
  run();

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
  ro?.observe(row);
  const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(run) : null;
  mo?.observe(row, { childList: true, subtree: true, characterData: true });

  let alive = true;
  try {
    void document.fonts?.ready?.then(() => { if (alive) run(); });
  } catch {
    /* no font API in this environment: the observers still cover it */
  }

  return {
    destroy() {
      alive = false;
      ro?.disconnect();
      mo?.disconnect();
    },
  };
}
