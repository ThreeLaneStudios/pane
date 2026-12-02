// #470 PR 4: the one place that knows how to run a journey's step list.
//
// A journey (the test file next to this one) is a plain-object array --
// every step is a named record with its own caption right there on the
// object literal. This file owns all the *mechanics*: running each step's
// action, asserting its check, capturing+validating a screenshot via the
// EXISTING shared helper (e2e/helpers/screenshot.ts, reused verbatim -- no
// second PNG decoder), and writing the deterministic manifest.json a later
// docs-template PR will render. Zero screenshot/manifest code lives in the
// journey file itself -- see create-an-agent.journey.ts.
//
// Round 2 (PR 474): the order is now fixed as action -> check ->
// screenshot, and a step with no check is a hard failure (see
// `runJourney` below). Before this, a step's screenshot was taken
// immediately after its action with nothing in between proving the
// resulting screen actually matched the step's own caption -- which is
// exactly how "Create an agent"'s first draft shipped a model-picker
// screenshot captured before any model was selected. The check is the
// thing that would have caught that, so it's no longer optional.
//
// #470 Part 2 round 2 (§25.13 rules 11/12, rewritten): a step no longer
// names its own screenshot frame. `runJourney` wraps the `tauriPage` it
// hands to `action`/`check` with `_frame.ts`'s recording proxy, then
// derives the frame from the real elements that step actually touched
// once both have run -- see `_frame.ts`'s own header comment for the
// full method (union, climb, pad, hard-fail on anything the derived
// frame doesn't contain).
//
// #470 bump-time journeys run (journeys.yml's `run-bump-journeys` job):
// a step that throws now also writes `failure.json` next to
// manifest.json -- `{ step: "<name>", image: "FAILED-<name>.png" | null }`
// -- carrying the one piece of information the bump-time CI job needs
// that manifest.json (which a failed journey never produces, by design,
// per this file's own header above) can't give it: which step failed,
// and a best-effort screenshot of what the app looked like at that
// moment. This is the ONLY new per-journey file the bump-time run reads;
// it introduces no journey list anywhere -- the CI job still discovers
// journeys the same way the docs-generation loop already does, by
// globbing `e2e/journeys/*.journey.ts`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from '../fixtures';
import { captureAndValidateScreenshot } from '../helpers/screenshot';
import { deriveStepFrame, withTouchedElementRecording, type TouchedElement } from './_frame';
import { hashImageFile, assertConsecutiveImagesDiffer, type HashedStep } from './_consecutive_images';
import {
  loadSeedRequirements,
  requiredCapabilitiesFor,
  assertSeedManifestSatisfiesRequirements,
  type SeedManifest,
} from './_seed_requirements';
import type { TauriPage } from '@srsholmes/tauri-playwright';

// Resolved from import.meta.url, not __dirname -- same reason
// e2e/tests/smoke.spec.ts already does this (see that file's own
// comment): correct regardless of where `playwright test` is invoked
// from.
const JOURNEYS_DIR = path.dirname(fileURLToPath(import.meta.url));

// #470 docs-template PR: a fork in a flow becomes its own journey, linked
// from the step where it branches (§25.13 rule 10 -- authoring policy; this
// is the manifest mechanism that backs it). `journey` is the target
// journey's `name` (the kebab-case identifier every journey already has),
// not a URL -- the renderer, not the manifest, decides at render time
// whether that journey currently resolves to a real page. `label` is the
// user-facing link text, hand-authored the same way a caption is -- not
// derived from `journey` mechanically, for the same reason `title` below
// isn't derived from a journey's `name` either.
//
// #470 Coverage PR 1 (§25.13 rule 18): widened from a single `JourneyFork`
// to a `JourneyStep.fork?: JourneyFork[]` array -- this is the FIRST real
// case, `create-an-agent`'s `'agent-created'` step, which already needs to
// link to both `upload-documents` (PR 2) and `answer-a-few-questions`
// (this PR) from the SAME step. A single optional field couldn't express
// "this step forks to two siblings" at all; an array handles one entry
// (this PR), two (once PR 2 lands), or any later count, with no further
// type change needed. Not exercised before this PR -- see this type's own
// prior comment, now obsolete: `create-an-agent`'s six steps had no fork
// at all until this PR added one.
export type JourneyFork = { journey: string; label: string };

