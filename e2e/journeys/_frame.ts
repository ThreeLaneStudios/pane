// #470 Part 2 round 2 (§25.13 rules 11/12, rewritten this round): the
// runner derives every step's screenshot frame from the real elements
// that step's `action` clicked, filled, focused, or waited for, and
// every element its `check` asserted present -- no step names a crop any
// more (see `_runner.ts`'s `JourneyStep` -- the `crop` field is gone).
// This file is the mechanics: instrument the `TauriPage` handed to a
// step's `action`/`check` so every call that resolves to a real element
// records a fresh, re-measurable handle; union those real boxes; climb
// outward to the smallest recognized boundary that contains the union;
// pad; and hard-fail if the frame that measurement just produced does
// not actually contain every one of those elements once re-measured.
//
// Reed's scope note (comment 7241730996, §1-4) is the design this file
// implements -- instrumenting the real `tauriPage` proxy, rather than a
// hand-maintained `elements: string[]` list next to `action`/`check`,
// because a second list can drift from what the closures actually touch
// the same way the old selector/`minBytes` mismatches drifted. This file
// requires zero changes to any journey's `action`/`check` signatures.
//
// #470 Part 2 round 3 (PR 485 round 3, Matt's ruling on comment
// 7242458419 + the diagnosis it accepted,
// docs/audits/2026-11-28-diagnosis-485-steps-2-5.md): round 2's method
// unioned the bounding box of every touched element unconditionally. It
// never asked whether that element is the thing actually PAINTED at its
// own location when the screenshot is taken -- only whether
// `getBoundingClientRect()` returns a real, non-zero box. An element can
// be real, laid out, non-zero-size, and STILL invisible to a reader
// because something else (a dialog, a backdrop) is stacked on top of it
// at that exact point. Steps 'choose-provider' and 'agent-created' each
// touch exactly one such element -- the "+ New agent" button stays
// mounted behind the dialog it opened; the Settings agents-list re-
// renders a "Research Agent" row behind the dialog once the agent
// exists -- and round 2's union spans from that buried element all the
// way to the dialog, forcing the climb out to `.main-content`.
//
// Round 3's fix, Matt's one general rule, two halves, defined ONCE here
// (`measureTouched` below) and used at every site that measures a
// touched element -- union-building, the hard containment re-check, AND
// a check's own pass/fail -- so there is exactly one definition of
// "covered", never a per-step or per-journey one:
//
//   Half 1 (ACTION elements): an element the action touched that is
//   gone, zero-size, OR covered by another layer at its own centre
//   point is DROPPED -- excluded from the union, and excluded again, by
//   the identical test, from the hard gate's re-check. Filtering only at
//   union time and then re-checking containment against the unfiltered
//   set would turn a correctly-dropped element into a false hard
//   failure (Reed's scope note on this exact risk) -- so the same
//   predicate runs at both sites, not two different ones that happen to
//   agree today.
//
//   Half 2 (CHECK elements): an element a `check` touched that is real,
//   non-zero-size, but covered by another layer is NOT dropped -- the
//   run FAILS, loudly, naming the step and the element, because a check
//   resolving to something a reader cannot see is an authoring bug, not
//   routine occlusion. A check asserting ABSENCE is unaffected by this:
//   an element that is gone or zero-size never reaches the "real,
//   covered" branch at all (same "nothing here" shape the null-box drop
//   already gave a negative `isVisible()` check) -- nothing about the
//   assertion's direction (`toBe(true)`/`toBe(false)`) is inspected here,
//   only whether a REAL box exists and is covered.
//
// Known limit (Reed's scope note, carried into §25.13 below): this is a
// PAINT-ORDER test (is something else stacked on top at the centre
// point), not a CLIPPING test. An element clipped out of view by its own
// scrolling ancestor's `overflow: hidden` has a real, non-zero
// `getBoundingClientRect()` and nothing else is painted over its centre
// point, so this test does not catch it. Not exercised by this journey's
// six steps (nothing here scrolls); flagged, not solved, here and in the
// spec. #925 amendment 5: `measureTouched` now measures only the part of
// an element its clipping ancestors and the window leave visible, and
// reads "covered" at that part's centre (see its own comment).
import type { TauriPage } from '@srsholmes/tauri-playwright';
// #585 PR 2 of 4: `.ts` extensions added to these two relative imports --
// a behavior-preserving fix, not a mechanism change. Playwright's and
// Vitest's own bundler-based resolvers (the only two callers of this
// file before this PR) accept either form; Node's own native ESM loader
// (the one `pane-driver`'s `cli.ts` runs under -- plain `node file.ts`,
// the same invocation `e2e/docs-template/compare-images.ts` already
// uses) requires the extension on a relative specifier and throws
// `ERR_MODULE_NOT_FOUND` without it. Making this file importable from a
// plain-`node` entry point is what let `pane-driver` reuse
// `withTouchedElementRecording` here instead of a second selector-
// resolution implementation -- see `e2e/pane-driver/_driver.ts`'s own
// header.
import { universalFill } from './_fill.ts';
import { imageAwareIsVisible } from './_image.ts';

