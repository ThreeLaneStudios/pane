/**
 * chatBandFit: #905 piece 905b, #1078, and #1215 (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The chat's band shrinks only when its content does not fit. The band is
 * measured, not guessed from a window or container width, so the words stay
 * spelled out whenever they fit and the rule holds for a long name, crew, or a
 * job visit.
 *
 * Levels, each applied only when the ones before it were not enough (the CSS
 * keys off `data-compact` on the band):
 *   0  nothing compacted. The session name takes its natural width, up to its cap.
 *   1  Crew and New session become icons.
 *   2  the session name may shorten with an ellipsis, down to its floor.
 *   3  the place's name may shorten too, down to its own floor.
 *   4  the place is its dot, and the session name leads in the place's type size.
 */

export const MAX_COMPACT_LEVEL = 4;

/** Rounding slack for sub-pixel layout. */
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
 * The row's items as they are laid out: its children, looking through any
 * `display: contents` wrapper (the session switcher uses one, so its parts
 * are the band's items), and skipping anything out of the flow (an absolutely
 * positioned list or error) or not rendered.
 */
function flowItems(parent: Element, out: Element[] = []): Element[] {
  for (const child of Array.from(parent.children)) {
    const style = getComputedStyle(child);
    if (style.display === 'none') continue;
    if (style.position === 'absolute' || style.position === 'fixed') continue;
    if (style.display === 'contents') { flowItems(child, out); continue; }
    out.push(child);
  }
  return out;
}

/** True when the box clips what is inside it (`overflow` other than visible). */
function clipsContent(style: CSSStyleDeclaration): boolean {
  const x = style.overflowX || style.overflow || 'visible';
  return !x.split(' ')[0].includes('visible');
}

/**
 * The furthest right edge among an item's rendered descendants. A part inside
 * an item can paint past the item's own box (the picker's
 * chevron past the trigger), so the items alone can say "fits" while the
 * screen does not. Skips what is not painted in the flow: `display: none`,
 * absolute or fixed positioning, and zero-size boxes. It does not look inside
 * a box that clips its own content (`overflow` other than visible), because
 * what it hides is not on the screen.
 */
function descendantRight(parent: Element, right: number): number {
  for (const child of Array.from(parent.children)) {
    const style = getComputedStyle(child);
    if (style.display === 'none') continue;
    if (style.position === 'absolute' || style.position === 'fixed') continue;
    if (style.display === 'contents') { right = descendantRight(child, right); continue; }
    const r = child.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    right = Math.max(right, r.right);
    if (!clipsContent(style)) right = descendantRight(child, right);
  }
  return right;
}

/**
 * How far the row's items, and what is inside them, reach past the row's left
 * edge, from the real rendered boxes (`getBoundingClientRect`). This is what
 * the user sees: an item or a part of one that sticks out of the row counts
 * however its own overflow is handled, so it cannot disagree with the screen
 * the way `scrollWidth` can (a flex item allowed to paint outside its box).
 */
function contentExtent(row: HTMLElement): number {
  const left = row.getBoundingClientRect().left;
  let right = left;
  for (const item of flowItems(row)) {
    const r = item.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    right = Math.max(right, r.right);
    right = descendantRight(item, right);
  }
  return right - left;
}

/**
 * Measures the row's content at each level, starting from level 0 every time (so a stale
 * deeper level never skews the result), stops at the first level that fits,
 * and leaves the row at the chosen level. Setting the attribute is followed by
 * a layout read, which forces the level to be applied before it is measured.
 * The row's own size does not depend on its level, so this does not feed back
 * into the observers.
 */
export function measureCompactionLevel(row: HTMLElement): number {
  // The content box: the band has side padding, and what sits in it does not fit.
  const cs = getComputedStyle(row);
  const available = row.getBoundingClientRect().width - (parseFloat(cs.paddingRight) || 0);
  const required: number[] = [];
  for (let level = 0; level <= MAX_COMPACT_LEVEL; level++) {
    row.dataset.compact = String(level);
    required.push(contentExtent(row));
    if (required[level] <= available + EPSILON) break;
  }
  const chosen = pickCompactionLevel(required, available);
  row.dataset.compact = String(chosen);
  return chosen;
}

/**
 * Svelte action for the chat's band. Re-measures when the band is resized and
 * when its content changes (a name, the crew, or the job tag), and
 * once more when fonts finish loading. The row's own attributes are not
 * observed, so setting the level cannot retrigger it.
 */
export function fitChatBand(row: HTMLElement): { destroy: () => void } {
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
