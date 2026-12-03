import { defineConfig } from '@playwright/test';

export default defineConfig({
  timeout: 30000,
  globalTimeout: 5 * 60 * 1000, // 5 minutes total
  testDir: './tests',
  
  projects: [
    // #470 PR 2: lets the existing e2e/tests/smoke.spec.ts (not under any
    // tier*/ testDir, so untouched by the tier1/2/3 projects below) run via
    // `--project=smoke` from .github/workflows/e2e-linux.yml. No new test
    // content -- this only makes the pre-existing file discoverable.
    //
    // #470 (fonts PR): e2e/tests/fonts.spec.ts added to this same
    // testMatch -- a CI/environment-correctness proof (is the font stack
    // actually resolving to Inter?), same category as the existing
    // "Pane app loads"/"Pane sidebar is visible" checks, not journey
    // content. Runs via the same already-existing `--project=smoke` step
    // in e2e-linux.yml -- no new workflow step needed.
    {
      name: 'smoke',
      testMatch: /(smoke|fonts)\.spec\.ts$/,
      timeout: 30000,
    },
    // #585 PR 1 (the leak proof, item 2): its own project, deliberately
    // separate from `smoke` -- this spec needs the real
    // "anthropic-connected" seed capability active (the `smoke` project's
    // own seed call, in e2e-linux.yml's "smoke" job, requests no extra
    // capability and must stay that way), and it is run by its own new
    // workflow (.github/workflows/leak-scan-proof.yml), never by
    // e2e-linux.yml's or journeys.yml's existing jobs.
    {
      name: 'leak-scan',
      testMatch: /leak-scan-anthropic\.spec\.ts$/,
      timeout: 30000,
    },
    {
      name: 'tier1',
      testDir: './tests/tier1',
      timeout: 30000,
    },
    {
      name: 'tier2',
      testDir: './tests/tier2',
      timeout: 45000,
    },
    {
      name: 'tier3',
      testDir: './tests/tier3',
      timeout: 60000,
    },
    // #470 PR 4: journeys live under their own testDir (e2e/journeys/),
    // sibling to tests/ -- a journey is a *.journey.ts file, never swept
    // into tier1/2/3 by that directory split.
    //
    // #470 Coverage PR 1 fix pass 1 (§25.13 rule 13): no `retries` here
    // any more. Matt's original ruling (a whole-journey safety net, one
    // retry) is unchanged in substance, but Playwright's own built-in
    // retry re-enters a failed test file against whatever app process is
    // STILL RUNNING -- that is exactly the mechanism that turned one real
    // bug (connect-anthropic's missing Continue click, PR #493) into a
    // second, unrelated-looking failure (connect-venice finding the same
    // left-open modal). The retry now lives one layer up, in
    // `e2e/journeys/run-isolated.sh` (every caller runs journeys through
    // that script, never a bare `playwright test` over the whole
    // `journeys` project any more) -- each attempt there gets a freshly
    // started app and a freshly seeded fixture, so a retry can never
    // inherit a prior attempt's state the way Playwright's own retry did.
    {
      name: 'journeys',
      testDir: './journeys',
      testMatch: /\.journey\.ts$/,
      timeout: 60000,
    },
  ],
  
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report' }],
  ],
});
