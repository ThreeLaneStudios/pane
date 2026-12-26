// #470 Part 2 round 3 (PR 485, Matt's ruling on comment 7242458419):
// proof that the two halves of the visibility-at-capture-time rule
// genuinely fire against the real running app -- not just read from
// `_frame.ts`'s source. Named `*.smoke.spec.ts` so it runs via the
// already-existing `--project=smoke` step in `e2e-linux.yml` (that
// project's `testMatch` already covers any `smoke.spec.ts`/`fonts.spec.ts`
// file under `e2e/tests/`, same mechanism `fonts.spec.ts` itself already
// uses to run without a dedicated workflow step) -- no workflow file is
// touched to add this.
//
// Both tests below drive the exact real-world scenario the round-3
// diagnosis names (docs/audits/2026-11-28-diagnosis-485-steps-2-5.md):
// Settings' Agents tab -> "+ New agent" -> the create-agent dialog opens
// on top of that same button, which stays mounted, real, and non-zero-
// size underneath it.
import { test, expect } from '../fixtures';
import { withTouchedElementRecording, deriveStepFrame, type TouchedElement } from '../journeys/_frame';
import type { TauriPage } from '@srsholmes/tauri-playwright';

async function openSettingsAgentsAndCreateDialog(tauriPage: TauriPage) {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.getByText('Agents', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
  await tauriPage.getByText('+ New agent', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);
}

// `e2e-linux.yml` starts exactly one Pane instance and runs BOTH the
// `smoke` and `journeys` Playwright projects against it, sequentially,
// in the same process -- state genuinely carries over between projects,
// not just between tests in this one file. Deliberately opening the
// create-agent dialog (above) and never closing it would leave it open
// for whatever runs next in the same CI job (confirmed the hard way: the
// first version of this file did exactly that and broke the real
// "Create an agent" journey's own opening step, whose check on
// `agents-captain-crew-helper` started failing -- correctly, per Half 2
// -- because this test's own leftover dialog was still covering it).
// Escape dismisses the overlay from any step (`AgentCreateOverlay.svelte`'s
// `handleKeydown`), restoring the Agents tab to the same visible state
// the journey's own opening step expects.
async function closeCreateDialog(tauriPage: TauriPage) {
  await tauriPage.press('body', 'Escape');
  await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
}

test('Half 1: a covered ACTION-touched element is dropped, frame stays tight', async ({ tauriPage }) => {
  await openSettingsAgentsAndCreateDialog(tauriPage);
  try {
    // Reproduce exactly what the real journey's 'name-your-agent' step
    // does: an ACTION touches the "+ New agent" button (the click that
    // opened the dialog now covering it) and the dialog's own name
    // field. If Half 1 is not dropping the covered button, the union
    // spans from the button (top-right of the Settings screen) to the
    // dialog card (screen centre) and the climb is forced out past
    // `.agent-create-center` -- exactly round 2's regression.
    const touched: TouchedElement[] = [];
    const actionPage = withTouchedElementRecording(tauriPage, touched, 'action');
    // The button touch already happened as part of
    // `openSettingsAgentsAndCreateDialog` above using the real
    // `tauriPage`, not this recording wrapper -- re-touch it here,
    // through the recording wrapper, in its now-covered state, which is
    // exactly what the real journey step does (its own `action` touches
    // the button, then waits for the dialog).
    await actionPage.getByText('+ New agent', { exact: true }).isVisible();
    await actionPage.isVisible('[data-testid="agent-create-name-input"]');

    const frame = await deriveStepFrame(tauriPage, 'half-1-proof-step', touched);

    // The real `.agent-create-center` dialog card is roughly centred and
    // a few hundred CSS px wide -- nowhere near the ~2400px full window
    // width round 2's regression produced. This is the same assertion
    // shape as "steps 2/5 came back to ~1176px native" in the real
    // journey run, expressed directly against the derived frame instead
    // of a screenshot's byte dimensions.
    expect(frame.width).toBeLessThan(1200);
    console.log(`[half-1-proof] derived frame: ${JSON.stringify(frame)} -- tight, not full-window: the covered "+ New agent" button was dropped, not unioned in.`);
  } finally {
    await closeCreateDialog(tauriPage);
  }
});

test('Half 2: a covered CHECK-touched element fails the run, naming step and element', async ({ tauriPage }) => {
  await openSettingsAgentsAndCreateDialog(tauriPage);
  try {
    // The authoring mistake Matt's ruling targets: a step's CHECK (not
    // its action) asserts the "+ New agent" button is visible, not
    // realizing the dialog it just opened now covers it. The library's
    // own `isVisible()` has no occlusion test (box non-zero + CSS
    // visible only) -- it would happily return `true` here, which is
    // exactly the bug class that let round 2's step 5 check silently
    // match a buried element instead of failing. Confirm that directly,
    // so this test documents the class of bug this is, not just the fix
    // for it.
    const touched: TouchedElement[] = [];
    const checkPage = withTouchedElementRecording(tauriPage, touched, 'check');
    const libraryIsVisible = await checkPage.getByText('+ New agent', { exact: true }).isVisible();
    expect(libraryIsVisible).toBe(true);

    // `deriveStepFrame` must fail the run -- not silently drop this
    // element the way it would for an ACTION touch -- naming both the
    // step and the element, per Matt's ruling ("naming the step and the
    // element, with a message telling the author to target the visible
    // element").
    await expect(deriveStepFrame(tauriPage, 'half-2-proof-step', touched)).rejects.toThrow(
      /half-2-proof-step/,
    );

    // Re-run to inspect the actual message content (`.rejects.toThrow`
    // above already proved it threw naming the step; this confirms it
    // also names the element and says why).
    const touched2: TouchedElement[] = [];
    const checkPage2 = withTouchedElementRecording(tauriPage, touched2, 'check');
    await checkPage2.getByText('+ New agent', { exact: true }).isVisible();
    let message = '';
    try {
      await deriveStepFrame(tauriPage, 'half-2-proof-step', touched2);
      throw new Error('expected deriveStepFrame to throw, it did not');
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    console.log(`[half-2-proof] deriveStepFrame's error: ${message}`);
    expect(message).toContain('half-2-proof-step');
    expect(message).toContain('+ New agent');
    expect(message).toContain('covered');
  } finally {
    await closeCreateDialog(tauriPage);
  }
});