export type JourneyStep = {
  /** kebab-case, used in the screenshot filename and the manifest's "name" field. */
  name: string;
  /**
   * Hand-authored, short step heading (§25.13 rule 3, extended PR 483
   * round 2) -- the generated docs page's `<h2>` for this step. Written
   * the same way `caption` is: one short phrase, not derived from `name`
   * (kebab-case, already doing double duty as the screenshot-filename
   * prefix) or mechanically split out of `caption` (a full sentence,
   * written separately so rewording one doesn't silently reword the
   * other).
   */
  title: string;
  /** End-user-facing prose, verbatim from whoever wrote the journey (§25.13 rule 3). */
  caption: string;
  /** Drives the app from the previous step's screen to this step's screen. */
  action: (tauriPage: TauriPage) => Promise<void>;
  /**
   * Asserts the screen `action` just produced actually matches what this
   * step's `caption` is about to claim. Runs AFTER `action`, BEFORE the
   * screenshot -- the runner's whole order is action -> check -> screenshot,
   * so a check failure means the screenshot is never taken for a state that
   * doesn't match its own caption. Required: a step with no check is a bug
   * in the journey file, not an optional nicety (see `runJourney` below for
   * the hard-failure enforcement).
   */
  check: (tauriPage: TauriPage) => Promise<void>;
  /**
   * Optional -- see `JourneyFork` above. An array so one step can link to
   * more than one sibling journey (§25.13 rule 18); a step with a single
   * next journey still writes a one-element array, not a bare object --
   * one shape, no union to branch on downstream.
   */
  fork?: JourneyFork[];
};

export type ManifestStep = {
  index: number;
  name: string;
  /** Carried from the step's own `title` above -- the docs page's `<h2>`. */
  title: string;
  caption: string;
  image: string;
  /** Carried through only when the step that produced it set one. */
  fork?: JourneyFork[];
};

/**
 * The full shape written to manifest.json -- named so the docs-template PR
 * can `import type` it instead of re-declaring the shape it reads (same
 * "find it, don't duplicate" rule the title field itself follows below).
 */
export type JourneyManifest = {
  journey: string;
  /** Hand-authored, human-facing page title -- see `Journey.title` below. */
  title: string;
  /** Carried from `Journey.docsSection` below -- see that field's own comment. */
  docsSection: string;
  prerequisite?: string;
  steps: ManifestStep[];
};

export type Journey = {
  /** Used for the output directory and the manifest's "journey" field. */
  name: string;
  /**
   * Hand-authored, human-facing page title (§25.13 rule 3's pattern one
   * level up from captions -- a plain string literal on the journey
   * object, reviewed the same way Matt already reviewed this journey's
   * captions). Not derived from `name` (kebab-case, doing double duty
   * already as the output directory and screenshot-filename prefix) or
   * from the slug a title eventually publishes at -- the existing site's
   * real titles aren't a mechanical transform of either, so derivation
   * would produce something subtly wrong with no way to fix it short of
   * renaming the journey.
   */
  title: string;
  /**
   * #470 Coverage PR 1 (§25.13's "every journey declares its title and
   * docs section" -- journeys.yml's generalized nav-sync step reads this,
   * not a hardcoded per-journey rename). The exact `title` of the
   * `DocGroup` in `paneapp-ai`'s `src/lib/docs/nav.ts` this journey's page
   * belongs under (e.g. `'Getting started'`, `'AI & Memory'`) -- a group
   * that file already declares, never a group this repo invents. The
   * nav-sync step fails loudly if a journey names a section nav.ts
   * doesn't have; it never creates a new top-level group on its own.
   */
  docsSection: string;
  /**
   * Page-level front matter, NOT a step -- no action, no screenshot. Renders
   * above the step list in the eventual docs template (e.g. "Before you
   * start: connect a provider in Settings › AI."). Omitted entirely from
   * the manifest when a journey has none.
   */
  prerequisite?: string;
  steps: JourneyStep[];
};

/**
 * §25.13 rule 16: reads `seed-requirements.json` for `journeyName`'s own
 * declared capabilities, then reads `seed-manifest.json` (written by
 * `seed_journey_fixture.rs`, the cross-process signal -- the Rust seed
 * step and this Playwright process are different OS processes) from
 * `PANE_TEST_ROOT`, and throws immediately if any required capability
 * isn't recorded `ok`. Entirely a no-op for a journey with no declared
 * requirement (`requiredCapabilitiesFor` returns `[]`) -- it never even
 * tries to read the manifest in that case, so a local/ad hoc run with
 * `PANE_TEST_ROOT` unset still works for every journey that needs
 * nothing extra, same as before this check existed.
 */
