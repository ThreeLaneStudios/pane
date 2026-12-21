// PR 594 fix pass -- self-test for `growFrameToAvoidForeignSlicing`
// (`_frame.ts`), added alongside the fix it proves. No test existed for
// this file before this pass (only the real-webview smoke test,
// `e2e/tests/frame-occlusion.smoke.spec.ts`, which proves Half 1/Half 2
// against the real app but can't exercise arbitrary layouts). Per
// dev-hygiene-playbook's "every bug fix starts with a test that
// reproduces the bug": both scenarios below are the two real,
// pixel-measured layouts from `notifications.journey.ts`'s own failing
// run (CI run 46985786416) -- `02-open-the-task.png`'s sidebar-flush
// boundary and `04-back-home-with-a-notification.png`'s sidebar-only
// boundary -- not invented shapes.
//
// `tauriPage.evaluate` is faked by inspecting the SCRIPT STRING for the
// marker each real call site in `_frame.ts` actually sends, rather than
// assuming a fixed call order -- robust to `deriveStepFrame`/
// `growFrameToAvoidForeignSlicing`'s own internal call sequence changing
// later without this test silently mis-reading the wrong queued value.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  deriveStepFrame,
  withTouchedElementRecording,
  FRAME_ANIMATION_WAIT_MS,
  isWaitTimeout,
  FRAME_ANIMATIONS_SETTLED_EXPR,
  type TouchedElement,
  type Rect,
} from './_frame';

type Viewport = { width: number; height: number };

function fakeTauriPage(candidates: Rect[], viewport: Viewport, touchedBox: Rect) {
  const evaluate = vi.fn(async <T>(script: string): Promise<T> => {
    if (script.includes('window.innerWidth')) return viewport.width as unknown as T;
    if (script.includes('window.innerHeight')) return viewport.height as unknown as T;
    if (script.includes('elementFromPoint')) {
      // measureTouched's script -- same real box/covered shape every
      // touched element resolves to, for every call (first pass AND
      // the hard gate's second pass): neither scenario below depends on
      // the element moving or becoming covered between passes.
      return { box: touchedBox, covered: false } as unknown as T;
    }
    if (script.includes('role="dialog"')) {
      // gatherCandidateRects's script -- called once for boundary
      // selection and again inside the growth pass; same real layout
      // both times (nothing in these scenarios re-renders mid-step).
      return candidates as unknown as T;
    }
    if (script.includes('getAnimations')) return [] as unknown as T;
    throw new Error(`fakeTauriPage: unrecognized evaluate() script: ${script.slice(0, 80)}...`);
  });
  // #925 Q1: `deriveStepFrame` waits for the page's animations through the plugin's own wait.
  const waitForFunction = vi.fn(async (_expr: string, _timeout?: number) => undefined);
  return { evaluate, waitForFunction } as unknown as Parameters<typeof deriveStepFrame>[0];
}

function oneTouchedElement(label: string): TouchedElement[] {
  // `measure` ignores its own resolveExpr argument shape here -- the
  // fake page's `evaluate` keys off the elementFromPoint marker alone,
  // so any call through this touched element's `measure` reaches the
  // same branch regardless of which real resolveExpr `_frame.ts` built.
  return [
    {
      label,
      kind: 'check',
      measure: async () => ({ box: { x: 0, y: 0, width: 0, height: 0 }, covered: false }),
    },
  ];
}

// `deriveStepFrame` calls `t.measure()` directly on each `TouchedElement`
// (not through `tauriPage.evaluate` itself) -- wire `measure` to the same
// fake page's `evaluate`, matching how `measureTouched` really works in
// `_frame.ts` (it calls `pageLike.evaluate(...)`, and every `TouchedElement`
// built by `withTouchedElementRecording`/`wrapLocator` closes over that
// same real page).
function wireTouchedToPage(
  touched: TouchedElement[],
  page: { evaluate: <T>(script: string) => Promise<T> },
): TouchedElement[] {
  return touched.map((t) => ({ ...t, measure: () => page.evaluate('elementFromPoint') as never }));
}

