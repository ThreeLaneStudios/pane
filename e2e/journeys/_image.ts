// #470 PR 547: generalize "is this image actually loaded" for every
// journey, in the runner -- never an opt-in a journey has to ask for.
// Same posture as `_fill.ts`'s `universalFill` (§25.13 rule 14): a journey
// calls `isVisible` the same way regardless of what kind of element it
// targets, and the runner is the one place that knows a check on an <img>
// means something stricter than "laid out and not hidden."
//
// Diagnosed cause (PR #547 comment 7292455448, accepted, not re-derived
// here): step 8's old check was `isVisible('.message-attachments
// img.attachment-image')` and nothing else -- `is_visible` (the plugin's
// real socket command, `tauri-plugin-playwright`, not reimplemented here)
// answers "is this element in the DOM, laid out, non-zero-size, not
// `display:none`/`visibility:hidden`" -- true for a broken image too. A
// `<img>` whose `src` 404s, times out, or decodes a truncated/corrupt
// byte stream still occupies its real CSS box (the browser's own
// broken-image placeholder renders there) -- `isVisible` alone would pass
// on that exactly as readily as on a real, rendered photo. The one
// property that is ONLY ever set above zero once a browser has actually
// decoded real image bytes is `HTMLImageElement.naturalWidth` -- that's
// the signal this file adds, nowhere else.
//
// This module does NOT reimplement visibility (no `getComputedStyle`,
// no `offsetWidth` heuristic, nothing this repo's own "zero
// `getComputedStyle` added" constraint would trip) -- it takes the REAL
// `isVisible` result as given (a callback, so the caller still goes
// through the actual plugin command) and, only when that's already
// `true` AND the resolved element is an `<img>`, ANDs in one extra
// read: `naturalWidth > 0`. A non-`<img>` element's `isVisible` result
// is returned completely unchanged -- this is strictly additive, never a
// behavior change for every other `isVisible` call in this repo (every
// one of which targets a non-image element today; see the self-test for
// the full before/after proof).
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

/**
 * Generalized `isVisible`: the real plugin result, additionally gated on
 * `naturalWidth > 0` when (and only when) the resolved element is an
 * `<img>`. `resolveExpr` is the same JS expression shape `_fill.ts`/
 * `_frame.ts` already use (a `document.querySelector(...)` string or a
 * locator's own `_jsFind`), so this always re-resolves the exact same
 * element the `isVisible` call itself targeted, never a reimplementation
 * that could drift from it.
 */
export async function imageAwareIsVisible(
  realIsVisible: () => Promise<boolean>,
  page: EvaluatablePage,
  resolveExpr: string,
): Promise<boolean> {
  const visible = await realIsVisible();
  if (!visible) return false;
  // `null` means "not an <img> at all -- the extra rule doesn't apply."
  // A `number` (including `0`) means it IS an <img>, and the real
  // `naturalWidth`/`naturalHeight` the browser decoded are exactly those
  // numbers -- both read in this same `evaluate()` call (one extra,
  // free read; "the size" reads more naturally as both dimensions than
  // width alone).
  const decoded = await page.evaluate<{ naturalWidth: number; naturalHeight: number } | null>(`(() => {
    const el = ${resolveExpr};
    if (!el || el.tagName !== 'IMG') return null;
    return { naturalWidth: el.naturalWidth, naturalHeight: el.naturalHeight };
  })()`);
  if (decoded === null) return true;
  const result = decoded.naturalWidth > 0;
  // #470 seed hardening (Piece 3): every real image check fires this line,
  // pass or fail, with both dimensions -- so a CI log always shows the
  // check fired, instead of this function's pass/fail verdict staying a
  // pure boolean with no trace. Bracketed-tag style, matching this
  // suite's existing convention (`_runner.ts`'s `[journey failure
  // screenshot]`).
  console.log(
    `[imageAwareIsVisible] ${resolveExpr} naturalWidth=${decoded.naturalWidth} ` +
    `naturalHeight=${decoded.naturalHeight} -> ${result ? 'pass' : 'fail'}`,
  );
  return result;
}