function preflightCheckSeedRequirements(journeyName: string): void {
  const requirements = loadSeedRequirements();
  const required = requiredCapabilitiesFor(requirements, journeyName);
  if (required.length === 0) return;

  const testRoot = process.env.PANE_TEST_ROOT;
  if (!testRoot) {
    throw new Error(
      `journey "${journeyName}" requires seed capabilities (${required.join(', ')}), but \
$PANE_TEST_ROOT is unset -- seed-manifest.json can't be located.`,
    );
  }
  const manifestPath = path.join(testRoot, 'seed-manifest.json');
  let manifest: SeedManifest | null = null;
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SeedManifest;
  }
  assertSeedManifestSatisfiesRequirements(manifest, journeyName, required);
}

/**
 * Runs every step of `journey` in order against the real app, writing one
 * PNG per step plus a deterministic manifest.json to
 * e2e/journeys-output/<journey.name>/.
 *
 * No wall-clock timestamp field anywhere in the manifest -- §25.13 "docs
 * generation must be deterministic" means the manifest's content (order,
 * names, captions) must not vary run to run. A `generatedAt` field would
 * make byte-identical reproduction impossible for no benefit the docs
 * template needs; only the PNGs' pixel bytes are allowed to vary
 * (anti-aliasing/render-timing noise), which is why the blank-frame
 * rejection in the shared helper validates *variation*, not byte-identity.
 */