describe('_frame.ts growFrameToAvoidForeignSlicing (PR 594 fix pass)', () => {
  it('mid-icon-cut layout (notifications 02/03-open-the-task): boundary flush against .sidebar -- grows to include the WHOLE sidebar, does not balloon into all of .main-content', async () => {
    const touchedBox: Rect = { x: 100, y: 100, width: 50, height: 20 };
    const candidates: Rect[] = [
      { x: 0, y: 0, width: 40, height: 800 }, // .sidebar
      { x: 40, y: 0, width: 1160, height: 800 }, // .main-content (ancestor of the chosen boundary)
      { x: 1200, y: 0, width: 400, height: 800 }, // .chat-panel
      { x: 40, y: 0, width: 736, height: 800 }, // the direct child of .main-content containing the touched box -- the chosen boundary
    ];
    const viewport: Viewport = { width: 1600, height: 800 };
    const page = fakeTauriPage(candidates, viewport, touchedBox);
    const touched = wireTouchedToPage(oneTouchedElement('note-title-input'), page);

    const frame = await deriveStepFrame(page, 'open-the-task', touched);

    // Padding alone (24px CSS) would have put x0 at 40-24=16 -- a real
    // bleed into the sidebar's 0-40 range, slicing every icon in it.
    // The fix must grow past that, not just reproduce it.
    expect(frame.x).not.toBeCloseTo(16, 0);
    // Grows to the sidebar's own true edge, x=0 -- shown in full, not a
    // partial slice.
    expect(frame.x).toBe(0);
    // Must NOT also swallow all of `.main-content` (its own right edge
    // is at 1200) -- `.main-content` is an ancestor of the chosen
    // boundary, not a foreign sibling, so it's never a growth target.
    expect(frame.x + frame.width).toBeLessThan(1200);
  });

  it('thin-sliver layout (notifications 04-back-home-with-a-notification): boundary IS .sidebar alone -- grows into .main-content, stops exactly at the flush .chat-panel edge', async () => {
    const touchedBox: Rect = { x: 10, y: 700, width: 20, height: 20 };
    const candidates: Rect[] = [
      { x: 0, y: 0, width: 40, height: 800 }, // .sidebar -- IS the chosen boundary this time
      { x: 40, y: 0, width: 1160, height: 800 }, // .main-content
      { x: 1200, y: 0, width: 400, height: 800 }, // .chat-panel
    ];
    const viewport: Viewport = { width: 1600, height: 800 };
    const page = fakeTauriPage(candidates, viewport, touchedBox);
    const touched = wireTouchedToPage(oneTouchedElement('[title="Notifications"]'), page);

    const frame = await deriveStepFrame(page, 'back-home-with-a-notification', touched);

    // Padding alone would have produced a frame only slightly wider than
    // the 40px-wide sidebar (0-24 clamped to 0, 40+24=64) -- the
    // measured "thin sliver" (128 native px). The fix must widen this.
    expect(frame.width).toBeGreaterThan(64);
    // Grows to fully include `.main-content` (flush at x=1200) for real
    // on-screen context, but stops there -- `.chat-panel` starts exactly
    // where `.main-content` ends (zero-width shared edge, not a partial
    // overlap), so it is never pulled in.
    expect(frame.x).toBe(0);
    expect(frame.width).toBeCloseTo(1200, 0);
  });

  it('no-op case (a typical centered dialog): nothing partially overlaps the padded frame -- growth changes nothing', async () => {
    const touchedBox: Rect = { x: 500, y: 300, width: 100, height: 40 };
    const candidates: Rect[] = [
      { x: 460, y: 260, width: 300, height: 200 }, // the dialog itself -- the chosen boundary, generously clear of every sibling below
      { x: 0, y: 0, width: 40, height: 800 }, // .sidebar
      { x: 40, y: 0, width: 1160, height: 800 }, // .main-content
      { x: 1200, y: 0, width: 400, height: 800 }, // .chat-panel
    ];
    const viewport: Viewport = { width: 1600, height: 800 };
    const page = fakeTauriPage(candidates, viewport, touchedBox);
    const touched = wireTouchedToPage(oneTouchedElement('.dialog-confirm-button'), page);

    const frame = await deriveStepFrame(page, 'some-dialog-step', touched);

    // Padded dialog boundary: x0 = 460-24=436, x1 = 460+300+24=784 -- well
    // clear of the sidebar (ends at 40) and `.main-content`'s own right
    // edge (1200); growth must be a true no-op here.
    expect(frame.x).toBeCloseTo(436, 0);
    expect(frame.width).toBeCloseTo(348, 0);
  });
});