export type Rect = { x: number; y: number; width: number; height: number };

/** What `measureTouched` (the one shared "covered" definition, below)
 * returns for a single touched element at the instant it's called. */
export type TouchedMeasurement = {
  box: Rect | null;
  /**
   * Covered AT THE ELEMENT'S OWN CENTRE POINT, computed once in
   * `measureTouched` below -- the definition §25.13 rules 11/12 now
   * name explicitly. `false` whenever `box` is `null` (nothing to be
   * covered); otherwise: `document.elementFromPoint` at the box's centre
   * resolves to something that is neither the element itself nor one of
   * its own descendants (an icon/text node painted inside it counts as
   * "this element", a dialog/backdrop stacked on top of it does not).
   */
  covered: boolean;
};

export type TouchedElement = {
  /**
   * Human-readable only -- used in the hard-gate/check-failure error
   * messages below, never in the geometry. The CSS selector for a plain
   * `TauriPage` call, or a `TauriLocator`'s own `.selector` descriptor
   * (set even for JS-resolved locators like `getByText` -- see that
   * method's `jsSelector` placeholder in `@srsholmes/tauri-playwright`'s
   * `TauriPage.getByText`), so a `getByText(...)` touch still names
   * something a human can grep for when this fires.
   */
  label: string;
  /**
   * Which phase of the step touched this element -- set once, at proxy-
   * creation time, by which recording wrapper (`_runner.ts` makes one
   * per phase) made the call. This is what lets the same measurement
   * (`measure` below) be treated two different ways: dropped silently
   * for `action`, failed loudly for `check` (Matt's ruling, both halves
   * above).
   */
  kind: 'action' | 'check';
  /**
   * Re-measures this element's REAL, current box AND whether it's
   * covered -- never a value cached from when `action`/`check` first
   * touched it, and always both numbers from the SAME instant (one
   * round trip into the webview), so "is this box real" and "is it
   * covered" can never disagree about when they were taken. This is
   * what makes "re-measure, don't trust the selection step's own math"
   * (Reed's scope note §4) true by construction: an element that left
   * the DOM after the step touched it (e.g. a dialog button that just
   * closed the dialog) naturally resolves to a `null` box here and is
   * dropped from both the union and the hard gate below -- the exact
   * same "nothing to contain" treatment a `check` asserting an element
   * is NOT visible already gets, with no special-casing for either.
   */
  measure: () => Promise<TouchedMeasurement>;
};

/**
 * THE shared "is this element the thing actually painted at its own
 * location right now" test -- §25.13 rules 11/12's single definition of
 * "covered", called from every site in this file that measures a
 * touched element (union-building's first pass, the hard gate's second
 * pass, and a check's own pass/fail), never re-implemented per call
 * site. `resolveExpr` is a JS expression (evaluated inside the webview)
 * that yields the real element or `null` -- `document.querySelector(...)`
 * for a plain CSS-selector touch, or the locator's own `_jsFind`
 * expression for a JS-resolved one (e.g. `getByText`) -- so this always
 * re-resolves the SAME element the touch itself used, never a
 * reimplementation that could drift from it.
 */
async function measureTouched(
  pageLike: { evaluate: <T>(script: string) => Promise<T> },
  resolveExpr: string,
): Promise<TouchedMeasurement> {
  try {
    // #925 amendment 5: the box is the part a reader can SEE. Starting from the element's own
    // box, each ancestor in its containing-block chain whose overflow clips an axis (hidden,
    // scroll, auto, or clip) cuts that axis to its border box (a safe over-estimate by the
    // border and scrollbar). The chain: after a `position: fixed` box nothing above it clips
    // (only the window does); after a `position: absolute` box, static ancestors are skipped
    // until the first positioned one. The walk stops below `<body>`: the root's and body's
    // overflow clip the window, which the window clip below already does. Then the box is cut
    // to the window (the root's client size). Nothing left gives no box, so the element is
    // dropped exactly as a gone one is. `covered` is read at the centre of the visible box,
    // since the raw centre may be scrolled away. Known limit: an ancestor with a `transform`
    // (or `filter`, or `contain`) is a containing block for fixed descendants; that is not
    // modelled, so such a fixed descendant is clipped only by the window.
    const result = await pageLike.evaluate<TouchedMeasurement | null>(`(() => {
      const el = ${resolveExpr};
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { box: null, covered: false };
      const clips = (v) => v === 'hidden' || v === 'scroll' || v === 'auto' || v === 'clip';
      let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
      let pos = getComputedStyle(el).position || 'static';
      for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement && pos !== 'fixed'; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const aPos = cs.position || 'static';
        if (pos === 'absolute' && aPos === 'static') continue;
        const b = a.getBoundingClientRect();
        if (clips(cs.overflowX)) { x0 = Math.max(x0, b.left); x1 = Math.min(x1, b.right); }
        if (clips(cs.overflowY)) { y0 = Math.max(y0, b.top); y1 = Math.min(y1, b.bottom); }
        pos = aPos;
      }
      const root = document.documentElement;
      x0 = Math.max(x0, 0); y0 = Math.max(y0, 0);
      x1 = Math.min(x1, root.clientWidth); y1 = Math.min(y1, root.clientHeight);
      if (x1 - x0 <= 0 || y1 - y0 <= 0) return { box: null, covered: false };
      const top = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
      const covered = !(top === el || (top && el.contains(top)));
      return { box: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, covered };
    })()`);
    return result ?? { box: null, covered: false };
  } catch {
    return { box: null, covered: false };
  }
}

