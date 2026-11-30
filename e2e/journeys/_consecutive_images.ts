// #470 PR 547, §25.13 rule 15: "Two consecutive steps with identical
// images fail the run." Reed's own method (the audit that found the
// 07/08 defect in the first place) is MD5 of the screenshot file's raw
// bytes, compared pair by pair down a journey's own step sequence --
// this module is that same method, factored out so `_runner.ts` can call
// it after writing each step's PNG, and so this file's own logic can be
// unit-tested without a real Playwright/Tauri run (see
// `_consecutive_images.test.ts`).
//
// Deliberately whole-FILE MD5, not a decoded-pixel comparison (unlike
// `e2e/docs-template/compare-images.ts`'s cross-RUN unchanged-detection,
// which decodes pixels because PNG encoding carries real noise across
// SEPARATE runs/processes) -- within a single journey's own run, two
// steps that both captured the SAME already-finished frame (the 07/08
// defect) produced genuinely byte-identical files, which is exactly what
// let Reed's own MD5 pass over the green run's screenshots catch it with
// zero false positives across all seven journeys. A cross-step pixel-only
// comparison would be strictly more permissive (would also flag two
// visually-identical-but-differently-encoded frames, which is not what
// this rule is about) -- whole-file MD5 is the narrower, already-proven
// method, kept narrow on purpose.
import crypto from 'node:crypto';

/** MD5 of a screenshot's raw file bytes -- the one hash this rule compares. */
export function hashImageFile(bytes: Buffer): string {
  return crypto.createHash('md5').update(bytes).digest('hex');
}

export type HashedStep = { name: string; hash: string };

/**
 * The exact substring every rule-15 failure's message carries -- named
 * and exported the same way `_fill.ts`'s `UNFILLABLE_ELEMENT_MARKER` is,
 * so a test (or a future caller) can assert on it directly.
 */
export const CONSECUTIVE_IDENTICAL_IMAGES_MARKER = 'CONSECUTIVE_IDENTICAL_IMAGES';

/**
 * §25.13 rule 15. `previous` is `null` for a journey's first step (nothing
 * to compare against yet -- never a failure). Throws, naming BOTH steps
 * (the brief's own requirement), when `current`'s screenshot is
 * byte-identical to the step immediately before it. Pure and
 * synchronous -- `_runner.ts` is the one place that reads a PNG off disk
 * and calls `hashImageFile`; this function only ever compares two
 * already-computed hashes, which is what keeps it unit-testable with
 * plain in-memory buffers (see the self-test) rather than needing real
 * screenshot files.
 */
export function assertConsecutiveImagesDiffer(previous: HashedStep | null, current: HashedStep): void {
  if (previous !== null && previous.hash === current.hash) {
    throw new Error(
      `${CONSECUTIVE_IDENTICAL_IMAGES_MARKER}: journey steps "${previous.name}" and ` +
      `"${current.name}" produced byte-identical screenshots (md5 ${current.hash}) -- ` +
      `\u00a725.13 rule 15: two consecutive steps with identical images fail the run. This is ` +
      `the shape of defect that let steps 7/8 of generate-an-image.journey.ts capture the same ` +
      `already-finished frame twice before PR 547's fix pass 3: a step's wait resolved on a ` +
      `signal that was already true before the state it claims to show actually existed, so ` +
      `two different steps' screenshots ended up showing the exact same screen. Fix the ` +
      `earlier step's wait to depend on real app state, not a signal that resolves early.`,
    );
  }
}