// #925 amendment 5 (PR #1153): `measureTouched` measures what a reader can see. A touched
// element inside a scroll box (or any ancestor that clips it) counts only for its visible part,
// clipped again to the window. These cases run the REAL measuring script, through the real
// recording wrapper, against a jsdom DOM: jsdom has no layout, so each node's
// `getBoundingClientRect` is stubbed with the box measured in real Chrome, `elementFromPoint`
// is stubbed on `document`, and the window size is `document.documentElement`'s client size.
// The first case's numbers are the `create-a-sheet` step `add-a-sheet` at 1200 by 800 with the
// chat on the left (CI job 155932815211's union {"x":477,"width":1140}).
type Box = { x: number; y: number; width: number; height: number };

function place(el: Element, b: Box) {
  (el as HTMLElement).getBoundingClientRect = () => ({
    x: b.x, y: b.y, left: b.x, top: b.y, width: b.width, height: b.height,
    right: b.x + b.width, bottom: b.y + b.height, toJSON: () => b,
  }) as DOMRect;
}

function setWindow(width: number, height: number) {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

/** A page whose `evaluate` runs the real script in jsdom, except the two calls the fake above
 * already answers by marker (the candidate sweep and the window size `deriveStepFrame` reads). */
function jsdomPage(candidates: Rect[], viewport: Viewport) {
  const evaluate = vi.fn(async <T>(script: string): Promise<T> => {
    if (script.includes('role="dialog"')) return candidates as unknown as T;
    if (script.includes('window.innerWidth')) return viewport.width as unknown as T;
    if (script.includes('window.innerHeight')) return viewport.height as unknown as T;
    if (script.includes('getAnimations')) return [] as unknown as T;
    return (0, eval)(script) as T;
  });
  return {
    evaluate,
    waitForSelector: vi.fn(async () => undefined),
    waitForFunction: vi.fn(async (_expr: string, _timeout?: number) => undefined),
  } as unknown as Parameters<typeof deriveStepFrame>[0];
}

/** Touches `selector` through the real recording wrapper and returns what was recorded. */
async function touch(page: Parameters<typeof deriveStepFrame>[0], selector: string): Promise<TouchedElement[]> {
  const touched: TouchedElement[] = [];
  await withTouchedElementRecording(page, touched, 'check').waitForSelector(selector);
  return touched;
}

/** The sheet's shape: a wide grid (477..1617) inside its scroll box (477..1187), inside the Desk. */
function sheetDom() {
  document.body.innerHTML = `
    <div class="app" style="overflow-x: hidden; overflow-y: hidden">
      <div class="main-content" style="overflow-x: hidden; overflow-y: hidden">
        <div class="desk-frame" style="overflow-x: hidden; overflow-y: hidden">
          <div class="sh-gridwrap" style="overflow-x: auto; overflow-y: auto">
            <div data-testid="sheet-grid"></div>
          </div>
        </div>
      </div>
    </div>`;
  place(document.querySelector('.app')!, { x: 0, y: 0, width: 1200, height: 800 });
  place(document.querySelector('.main-content')!, { x: 464, y: 0, width: 736, height: 800 });
  place(document.querySelector('.desk-frame')!, { x: 476, y: 12, width: 712, height: 776 });
  place(document.querySelector('.sh-gridwrap')!, { x: 477, y: 196.8, width: 710, height: 513.3 });
  const grid = document.querySelector('[data-testid="sheet-grid"]')!;
  place(grid, { x: 477, y: 196.8, width: 1140, height: 242 });
  return grid;
}

describe('_frame.ts measureTouched measures the visible part (#925 amendment 5)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (document.documentElement as unknown as Record<string, unknown>).clientWidth;
    delete (document.documentElement as unknown as Record<string, unknown>).clientHeight;
    delete (document as unknown as Record<string, unknown>).elementFromPoint;
  });

  it('a wide grid inside a scroll box counts only for the scroll box\'s part of it', async () => {
    const grid = sheetDom();
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => grid;
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '[data-testid="sheet-grid"]');
    const m = await touched[0].measure();
    expect(m.box).toEqual({ x: 477, y: 196.8, width: 710, height: 242 });
    expect(m.covered).toBe(false);
  });

  it('create-a-sheet add-a-sheet: the step resolves to a boundary inside the window instead of throwing "no recognized boundary"', async () => {
    const grid = sheetDom();
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => grid;
    // The candidate sweep measured in real Chrome on the branch: `.app`, its direct children
    // (rail spacer, menu, chat, divider, `.main-content`), `.main-content`'s child (the canvas
    // that holds the Desk frame), and `.chat-panel`'s child.
    const candidates: Rect[] = [
      { x: 0, y: 0, width: 1200, height: 800 }, // .app
      { x: 0, y: 0, width: 40, height: 800 }, // .sidebar-rail-spacer
      { x: 0, y: 0, width: 40, height: 800 }, // .sidebar
      { x: 40, y: 0, width: 420, height: 800 }, // .chat-panel
      { x: 460, y: 0, width: 4, height: 800 }, // .resize-handle
      { x: 464, y: 0, width: 736, height: 800 }, // .main-content
      { x: 464, y: 0, width: 736, height: 800 }, // .canvas-container (holds the Desk frame)
      { x: 40, y: 0, width: 420, height: 800 }, // .chat-sidebar
    ];
    const page = jsdomPage(candidates, { width: 1200, height: 800 });
    const touched = await touch(page, '[data-testid="sheet-grid"]');
    const frame = await deriveStepFrame(page, 'add-a-sheet', touched);
    // Inside the window, and it shows the whole visible grid (477..1187).
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(1200);
    expect(frame.x).toBeLessThanOrEqual(477);
    expect(frame.x + frame.width).toBeGreaterThanOrEqual(1187);
  });

  it('a position: fixed element is not cut by a scrolling ancestor (it is not in its containing-block chain)', async () => {
    document.body.innerHTML = `
      <div class="scroller" style="overflow-x: auto; overflow-y: auto">
        <div class="dropdown-list" style="position: fixed"></div>
      </div>`;
    place(document.querySelector('.scroller')!, { x: 0, y: 0, width: 100, height: 100 });
    const list = document.querySelector('.dropdown-list')!;
    place(list, { x: 50, y: 50, width: 250, height: 200 });
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => list;
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '.dropdown-list');
    const m = await touched[0].measure();
    expect(m.box).toEqual({ x: 50, y: 50, width: 250, height: 200 });
  });

  it('a position: absolute element skips a static scrolling ancestor and is cut by its positioned one', async () => {
    document.body.innerHTML = `
      <div class="positioned" style="position: relative; overflow-x: hidden; overflow-y: hidden">
        <div class="static-scroller" style="overflow-x: auto; overflow-y: auto">
          <div class="pop" style="position: absolute"></div>
        </div>
      </div>`;
    place(document.querySelector('.positioned')!, { x: 0, y: 0, width: 400, height: 400 });
    place(document.querySelector('.static-scroller')!, { x: 0, y: 0, width: 100, height: 100 });
    const pop = document.querySelector('.pop')!;
    place(pop, { x: 50, y: 50, width: 500, height: 100 });
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => pop;
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '.pop');
    const m = await touched[0].measure();
    expect(m.box).toEqual({ x: 50, y: 50, width: 350, height: 100 });
  });

  it('an element scrolled entirely out of its scroll box has no box (dropped), not an error', async () => {
    document.body.innerHTML = `
      <div class="scroller" style="overflow-x: auto; overflow-y: auto">
        <div class="cell"></div>
      </div>`;
    place(document.querySelector('.scroller')!, { x: 0, y: 0, width: 100, height: 100 });
    const cell = document.querySelector('.cell')!;
    place(cell, { x: 200, y: 10, width: 100, height: 20 });
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => cell;
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '.cell');
    expect(await touched[0].measure()).toEqual({ box: null, covered: false });
  });

  it('covered is read at the centre of the visible part, not the raw centre that is scrolled away', async () => {
    document.body.innerHTML = `
      <div class="scroller" style="overflow-x: auto; overflow-y: auto">
        <div class="row"></div>
      </div>
      <div class="neighbour"></div>`;
    place(document.querySelector('.scroller')!, { x: 0, y: 0, width: 100, height: 100 });
    const row = document.querySelector('.row')!;
    const neighbour = document.querySelector('.neighbour')!;
    place(row, { x: 0, y: 0, width: 400, height: 40 });
    setWindow(1200, 800);
    // Left of the scroll box's edge the row is what is painted; right of it, the neighbour.
    (document as unknown as { elementFromPoint: (x: number) => Element }).elementFromPoint = (x: number) => (x < 100 ? row : neighbour);
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '.row');
    const m = await touched[0].measure();
    expect(m.covered, 'the visible part of the row is what is painted there').toBe(false);
    expect(m.box).toEqual({ x: 0, y: 0, width: 100, height: 40 });
  });

  it('a box running past the window is clipped to the window\'s client size', async () => {
    document.body.innerHTML = `<div class="wide"></div>`;
    const wide = document.querySelector('.wide')!;
    place(wide, { x: 1000, y: 700, width: 500, height: 300 });
    setWindow(1200, 800);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => wide;
    const touched = await touch(jsdomPage([], { width: 1200, height: 800 }), '.wide');
    const m = await touched[0].measure();
    expect(m.box).toEqual({ x: 1000, y: 700, width: 200, height: 100 });
  });
});