// The element-resolving methods Reed's scope note names explicitly (§1):
// "click, fill, focus, dispatchEvent, waitForSelector, isVisible,
// inputValue, and the getByText/getByPlaceholder/getByTitle(...) locator
// chains". `waitFor` is `TauriLocator`'s equivalent of `waitForSelector`
// (used by `create-an-agent.journey.ts`'s own
// `getByPlaceholder(...).waitFor(...)` call) -- same "proves an element is
// there" shape, instrumented the same way.
const DIRECT_METHODS = new Set([
  'click',
  'fill',
  'focus',
  'dispatchEvent',
  'waitForSelector',
  'isVisible',
  'inputValue',
]);
const LOCATOR_METHODS = new Set(['click', 'fill', 'focus', 'dispatchEvent', 'isVisible', 'inputValue', 'waitFor']);
const LOCATOR_FACTORIES = new Set([
  'getByTestId',
  'getByPlaceholder',
  'getByAltText',
  'getByTitle',
  'getByRole',
  'getByText',
  'getByLabel',
  'locator',
]);

type AnyLocator = {
  selector?: string;
  page: { evaluate: <T>(script: string) => Promise<T> };
  boundingBox: () => Promise<Rect | null>;
  /** Private in the library's own TS source, but TS `private` is
   * compile-time only -- this is a real, readable field at runtime. Set
   * for JS-resolved locators (`getByText` etc.); `undefined` for plain
   * CSS-selector locators. See `measureTouched`'s own doc comment for
   * why reading this (rather than re-deriving a selector) is what keeps
   * the coverage test resolving the exact same element the touch did.
   */
  _jsFind?: string;
  [key: string]: unknown;
};

function resolveExprFor(target: AnyLocator): string {
  return target._jsFind ?? `document.querySelector(${JSON.stringify(target.selector)})`;
}

