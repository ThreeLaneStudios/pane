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
import { describe, it, expect, vi } from 'vitest';
import { deriveStepFrame, type TouchedElement, type Rect } from './_frame';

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
    throw new Error(`fakeTauriPage: unrecognized evaluate() script: ${script.slice(0, 80)}...`);
  });
  return { evaluate } as unknown as Parameters<typeof deriveStepFrame>[0];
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