// #925 Q1 (Matt: yes): before `deriveStepFrame` measures anything it waits for every running,
// finite CSS animation or transition on the page to end, using the plugin's own
// `waitForFunction` (the same primitive `notifications.journey.ts` uses). No timer of ours.
describe('_frame.ts waits for the page\'s animations before measuring (#925 Q1)', () => {
  const box: Rect = { x: 100, y: 100, width: 50, height: 20 };
  const candidates: Rect[] = [{ x: 40, y: 0, width: 736, height: 800 }];
  const viewport: Viewport = { width: 1600, height: 800 };

  it('waits with the settled expression and the bound, before each of the two measuring passes', async () => {
    const page = fakeTauriPage(candidates, viewport, box);
    const touched = wireTouchedToPage(oneTouchedElement('.thing'), page);
    await deriveStepFrame(page, 'a-step', touched);
    const wait = page.waitForFunction as unknown as ReturnType<typeof vi.fn>;
    const evaluate = page.evaluate as unknown as ReturnType<typeof vi.fn>;
    expect(wait).toHaveBeenCalledTimes(2);
    for (const call of wait.mock.calls) expect(call).toEqual([FRAME_ANIMATIONS_SETTLED_EXPR, FRAME_ANIMATION_WAIT_MS]);
    const measureOrder = evaluate.mock.calls
      .map((c, i) => ({ script: c[0] as string, order: evaluate.mock.invocationCallOrder[i] }))
      .filter((c) => c.script === 'elementFromPoint')
      .map((c) => c.order);
    expect(measureOrder).toHaveLength(2);
    const waitOrder = wait.mock.invocationCallOrder;
    expect(waitOrder[0]).toBeLessThan(measureOrder[0]);
    expect(waitOrder[1]).toBeGreaterThan(measureOrder[0]);
    expect(waitOrder[1]).toBeLessThan(measureOrder[1]);
  });

  it('the bound is the screenshot stability wait\'s 10000 ms', () => {
    expect(FRAME_ANIMATION_WAIT_MS).toBe(10000);
  });

  describe('the settled expression, run for real against document.getAnimations', () => {
    const anim = (playState: string, endTime: number | null) => ({
      playState,
      effect: endTime === null ? null : { getComputedTiming: () => ({ endTime }) },
    });
    const run = (list: unknown[]) => {
      (document as unknown as { getAnimations: () => unknown[] }).getAnimations = () => list;
      return (0, eval)(FRAME_ANIMATIONS_SETTLED_EXPR) as boolean;
    };
    afterEach(() => {
      delete (document as unknown as Record<string, unknown>).getAnimations;
    });

    it('a running finite animation is not settled', () => expect(run([anim('running', 220)])).toBe(false));
    it('a pending finite animation is not settled', () => expect(run([anim('pending', 220)])).toBe(false));
    it('a running infinite animation (a spinner, a caret) is settled', () => expect(run([anim('running', Infinity)])).toBe(true));
    it('a paused animation is settled', () => expect(run([anim('paused', 220)])).toBe(true));
    it('a finished animation is settled', () => expect(run([anim('finished', 220)])).toBe(true));
    it('an idle animation is settled', () => expect(run([anim('idle', 220)])).toBe(true));
    it('no animations is settled', () => expect(run([])).toBe(true));
    it('one running finite animation among settled ones is not settled', () =>
      expect(run([anim('finished', 220), anim('running', Infinity), anim('running', 820)])).toBe(false));
  });

  // The plugin's own timeout shape, read from tauri-plugin-playwright 0.4.1 `server.rs`
  // (`throw new Error('waitForFunction timeout: ' + expr)`) wrapped by the node client as
  // `TauriPage command 'wait_for_function' failed: <error>` (`@srsholmes/tauri-playwright`
  // `command()`). The old tests used a made-up `timed out`, which the plugin never sends.
  const PLUGIN_TIMEOUT = () =>
    new Error("TauriPage command 'wait_for_function' failed: waitForFunction timeout: document.getAnimations()");

  it('a wait that never settles rejects naming the step and the animations, and returns no frame', async () => {
    const page = fakeTauriPage(candidates, viewport, box);
    const touched = wireTouchedToPage(oneTouchedElement('.thing'), page);
    (page.waitForFunction as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(PLUGIN_TIMEOUT());
    const base = (page.evaluate as unknown as (s: string) => Promise<unknown>).bind(page);
    (page as unknown as { evaluate: unknown }).evaluate = vi.fn(async (script: string) =>
      script.includes('getAnimations') ? ['desk-bloom on DIV.desk-frame'] : base(script),
    );
    await expect(deriveStepFrame(page, 'open-the-desk', touched)).rejects.toThrow(
      /journey step "open-the-desk": the page still has a running animation after 10000ms.*desk-bloom on DIV\.desk-frame/s,
    );
  });

  it('a wait that never settles still rejects when the listing itself fails', async () => {
    const page = fakeTauriPage(candidates, viewport, box);
    const touched = wireTouchedToPage(oneTouchedElement('.thing'), page);
    (page.waitForFunction as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(PLUGIN_TIMEOUT());
    (page as unknown as { evaluate: unknown }).evaluate = vi.fn(async () => {
      throw new Error('webview gone');
    });
    await expect(deriveStepFrame(page, 's', touched)).rejects.toThrow(/journey step "s": the page still has a running animation/);
  });

  it('a wait that fails for another reason says so and does not blame an animation (#1157)', async () => {
    const page = fakeTauriPage(candidates, viewport, box);
    const touched = wireTouchedToPage(oneTouchedElement('.thing'), page);
    (page.waitForFunction as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('webview gone'));
    const evaluate = vi.fn(async () => ['desk-bloom on DIV.desk-frame']);
    (page as unknown as { evaluate: unknown }).evaluate = evaluate;
    const err = await deriveStepFrame(page, 'open-the-desk', touched).then(
      () => new Error('resolved'),
      (e: Error) => e,
    );
    expect(err.message).toContain('journey step "open-the-desk": waiting for the page\'s animations failed: webview gone');
    expect(err.message).not.toContain('still has a running animation');
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('isWaitTimeout reads the plugin timeout text and the Playwright TimeoutError name only', () => {
    expect(isWaitTimeout(PLUGIN_TIMEOUT())).toBe(true);
    const named = new Error('Timeout 10000ms exceeded.');
    named.name = 'TimeoutError';
    expect(isWaitTimeout(named)).toBe(true);
    expect(isWaitTimeout(new Error('webview gone'))).toBe(false);
    expect(isWaitTimeout('waitForFunction timeout: x')).toBe(false);
  });

  it('_frame.ts writes no timer, interval, timeout wait, or sleep of its own', () => {
    const src = readFileSync('e2e/journeys/_frame.ts', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(/setTimeout|setInterval|waitForTimeout|sleep|requestAnimationFrame/);
  });
});