function wrapLocator(locator: AnyLocator, touched: TouchedElement[], kind: 'action' | 'check'): AnyLocator {
  return new Proxy(locator, {
    get(target, prop, _receiver) {
      // Bound to the REAL target, never the proxy -- `@srsholmes/tauri-
      // playwright`'s classes use plain `this.foo` (TS `private` is
      // compile-time only, no real private fields), so forwarding every
      // read through the real instance keeps internal calls like
      // `this.page.evaluate(...)` working exactly as if no proxy existed.
      const orig = Reflect.get(target, prop, target);
      if (typeof orig !== 'function') return orig;
      const name = String(prop);
      if (LOCATOR_METHODS.has(name)) {
        return async (...args: unknown[]) => {
          const resolveExpr = resolveExprFor(target);
          // #470 PR 547: `fill` is generalized here, not forwarded to the
          // real `TauriLocator.fill` -- see `_fill.ts`'s own header for
          // why the real one (both the plain-selector path, which hits
          // the same broken plugin command `withTouchedElementRecording`
          // special-cases below, AND this locator's own `_jsFind`
          // fallback script) throws on anything that isn't an
          // `HTMLInputElement`. `result` stays `undefined` -- `fill`'s
          // real return type is `Promise<void>` already, so no caller
          // observes a difference. The `touched.push` below runs exactly
          // as it did before this PR, against the SAME `resolveExpr` --
          // rule 3 (still recorded for frame derivation) holds unchanged.
          // #470 PR 547: `isVisible` is generalized here too, the same
          // way `fill` is above -- see `_image.ts`'s own header for why
          // (a broken `<img>` is still "visible" by the plugin's real
          // definition; `naturalWidth > 0` is the extra rule). Every
          // non-`<img>` target's result is unchanged -- `imageAwareIsVisible`
          // only ever narrows a `true` from the real command, and only for
          // an `<img>`.
          const result =
            name === 'fill'
              ? await universalFill(target.page, resolveExpr, String(args[0]))
              : name === 'isVisible'
                ? await imageAwareIsVisible(
                    () => (orig as (...a: unknown[]) => Promise<boolean>).apply(target, args),
                    target.page,
                    resolveExpr,
                  )
                : await (orig as (...a: unknown[]) => unknown).apply(target, args);
          touched.push({
            label: String(target.selector ?? name),
            kind,
            measure: () => measureTouched(target.page, resolveExpr),
          });
          return result;
        };
      }
      if (LOCATOR_FACTORIES.has(name)) {
        return (...args: unknown[]) =>
          wrapLocator((orig as (...a: unknown[]) => AnyLocator).apply(target, args), touched, kind);
      }
      return (orig as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

/**
 * Wraps `real` for the duration of one journey step's `action` OR
 * `check` phase (round 3: called ONCE per phase, not once per step --
 * see `_runner.ts` -- so every touched element carries the correct
 * `kind` for Matt's two-halves ruling above). Every call made through
 * the returned page that resolves to a real element (see
 * `DIRECT_METHODS`/`LOCATOR_METHODS` above) appends a `TouchedElement`
 * to `touched`. Journey step signatures do not change -- `action`/
 * `check` still take a plain `TauriPage`; they just happen to receive
 * this recording wrapper instead of the real one for the duration of
 * `runJourney`'s per-phase call, same shape the real `TauriPage` already
 * has.
 */
export function withTouchedElementRecording(
  real: TauriPage,
  touched: TouchedElement[],
  kind: 'action' | 'check',
): TauriPage {
  return new Proxy(real, {
    get(target, prop, _receiver) {
      const orig = Reflect.get(target, prop, target);
      if (typeof orig !== 'function') return orig;
      const name = String(prop);
      if (DIRECT_METHODS.has(name)) {
        return async (...args: unknown[]) => {
          const selector = String(args[0]);
          // #470 PR 547: same generalization as `wrapLocator` above, for
          // the plain `tauriPage.fill(selector, text)` call shape every
          // journey today actually uses (e.g.
          // `generate-an-image.journey.ts`'s `textarea.message-input`
          // step) -- see `_fill.ts`'s header for the real `fill`
          // command's `HTMLInputElement`-only bug this replaces, and why
          // the replacement still goes through `target.evaluate` (a
          // method this proxy doesn't otherwise intercept) rather than
          // the real `fill`/`type_text` commands.
          const resolveExpr = `document.querySelector(${JSON.stringify(selector)})`;
          // #470 PR 547: same `isVisible` generalization as `wrapLocator`
          // above, for the plain `tauriPage.isVisible(selector)` call shape
          // -- the exact shape `generate-an-image.journey.ts`'s merged
          // 'ask-for-an-image' check uses on
          // `.message-attachments img.attachment-image`. See `_image.ts`.
          const result =
            name === 'fill'
              ? await universalFill(target, resolveExpr, String(args[1]))
              : name === 'isVisible'
                ? await imageAwareIsVisible(
                    () => (orig as (...a: unknown[]) => Promise<boolean>).apply(target, args),
                    target,
                    resolveExpr,
                  )
                : await (orig as (...a: unknown[]) => unknown).apply(target, args);
          touched.push({
            label: selector,
            kind,
            measure: () => measureTouched(target, resolveExpr),
          });
          return result;
        };
      }
      if (LOCATOR_FACTORIES.has(name)) {
        return (...args: unknown[]) =>
          wrapLocator((orig as (...a: unknown[]) => AnyLocator).apply(target, args), touched, kind);
      }
      return (orig as (...a: unknown[]) => unknown).bind(target);
    },
  }) as TauriPage;
}

function unionRects(boxes: Rect[]): Rect | null {
  // A null/zero-size box, or a real box an ACTION touched that is
  // covered at its own centre point (round 3, Half 1 above), is dropped
  // before this point by the caller -- nothing to union for an element
  // a check asserted absent (same treatment the scope note gives a
  // negative `isVisible`), and nothing to union for an element the
  // dialog that opened after it now sits on top of.
  if (boxes.length === 0) return null;
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.width));
  const y1 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * §25.13 rule 11 -- the only three boundary shapes this app actually
 * uses, named explicitly so the climb never lands on a meaningless flex
 * wrapper that happens to geometrically contain the union (Reed's scope
 * note §2/3):
 *
 *   - `[role="dialog"][aria-modal="true"]` -- a floating dialog. The
 *     marking goes on the dialog's VISIBLE container, never a full-bleed
 *     backdrop around it (this round's `AgentCreateOverlay.svelte` fix,
 *     §25.13's new convention line) -- that's what lets this climb land
 *     on the tight card instead of the whole screen.
 *   - `.app` -- the one and only window root (the `.app`, `.main-content`,
 *     and `.chat-panel` shell in `src/routes/+page.svelte`).
 *   - A panel root: an element that is a direct child of one of the
 *     three fixed app-shell slots -- `.app`, `.main-content`, or
 *     `.chat-panel` (the same shell in `src/routes/+page.svelte`).
 *
 * No "looks like a card" descent into styling/CSS to find a tighter fit
 * -- a recognized boundary is a role or a structural position, never a
 * visual guess, so this list is exactly what a step's elements are
 * tested against, nothing more.
 *
 * Tests each candidate's own MEASURED `getBoundingClientRect()` against
 * the union -- never an assumption from DOM nesting -- because a
 * `position: fixed` descendant (e.g. `SearchableSelect.svelte`'s
 * `.dropdown-list`) can render outside its DOM ancestor's visual box;
 * trusting nesting here would silently crop it out instead of correctly
 * forcing the climb to a bigger container.
 *
 * PR 594 fix pass (Matt's framing report on `notifications.journey.ts`):
 * the candidate sweep itself (dialogs + the three app-shell slots + each
 * slot's direct children) is unchanged from round 3 -- extracted below
 * into `gatherCandidateRects` so `growFrameToAvoidForeignSlicing` (also
 * new this pass) can reuse the exact same list rather than a second,
 * separately-maintained copy of it (two copies is how the `.app`/
 * `.main-content`/`.chat-panel` slot list would drift the next time one
 * of them changes).
 */
async function gatherCandidateRects(tauriPage: TauriPage): Promise<Rect[]> {
  return tauriPage.evaluate<Rect[]>(`(() => {
    const candidates = [];
    document.querySelectorAll('[role="dialog"][aria-modal="true"]').forEach((el) => candidates.push(el));
    const slots = ['.app', '.main-content', '.chat-panel'];
    slots.forEach((slotSelector) => {
      const slot = document.querySelector(slotSelector);
      if (!slot) return;
      candidates.push(slot);
      Array.from(slot.children).forEach((child) => candidates.push(child));
    });
    return candidates
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      })
      .filter((r) => r.width > 0 && r.height > 0);
  })()`);
}

async function findSmallestContainingBoundary(tauriPage: TauriPage, union: Rect): Promise<Rect | null> {
  const candidates = await gatherCandidateRects(tauriPage);
  const EPS = 0.5;
  let best: Rect | null = null;
  let bestArea = Infinity;
  for (const r of candidates) {
    const contains =
      r.x <= union.x + EPS &&
      r.y <= union.y + EPS &&
      r.x + r.width >= union.x + union.width - EPS &&
      r.y + r.height >= union.y + union.height - EPS;
    if (!contains) continue;
    const area = r.width * r.height;
    if (area < bestArea) {
      bestArea = area;
      best = r;
    }
  }
  return best;
}

/**
 * PR 594 fix pass -- Matt's framing report on `notifications.journey.ts`
 * (CI run 46985786416, green despite the journey having failed at step
 * 5): "Image 4 is a thin sliver of the sidebar. Images 2 and 3 cut the
 * left sidebar off mid-icon." Traced, with pixel measurements, not
 * guessed: step `back-home-with-a-notification`'s touched elements
 * (the bell, its badge) sit entirely inside `.sidebar` (a direct child
 * of `.app`, ~40-56 CSS px wide) -- `findSmallestContainingBoundary`
 * correctly picks `.sidebar` itself as the smallest candidate
 * containing them, and `FRAME_PADDING_PX` on a container that narrow
 * produces a frame barely wider than the sidebar alone (measured:
 * 128 native px, the "thin sliver"). Step `open-the-task`'s touched
 * elements sit inside a wider panel one icon-rail-width to the RIGHT of
 * the sidebar -- the chosen boundary's own left edge sits flush against
 * the sidebar's right edge, and the flat 24px pad on that side, applied
 * with no knowledge that a DIFFERENT, unrelated UI region starts right
 * there, bleeds partway into the sidebar's icon column (measured: a
 * 16px CSS bleed into a ~40-56px-wide column, slicing every icon in it
 * roughly through its own middle) instead of either staying out of it
 * or showing it whole.
 *
 * One general rule fixes both, in this shared helper, with no per-step
 * opt-in and no branching on what kind of element is involved (journeys
 * never see this function at all): after the union is padded, re-check
 * the result against the SAME candidate sweep `findSmallestContainingBoundary`
 * already uses. A candidate that is already part of the chosen boundary's
 * own ancestry (it fully contains, or is fully contained by, the
 * ORIGINAL -- pre-padding -- boundary) is doing exactly what rule 11
 * already intends (cropping a smaller view out of a larger container)
 * and is left alone, which is what stops this from ever ballooning back
 * out to `.main-content`/`.app` just because the frame is, as designed,
 * a strict crop of one of them. A candidate that the original boundary
 * never touched at all -- a genuine, disjoint sibling region, exactly
 * what `.sidebar` is to `open-the-task`'s own chosen boundary, and what
 * `.main-content` is to `back-home-with-a-notification`'s -- is where
 * this applies: if the padded (or already-grown) frame overlaps that
 * sibling PARTIALLY (some of it, not none, not all), the frame grows to
 * contain that sibling in full, never leaves it half-shown. Repeated to
 * a fixed point (a grown frame can newly brush a second sibling; it
 * cannot re-open a question already settled about the first, since
 * growing only ever extends outward) and finally re-clipped to the
 * viewport -- the same clamp `padAndClip` already applies, reused here
 * rather than re-derived.
 */
function rectsOverlap(a: Rect, b: Rect, eps = 0.5): boolean {
  const iw = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const ih = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return iw > eps && ih > eps;
}

function rectContains(outer: Rect, inner: Rect, eps = 0.5): boolean {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  );
}

function clipToViewport(rect: Rect, viewport: { width: number; height: number }): Rect {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(viewport.width, rect.x + rect.width);
  const y1 = Math.min(viewport.height, rect.y + rect.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

async function growFrameToAvoidForeignSlicing(
  tauriPage: TauriPage,
  paddedFrame: Rect,
  originalBoundary: Rect,
  viewport: { width: number; height: number },
): Promise<Rect> {
  const candidates = await gatherCandidateRects(tauriPage);
  // Eligible siblings only: candidates the ORIGINAL (pre-padding) boundary
  // never overlapped at all. Anything the boundary already overlaps is an
  // ancestor (`.app`/`.main-content` containing a narrower chosen panel)
  // or the boundary itself -- cropping inside those is rule 11's whole
  // point, not foreign slicing, so they're never candidates for growth.
  const foreignSiblings = candidates.filter((c) => !rectsOverlap(c, originalBoundary));
  let frame = paddedFrame;
  for (let i = 0; i < foreignSiblings.length + 1; i++) {
    const sliced = foreignSiblings.find(
      (c) => rectsOverlap(frame, c) && !rectContains(frame, c) && !rectContains(c, frame),
    );
    if (!sliced) break;
    frame = unionRects([frame, sliced]) as Rect;
  }
  return clipToViewport(frame, viewport);
}

/**
 * Padding, CSS px, added on every side of the derived boundary before
 * cropping -- the same value the one hand-picked crop in the repo before
 * this round already used for the create-agent dialog (the deleted
 * `DIALOG_CROP`'s `paddingPx: 24`, `create-an-agent.journey.ts`). Not
 * per-step any more (§25.13 rule 11 -- no step names anything about its
 * own frame), so one constant applies everywhere a frame is derived.
 */
export const FRAME_PADDING_PX = 24;

// Sequential, not `Promise.all` -- `@srsholmes/tauri-playwright`'s
// `PluginClient.send()` has no request-ID correlation at all: it writes
// one command, then waits for the NEXT line on the socket, assuming
// strict one-in-flight-at-a-time request/response order
// (`node_modules/.../dist/index.js`'s `waitForLine`/`waitingForResponse`,
// a single-slot field, not a queue keyed by request). Firing concurrent
// commands through the same client (e.g. via `Promise.all`) corrupts that
// single slot and hangs one or more of the calls until the test's own
// timeout -- confirmed against a real CI run (every touched-element
// re-measurement below, and this function's own two `evaluate()` calls,
// used to run through `Promise.all` and hung the very first step at
// exactly this point). Every command this file sends is therefore
// awaited one at a time, same discipline every existing call site in
// this repo (the journey file, `cropScreenshotToElement`, etc.) already
// follows without ever stating it explicitly.
async function viewportSize(tauriPage: TauriPage): Promise<{ width: number; height: number }> {
  const width = await tauriPage.evaluate<number>('window.innerWidth');
  const height = await tauriPage.evaluate<number>('window.innerHeight');
  return { width, height };
}

/** Sequential re-measurement of every touched element -- see the header
 * comment on `viewportSize` above for why this can never be
 * `Promise.all(touched.map(...))`. */
async function measureAllSequentially(touched: TouchedElement[]): Promise<TouchedMeasurement[]> {
  const results: TouchedMeasurement[] = [];
  for (const t of touched) {
    results.push(await t.measure());
  }
  return results;
}

/**
 * Round 3's single classification, applied identically everywhere a
 * measurement needs to become a decision (§25.13 rules 11/12's "same
 * predicate, both sites"):
 *
 *   - no real box (gone or zero-size) -> 'drop': nothing to union,
 *     nothing to re-check. Pre-existing behavior, unchanged.
 *   - a real box, ACTION-touched, covered -> 'drop': Half 1. Routine --
 *     you clicked it, then something covered it.
 *   - a real box, CHECK-touched, covered -> 'fail': Half 2. An
 *     authoring bug -- the assertion isn't testing what a reader sees.
 *   - a real box, uncovered (either kind) -> 'use': contributes to the
 *     union and must land inside the derived frame.
 */
function classifyTouched(t: TouchedElement, m: TouchedMeasurement): 'drop' | 'fail' | 'use' {
  if (!m.box || m.box.width <= 0 || m.box.height <= 0) return 'drop';
  if (!m.covered) return 'use';
  return t.kind === 'action' ? 'drop' : 'fail';
}

function failCoveredCheck(stepName: string, t: TouchedElement, m: TouchedMeasurement): never {
  throw new Error(
    `journey step "${stepName}": check touched "${t.label}", but it is covered by another ` +
    `element at its own centre point (box=${JSON.stringify(m.box)}) -- a reader would not see ` +
    `this element on screen. Target the element that is actually visible instead (e.g. the ` +
    `dialog's own confirmation content, not a background element it happens to be stacked on).`,
  );
}

function padAndClip(rect: Rect, paddingPx: number, viewport: { width: number; height: number }): Rect {
  const x0 = Math.max(0, rect.x - paddingPx);
  const y0 = Math.max(0, rect.y - paddingPx);
  const x1 = Math.min(viewport.width, rect.x + rect.width + paddingPx);
  const y1 = Math.min(viewport.height, rect.y + rect.height + paddingPx);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function boxWithinFrame(frame: Rect, box: Rect, eps = 0.5): boolean {
  const left = frame.x - eps;
  const top = frame.y - eps;
  const right = frame.x + frame.width + eps;
  const bottom = frame.y + frame.height + eps;
  return box.x >= left && box.y >= top && box.x + box.width <= right && box.y + box.height <= bottom;
}

/** #925 Q1: how long `deriveStepFrame` waits for the page's animations to end. The same bound
 * the screenshot stability wait uses (`screenshot.ts`). */
export const FRAME_ANIMATION_WAIT_MS = 10000;

/** True when no CSS animation or transition on the page is running or pending with a finite
 * end. Paused, finished, and idle ones are not moving, and an infinite one (a spinner, a caret
 * blink) never ends, so neither can hang the wait. Run inside the webview by the plugin's own
 * `waitForFunction`. */
export const FRAME_ANIMATIONS_SETTLED_EXPR =
  "document.getAnimations().every((a) => { if (a.playState !== 'running' && a.playState !== 'pending') return true; " +
  'const t = a.effect ? a.effect.getComputedTiming().endTime : 0; return t === Infinity; })';

// Lists up to five still-moving animations, for the error below only.
const FRAME_ANIMATIONS_LIST_EXPR = `(() => document.getAnimations()
  .filter((a) => (a.playState === 'running' || a.playState === 'pending')
    && !(a.effect && a.effect.getComputedTiming().endTime === Infinity))
  .slice(0, 5)
  .map((a) => {
    const name = a.animationName || a.transitionProperty || 'animation';
    const target = a.effect && a.effect.target;
    const cls = target && typeof target.className === 'string' && target.className ? '.' + target.className.trim().split(/\\s+/).join('.') : '';
    return name + ' on ' + (target ? target.tagName + cls : 'no target');
  }))()`;

/**
 * True when `waitForFunction` rejected because its bound ran out, and not for another reason.
 * Two backends reject differently, both read from the package: the Tauri socket plugin throws
 * `waitForFunction timeout: <expr>` in the webview (the client wraps it as `TauriPage command
 * 'wait_for_function' failed: ...`), and the Playwright browser backend throws a `TimeoutError`.
 */
export function isWaitTimeout(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.name === 'TimeoutError' || e.message.includes('waitForFunction timeout');
}

/**
 * Waits until the page has no running finite animation, so the measuring passes below read a
 * still page. The wait is the plugin's own `waitForFunction`; this file writes no timer. A
 * timeout throws, naming the step and the animations (any other failure says so, without the listing), and no frame is derived.
 */
async function waitForPageAnimations(tauriPage: TauriPage, stepName: string): Promise<void> {
  try {
    await tauriPage.waitForFunction(FRAME_ANIMATIONS_SETTLED_EXPR, FRAME_ANIMATION_WAIT_MS);
  } catch (e) {
    if (!isWaitTimeout(e)) {
      throw new Error(
        `journey step "${stepName}": waiting for the page's animations failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    let names = 'unknown (the page could not be asked)';
    try {
      const list = await tauriPage.evaluate<string[]>(FRAME_ANIMATIONS_LIST_EXPR);
      if (list.length > 0) names = list.join(', ');
    } catch {
      // keep the default: the step still fails below
    }
    throw new Error(
      `journey step "${stepName}": the page still has a running animation after ${FRAME_ANIMATION_WAIT_MS}ms, ` +
      `so its boxes cannot be measured: ${names}`,
    );
  }
}

/**
 * §25.13 rule 12 -- the new, mandatory gate, replacing the old native-
 * pixel-width ceiling as the thing that fails a run. Climbs from the
 * real, measured union of every element `step.action`/`step.check`
 * touched to the smallest recognized boundary containing it (see
 * `findSmallestContainingBoundary` above), pads, clips to the viewport
 * -- then RE-MEASURES every touched element (not the boxes collected to
 * build the union) and hard-fails if even one of them falls outside the
 * frame that measurement just produced. This is what makes it
 * geometrically impossible to ship step 1 or step 6's prior-round bad
 * frames again: the thing the frame must contain is exactly the thing a
 * human selector excluded before.
 *
 * Throws, naming the step and every selector/locator that failed,
 * rather than silently shipping a frame that doesn't show what its own
 * caption promises. Also throws if no touched element resolved to a
 * real box at all, or if no recognized boundary contains the union --
 * both are authoring bugs (an element genuinely outside the window
 * root), not a frame to silently produce full-window.
 */
export async function deriveStepFrame(tauriPage: TauriPage, stepName: string, touched: TouchedElement[]): Promise<Rect> {
  await waitForPageAnimations(tauriPage, stepName);
  const firstPass = await measureAllSequentially(touched);

  // Half 2 runs first, before the union is even built: a CHECK that
  // resolved to something real but covered is a hard failure regardless
  // of what the union would otherwise have produced -- it must never be
  // silently folded into "contributes nothing" the way a dropped ACTION
  // element is.
  touched.forEach((t, i) => {
    if (classifyTouched(t, firstPass[i]) === 'fail') failCoveredCheck(stepName, t, firstPass[i]);
  });

  // Half 1: everything classified 'use' (real box, uncovered -- any
  // covered CHECK already threw above, so every surviving CHECK here is
  // real and uncovered) goes into the union. Everything 'drop' (gone,
  // zero-size, or a covered ACTION element) contributes nothing -- the
  // exact same test `classifyTouched` applies again below at the hard
  // gate, so a dropped element here can never reappear as a false
  // failure there (Reed's scope note on this exact risk).
  const realFirstPass = touched
    .map((t, i) => ({ t, m: firstPass[i] }))
    .filter(({ t, m }) => classifyTouched(t, m) === 'use')
    .map(({ m }) => m.box as Rect);
  const union = unionRects(realFirstPass);
  if (!union) {
    throw new Error(
      `journey step "${stepName}": no element its action/check touched resolved to a real, ` +
      `on-screen, uncovered box -- nothing to derive a frame from.`,
    );
  }

  const boundary = await findSmallestContainingBoundary(tauriPage, union);
  if (!boundary) {
    throw new Error(
      `journey step "${stepName}": no recognized boundary ([role="dialog"][aria-modal="true"], ` +
      `.app, or a panel directly under .app/.main-content/.chat-panel) contains the union of its ` +
      `touched elements (${JSON.stringify(union)}) -- this step touches something outside the ` +
      `window root, which is an authoring bug, not a frame to silently produce full-window.`,
    );
  }

  const viewport = await viewportSize(tauriPage);
  const paddedFrame = padAndClip(boundary, FRAME_PADDING_PX, viewport);
  // PR 594 fix pass: grows the padded frame, in-place, past any foreign
  // sibling region (one the ORIGINAL boundary never touched at all) that
  // the padding above left only partially showing -- see
  // `growFrameToAvoidForeignSlicing`'s own header comment for the two
  // real, measured `notifications` journey screenshots (a sidebar sliver
  // and two mid-icon sidebar cuts) this generalizes a fix for. A no-op
  // whenever the padded frame already lands cleanly (the common case for
  // every other journey's steps today).
  const frame = await growFrameToAvoidForeignSlicing(tauriPage, paddedFrame, boundary, viewport);

  // The hard gate: re-measure fresh, against the frame just derived --
  // never against the boxes collected above to build the union. Same
  // `classifyTouched` predicate as the union build above: 'drop' is
  // skipped here too (not flagged as "outside the frame"), 'fail' throws
  // the same way Half 2 does above (nothing should have changed between
  // passes, but if it did, a covered check still never passes silently),
  // and only 'use' elements are actually checked for containment.
  await waitForPageAnimations(tauriPage, stepName);
  const secondPass = await measureAllSequentially(touched);
  const failures: string[] = [];
  secondPass.forEach((m, i) => {
    const t = touched[i];
    const classification = classifyTouched(t, m);
    if (classification === 'drop') return;
    if (classification === 'fail') failCoveredCheck(stepName, t, m);
    if (!boxWithinFrame(frame, m.box as Rect)) {
      failures.push(`${t.label} (box=${JSON.stringify(m.box)})`);
    }
  });
  if (failures.length > 0) {
    throw new Error(
      `journey step "${stepName}": derived frame ${JSON.stringify(frame)} (padding ` +
      `${FRAME_PADDING_PX}px included) does not contain ${failures.length} touched element(s): ` +
      `${failures.join(', ')}`,
    );
  }

  return frame;
}
