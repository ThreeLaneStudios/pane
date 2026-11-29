// TEMPORARY -- #470 coverage PR 2, fix 4 proof only. Not a real journey,
// never merged, deleted (along with its paired `_tmp-470-cov2-fix4-proof.yml`
// workflow and this whole branch) once pass 2 has read this proof's run.
//
// Deliberately fails its one step on the FIRST invocation (a marker file
// at a fixed /tmp path -- outside PANE_TEST_ROOT, so it survives the
// fresh-seed/fresh-app wipe `run-journeys-isolated.sh` does between
// attempts, which is the whole point: this has to look like a genuine
// mid-run failure-then-pass to the real retry loop, not a fixture reset).
// On the SECOND invocation it deletes the marker and passes normally.
// This exercises the real `_runner.ts` failure path (FAILED-<step>.png +
// failure.json written, error rethrown) on attempt 1, and the real
// success path on attempt 2 -- proving fix 4 (run-journeys-isolated.sh
// clearing FAILED-*.png before each attempt) leaves no failure image
// behind once the journey ultimately passes.
import fs from 'node:fs';
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const MARKER_PATH = '/tmp/470-cov2-fix4-proof-marker';

const steps: JourneyStep[] = [
  {
    name: 'fail-once-then-pass',
    title: `Proof step.`,
    caption: `Fails on attempt 1, passes on attempt 2 -- fix 4 proof only.`,
    action: async (tauriPage) => {
      await tauriPage.waitForSelector('[data-testid="sidebar"]', 10000);
      if (!fs.existsSync(MARKER_PATH)) {
        fs.writeFileSync(MARKER_PATH, 'attempt 1 ran');
        throw new Error(
          '_tmp-470-cov2-proof: deliberate forced failure on attempt 1 (fix 4 proof) -- ' +
          'expected to fail once, then pass on retry.',
        );
      }
      fs.rmSync(MARKER_PATH, { force: true });
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="sidebar"]')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: '_tmp-470-cov2-proof',
  title: 'TEMP fix-4 proof (not a real journey)',
  docsSection: 'Using Pane',
  steps,
};

test('_tmp-470-cov2-proof', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
