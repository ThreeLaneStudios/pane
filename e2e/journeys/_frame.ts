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
import type { TauriPage } from '@srsholmes/tauri-playwright';

export type Rect = { x: number; y: number; width: number; height: number };

export type TouchedElement = {
  /**
   * Human-readable only -- used in the hard-gate error message below,
   * never in the geometry. The CSS selector for a plain `TauriPage` call,
   * or a `TauriLocator`'s own `.selector` descriptor (set even for
   * JS-resolved locators like `getByText` -- see that method's
   * `jsSelector` placeholder in `@srsholmes/tauri-playwright`'s
   * `TauriPage.getByText`), so a `getByText(...)` touch still names
   * something a human can grep for when this fires.
   */
  label: string;
  /**
   * Re-fetches this element's REAL, current bounding box -- never a
   * value cached from when `action`/`check` first touched it. This is
   * what makes "re-measure, don't trust the selection step's own math"
   * (Reed's scope note §4) true by construction: an element that left
   * the DOM after the step touched it (e.g. a dialog button that just
   * closed the dialog) naturally resolves to `null` here and is
   * dropped from both the union and the hard gate below -- the exact
   * same "nothing to contain" treatment a `check` asserting an element
   * is NOT visible already gets, with no special-casing for either.
   */
  getBox: () => Promise<Rect | null>;
};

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
  boundingBox: () => Promise<Rect | null>;
  [key: string]: unknown;
};

function wrapLocator(locator: AnyLocator, touched: TouchedElement[]): AnyLocator {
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
          const result = await (orig as (...a: unknown[]) => unknown).apply(target, args);
          touched.push({
            label: String(target.selector ?? name),
            getBox: async () => {
              try {
                return await target.boundingBox();
              } catch {
                return null;
              }
            },
          });
          return result;
        };
      }
      if (LOCATOR_FACTORIES.has(name)) {
        return (...args: unknown[]) =>
          wrapLocator((orig as (...a: unknown[]) => AnyLocator).apply(target, args), touched);
      }
      return (orig as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

/**
 * Wraps `real` for the duration of one journey step. Every call this
 * step's `action`/`check` makes through the returned page that resolves
 * to a real element (see `DIRECT_METHODS`/`LOCATOR_METHODS` above)
 * appends a `TouchedElement` to `touched`. Journey step signatures do
 * not change -- `action`/`check` still take a plain `TauriPage`; they
 * just happen to receive this recording wrapper instead of the real one
 * for the duration of `runJourney`'s per-step call, same shape the real
 * `TauriPage` already has.
 */
export function withTouchedElementRecording(real: TauriPage, touched: TouchedElement[]): TauriPage {
  return new Proxy(real, {
    get(target, prop, _receiver) {
      const orig = Reflect.get(target, prop, target);
      if (typeof orig !== 'function') return orig;
      const name = String(prop);
      if (DIRECT_METHODS.has(name)) {
        return async (...args: unknown[]) => {
          const result = await (orig as (...a: unknown[]) => unknown).apply(target, args);
          const selector = String(args[0]);
          touched.push({
            label: selector,
            getBox: async () => {
              try {
                return await target.boundingBox(selector);
              } catch {
                return null;
              }
            },
          });
          return result;
        };
      }
      if (LOCATOR_FACTORIES.has(name)) {
        return (...args: unknown[]) =>
          wrapLocator((orig as (...a: unknown[]) => AnyLocator).apply(target, args), touched);
      }
      return (orig as (...a: unknown[]) => unknown).bind(target);
    },
  }) as TauriPage;
}

function unionRects(boxes: Rect[]): Rect | null {
  // A null/zero-size box (dropped before this point, see callers) never
  // reaches here -- nothing to union for an element a check asserted
  // absent, same treatment the scope note gives a negative `isVisible`.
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
 *   - `.app` -- the one and only window root (`src/routes/+page.svelte`
 *     line 642).
 *   - A panel root: an element that is a direct child of one of the
 *     three fixed app-shell slots -- `.app`, `.main-content`, or
 *     `.chat-panel` (`+page.svelte` lines 642-712).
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
 */
async function findSmallestContainingBoundary(tauriPage: TauriPage, union: Rect): Promise<Rect | null> {
  return tauriPage.evaluate<Rect | null>(`(() => {
    const union = ${JSON.stringify(union)};
    const EPS = 0.5;
    const candidates = [];
    document.querySelectorAll('[role="dialog"][aria-modal="true"]').forEach((el) => candidates.push(el));
    const slots = ['.app', '.main-content', '.chat-panel'];
    slots.forEach((slotSelector) => {
      const slot = document.querySelector(slotSelector);
      if (!slot) return;
      candidates.push(slot);
      Array.from(slot.children).forEach((child) => candidates.push(child));
    });
    let best = null;
    let bestArea = Infinity;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const contains =
        r.left <= union.x + EPS &&
        r.top <= union.y + EPS &&
        r.right >= union.x + union.width - EPS &&
        r.bottom >= union.y + union.height - EPS;
      if (!contains) continue;
      const area = r.width * r.height;
      if (area < bestArea) {
        bestArea = area;
        best = { x: r.left, y: r.top, width: r.width, height: r.height };
      }
    }
    return best;
  })()`);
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
async function measureAllSequentially(touched: TouchedElement[]): Promise<(Rect | null)[]> {
  const boxes: (Rect | null)[] = [];
  for (const t of touched) {
    boxes.push(await t.getBox());
  }
  return boxes;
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
  const firstPass = await measureAllSequentially(touched);
  const realFirstPass = firstPass.filter((b): b is Rect => b !== null && b.width > 0 && b.height > 0);
  const union = unionRects(realFirstPass);
  if (!union) {
    throw new Error(
      `journey step "${stepName}": no element its action/check touched resolved to a real, ` +
      `on-screen box -- nothing to derive a frame from.`,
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
  const frame = padAndClip(boundary, FRAME_PADDING_PX, viewport);

  // The hard gate: re-measure fresh, against the frame just derived --
  // never against the boxes collected above to build the union.
  const secondPass = await measureAllSequentially(touched);
  const failures: string[] = [];
  secondPass.forEach((box, i) => {
    if (!box || box.width <= 0 || box.height <= 0) return; // dropped -- nothing to re-check
    if (!boxWithinFrame(frame, box)) {
      failures.push(`${touched[i].label} (box=${JSON.stringify(box)})`);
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