export async function runJourney(journey: Journey, tauriPage: TauriPage): Promise<void> {
  const outDir = path.join(JOURNEYS_DIR, '..', 'journeys-output', journey.name);
  fs.mkdirSync(outDir, { recursive: true });
  // #470 bump-time journeys run: a retried journey (Playwright's own
  // `retries: 1` on the `journeys` project) re-enters this function from
  // scratch on the same `outDir` -- clear any failure.json a PRIOR
  // attempt left behind before this attempt writes its own result, so a
  // retry that ultimately PASSES doesn't leave a stale failure.json
  // sitting next to the fresh manifest.json it just wrote (the bump-time
  // CI job below treats "manifest.json present" as pass and reads
  // failure.json only when it's the thing present instead -- a leftover
  // failure.json from a since-fixed-by-retry attempt would misreport a
  // passing journey as failed).
  fs.rmSync(path.join(outDir, 'failure.json'), { force: true });

  // #470 seed hardening (Piece 1 + Piece 2, §25.13 rule 16): fail
  // immediately and by name -- naming the journey, the capability, and the
  // real reason -- when this journey declared a seed requirement that
  // didn't come true, BEFORE a single step runs. Without this, a journey
  // whose required capability failed to seed (e.g. the keychain write
  // dismissed, Piece 1's own failure mode) would instead discover the gap
  // indirectly, several steps and several seconds later, via its own
  // first-step selector timing out with no mention of the real cause --
  // exactly the misattributed failure Piece 1 was written to stop. No-op
  // for any journey that declares no requirement (every journey except
  // `generate-an-image` today).
  preflightCheckSeedRequirements(journey.name);

  const manifestSteps: ManifestStep[] = [];
  // §25.13 rule 15: tracks the immediately preceding step's screenshot
  // hash, so each new step's own hash can be compared against it --
  // `null` until the first step's screenshot has been written, exactly
  // mirroring `assertConsecutiveImagesDiffer`'s own "nothing to compare
  // against yet" first-step case (`_consecutive_images.ts`).
  let previousStepImage: HashedStep | null = null;

  for (const [i, step] of journey.steps.entries()) {
    await test.step(step.name, async () => {
      // #470 Part 2 round 2 (§25.13 rule 11, rewritten): `action` and
      // `check` both run against this recording wrapper, not the real
      // `tauriPage`, for exactly this step -- every element either one
      // resolves (click/fill/focus/dispatchEvent/waitForSelector/
      // isVisible/inputValue, plus the getBy*/.locator() chains) is
      // appended to `touched`. The step's own code never sees a
      // difference; `action`/`check` still take a plain `TauriPage`.
      //
      // Round 3: one recording page PER PHASE, not one for the whole
      // step -- `withTouchedElementRecording`'s third argument tags
      // every element it records with which phase made the call, so
      // `_frame.ts`'s `deriveStepFrame` can apply Matt's two different
      // rules (drop a covered ACTION element, fail the run on a covered
      // CHECK element) to the correct elements. Both wrappers push into
      // the SAME `touched` array -- the array, not the wrapper, is what
      // `deriveStepFrame` reads.
      const touched: TouchedElement[] = [];
      const actionPage = withTouchedElementRecording(tauriPage, touched, 'action');

      // #470 bump-time journeys run (§25.13 rule 3's "fail" message:
      // "naming the step that failed, with that step's screenshot
      // attached"): everything from here to the end of this `test.step`
      // callback is wrapped so a thrown error from `action`, the
      // required-check guard, `check`, `deriveStepFrame`, or
      // `captureAndValidateScreenshot` all land in the SAME catch below --
      // whichever one fails IS "the step that failed," and a best-effort,
      // un-cropped, unvalidated screenshot of whatever is on screen at
      // that instant is what ships to Matt. This screenshot is
      // deliberately captured OUTSIDE `captureAndValidateScreenshot`'s own
      // validation (blank-frame/size-floor checks): a failure screenshot
      // proving "here is what the app looked like when this broke" has a
      // different job than a passing step's screenshot proving "here is
      // what to show in the docs," and must not itself throw if the app
      // happens to be showing something `captureAndValidateScreenshot`
      // would reject (e.g. a blank/transitioning frame) -- that would
      // mask the real failure behind a screenshot-validation failure
      // instead of reporting the original error.
      try {
        await step.action(actionPage);

        // Hard failure, not a warning/skip: the runtime check backs up the
        // TypeScript `check` field being non-optional. A step without one is
        // exactly the bug that let step 2 of this journey's first draft get
        // screenshotted before its own action had actually finished (the
        // model picker, captured with nothing selected yet) -- the check is
        // what proves the screen matches the caption before a single PNG
        // byte is written.
        if (typeof step.check !== 'function') {
          throw new Error(
            `journey step "${step.name}" has no check -- every step must assert the ` +
            `screen "action" just produced before its screenshot is taken (§25.13 ` +
            `"each screenshot is taken after its action, so the result is visible").`
          );
        }
        const checkPage = withTouchedElementRecording(tauriPage, touched, 'check');
        await step.check(checkPage);

        const image = `${String(i + 1).padStart(2, '0')}-${step.name}.png`;
        // #470 Part 2 round 2 (§25.13 rules 11/12, rewritten): no step names
        // a crop any more -- the frame is derived from exactly what this
        // step touched (see `_frame.ts`), which also hard-fails the run if
        // the derived frame doesn't actually contain all of it once
        // re-measured. `paddingPx: 0` below because `deriveStepFrame`
        // already padded (and clipped to the viewport) before returning.
        const frame = await deriveStepFrame(tauriPage, step.name, touched);
        await captureAndValidateScreenshot(tauriPage, path.join(outDir, image), {}, { rect: frame, paddingPx: 0 });

        // §25.13 rule 15, right after the screenshot is written (the same
        // bytes a reader/the docs page will actually see) -- a journey
        // never opts into this, the same posture as the general
        // "image loaded" check (§25.13 image-loaded rule) and `fill`
        // (rule 14). Throws, naming both steps, INSIDE this try block --
        // same failure path as any other step error below: writes
        // failure.json, takes a best-effort failure screenshot, and fails
        // the run.
        const hash = hashImageFile(fs.readFileSync(path.join(outDir, image)));
        assertConsecutiveImagesDiffer(previousStepImage, { name: step.name, hash });
        previousStepImage = { name: step.name, hash };

        manifestSteps.push({
          index: i + 1,
          name: step.name,
          title: step.title,
          caption: step.caption,
          image,
          // Carried through only when present -- same optional-field shape
          // `prerequisite` already uses below, so a journey with no forks
          // writes no `fork` keys at all, not `fork: undefined` ones.
          ...(step.fork !== undefined ? { fork: step.fork } : {}),
        });
      } catch (err) {
        const failureImage = `FAILED-${step.name}.png`;
        let image: string | null = null;
        try {
          await tauriPage.screenshot({ path: path.join(outDir, failureImage) });
          image = failureImage;
        } catch (screenshotErr) {
          // Best-effort only -- a screenshot that can't be taken (e.g. the
          // app process already died) must not replace or hide the real
          // failure below. Logged, not thrown.
          console.log(
            `[journey failure screenshot] could not capture a screenshot for failed step ` +
            `"${step.name}": ${screenshotErr instanceof Error ? screenshotErr.message : String(screenshotErr)}`,
          );
        }
        fs.writeFileSync(
          path.join(outDir, 'failure.json'),
          JSON.stringify({ step: step.name, image }, null, 2),
        );
        throw err;
      }
    });
  }

  // #470 docs-template PR: `title` added between `journey` and
  // `prerequisite` -- same stable, hand-written key order every run, so
  // adding the field doesn't disturb the "no timestamp, stable key order"
  // determinism guarantee this comment block already describes above.
  const manifest: JourneyManifest = {
    journey: journey.name,
    title: journey.title,
    docsSection: journey.docsSection,
    ...(journey.prerequisite !== undefined ? { prerequisite: journey.prerequisite } : {}),
    steps: manifestSteps,
  };

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}
