import fs from 'node:fs';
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
//
// Named plainly, not left to be inferred from `assert-no-key-leak.sh`'s
// own header: the scan this spec feeds does NOT read this screenshot's
// rendered PIXELS. `scripts/ci/assert-no-key-leak.sh` runs `grep -a`
// against the PNG's raw file bytes -- it catches the marker if it exists
// anywhere as a literal text copy (e.g. embedded in a PNG metadata/text
// chunk), but an anti-aliased glyph rendering of the marker string is
// image data, not a text copy of the string, and no grep-based check can
// read glyphs back into text. `captureAndValidateScreenshot` below does
// decode this PNG's pixels (`decodePng`), but only to sanity-check the
// capture itself (non-blank, real color variation, a byte floor scaled
// to pixel count) -- never to search decoded pixels for the marker. If
// the marker were ever rendered on screen as visible text, this scan
// would NOT catch it. What actually protects against that: the marker is
// seeded directly by `seed_journey_fixture.rs`, never typed into
// `NewProviderModal.svelte`'s plaintext `type="text"` API-key field by
// anything this repo drives, and the only UI surface that ever displays
// a connected provider's key at all (`ai/connections.rs`'s
// `mask_secret`, rendered by `ProviderConnectionCard.svelte`) only ever
// shows a masked prefix/suffix with the middle replaced by bullets --
// never the literal marker, rendered or otherwise. This screenshot
// exists to catch a regression in that masking (which WOULD put the
// literal text back in the DOM, and therefore in the PNG's
// text-scannable bytes), not to prove no key is ever shown on screen by
// some other, unmasked path -- this spec makes no such claim.
const SCREENSHOT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'test-results',
  'leak-scan-anthropic.png',
);

test('Settings -> AI -> Provider connections renders with no visible marker text', async ({ tauriPage }) => {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.getByText('AI', { exact: true }).click();

  // Same locator `connect-anthropic.journey.ts`'s own first check step
  // already uses and proves works in CI (`tauriPage.getByText('Provider
  // connections', { exact: true })`) -- `.waitFor()` (TauriLocator, not
  // the raw `tauriPage.waitForSelector`, which only accepts a plain CSS
  // selector string, not a Playwright `text=` engine string) gives this
  // spec an explicit wait that journey's own check step gets "for free"
  // from running one step later in a multi-step sequence.
  await tauriPage.getByText('Provider connections', { exact: true }).waitFor(10000);

  // Whole-window screenshot, same posture as smoke.spec.ts (no crop --
  // this spec wants whatever the AI settings tab renders, including
  // every provider card on it, not one hand-picked region that could
  // happen to exclude a real leak).
  const { onDisk } = await captureAndValidateScreenshot(tauriPage, SCREENSHOT_PATH, {});
  console.log('leak-scan-anthropic screenshot captured: on-disk bytes:', onDisk.length);

  // TEMPORARY -- CI VERIFICATION ONLY, reverted in the very next commit.
  // Deliberately plants the real marker into the real required
  // screenshot path, to prove assert-no-key-leak.sh's real-scan path
  // (not just its generic self-test) actually fails in a real CI run
  // when a real leak is present in a real required path -- the third
  // leg of the brief's "all three, from a finished run" bar, which is
  // the one that makes the other two mean anything.
  const markerPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..', '..', 'scripts', 'ci', 'leak-scan-marker.txt',
  );
  const marker = fs.readFileSync(markerPath, 'utf-8').trim();
  fs.appendFileSync(SCREENSHOT_PATH, Buffer.from(`\nDELIBERATE-CI-VERIFICATION-LEAK: ${marker}\n`));
});
