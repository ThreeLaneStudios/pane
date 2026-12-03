import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '../fixtures';
import { captureAndValidateScreenshot } from '../helpers/screenshot';

// #585 PR 1, item 2 (the leak proof). The ONLY job of this spec is to
// produce a real screenshot of the real app, running against the real
// "anthropic-connected" seed (see .github/workflows/leak-scan-proof.yml,
// which seeds this capability with the fake marker key from
// scripts/ci/leak-scan-marker.txt before launching Pane and running this
// spec) -- so the permanent leak-scan CI step has something real to scan
// for the marker, on the one screen most likely to render a connected
// provider's credential: Settings -> AI -> Provider connections, where
// the newly-connected "Sable" (runtime_type='anthropic') card lives.
//
// This spec makes NO claim about whether the connection UI is correct --
// that is out of scope here (it is a leak-scan proof, not a feature
// test). It reuses the exact navigation steps `connect-anthropic.
// journey.ts` already proves work in CI (`tauriPage.getByTitle(
// 'Settings').click()`, then the "AI" tab, then waiting on the real
// "Provider connections" heading) rather than inventing a second way to
// reach the same screen.
const SCREENSHOT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'test-results',
  'leak-scan-anthropic.png',
);

test('Settings -> AI -> Provider connections renders with no visible marker text', async ({ tauriPage }) => {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.getByText('AI', { exact: true }).click();

  // Same wait `connect-anthropic.journey.ts`'s own first check step
  // already uses and proves works in CI.
  await tauriPage.waitForSelector('text=Provider connections', 10000);

  // Whole-window screenshot, same posture as smoke.spec.ts (no crop --
  // this spec wants whatever the AI settings tab renders, including
  // every provider card on it, not one hand-picked region that could
  // happen to exclude a real leak).
  const { onDisk } = await captureAndValidateScreenshot(tauriPage, SCREENSHOT_PATH, {});
  console.log('leak-scan-anthropic screenshot captured: on-disk bytes:', onDisk.length);
});
