// #470 seed hardening (Piece 2) -- docs/spec/testing.md §25.13 rule 16.
//
// `e2e/journeys/seed-requirements.json` is the single, plain-data source
// of truth for "what does this journey need beyond the unconditional base
// seed (Scout/Juno)." Three different runtimes read the SAME file:
// bash (`scripts/ci/run-journeys-isolated.sh`, via a small `node` call --
// bash has no TypeScript tooling of its own), TypeScript (this module,
// and `_runner.ts`'s pre-flight check), and Rust (`seed_journey_fixture.rs`,
// via the resolved capability list handed across the process boundary as
// `PANE_JOURNEY_SEED_REQUIREMENTS` -- the Rust side never reads this JSON
// file directly, and never learns a journey's NAME at all, only capability
// tokens; see that file's own module doc comment).
//
// Everything in this file is a pure function over plain data -- no file
// I/O except `loadSeedRequirements`'s own `fs.readFileSync`, no process
// exit, no journey-file imports (importing a `.journey.ts` file directly
// would execute that file's own top-level `test(...)` registration call
// outside Playwright's own test-loader context -- a real risk, not
// guessed; see `_runner.ts`'s own header for why journey names are
// instead compared against the glob of journey FILES, never an import).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JOURNEYS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SEED_REQUIREMENTS_PATH = path.join(JOURNEYS_DIR, 'seed-requirements.json');

/** `{ "journey-name": ["capability-token", ...] }` -- the file's own shape. */
export type SeedRequirements = Record<string, string[]>;

/**
 * #1325: not a seed capability. A walkthrough that declares it starts from an
 * empty app: `run-journeys-isolated.sh` skips the seed step, so the app makes
 * its own database at launch. It is the walkthrough's only entry, and a seed
 * manifest on disk means the seed ran after all.
 */
export const EMPTY_APP = 'empty-app';

function assertEmptyAppIsAlone(journeyName: string, capabilities: string[]): void {
  if (capabilities.includes(EMPTY_APP) && capabilities.length > 1) {
    throw new Error(
      `journey "${journeyName}" declares "${EMPTY_APP}" with other entries (${capabilities.join(', ')}). ` +
      `An empty app is not seeded, so "${EMPTY_APP}" must be the only entry.`,
    );
  }
}

/** Reads and parses `seed-requirements.json`. The only I/O in this module. */
export function loadSeedRequirements(): SeedRequirements {
  const raw = fs.readFileSync(SEED_REQUIREMENTS_PATH, 'utf8');
  return JSON.parse(raw) as SeedRequirements;
}

/**
 * The capability tokens `journeyName` declares, or an empty array when it
 * declares none -- "no entry" and "an entry with an empty list" mean the
 * same thing (nothing extra requested), so every caller gets one shape to
 * handle, not two.
 */
export function requiredCapabilitiesFor(
  requirements: SeedRequirements,
  journeyName: string,
): string[] {
  return requirements[journeyName] ?? [];
}

/**
 * §25.13 rule 16, direction 2: a journey name in `seed-requirements.json`
 * with no matching `e2e/journeys/<name>.journey.ts` file fails the run,
 * by name -- a typo'd key would otherwise silently declare a requirement
 * for a journey that can never read it (every real journey's lookup is by
 * ITS OWN name, which would simply never match the typo) AND silently
 * pass validation, catching nothing. `knownJourneyNames` is the glob of
 * real journey file basenames -- the same list `run-journeys-isolated.sh`
 * already iterates -- passed in rather than re-globbed here, so this
 * function stays pure and the self-test below never touches the
 * filesystem.
 *
 * Throws naming every unmatched key at once (not just the first) -- a
 * typo'd second entry should not have to wait for a second run to surface
 * once the first is fixed.
 *
 * Also fails a list that mixes `empty-app` with anything else, so the run
 * stops before the first journey rather than seeding half of it.
 */
export function validateSeedRequirementsJourneyNames(
  requirements: SeedRequirements,
  knownJourneyNames: string[],
): void {
  const unknown = Object.keys(requirements).filter((name) => !knownJourneyNames.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `seed-requirements.json names ${unknown.length} journey(s) with no matching ` +
      `e2e/journeys/<name>.journey.ts file: ${unknown.join(', ')}. Fix the key (a typo) or ` +
      `add the journey file it refers to.`,
    );
  }
  for (const [name, capabilities] of Object.entries(requirements)) {
    assertEmptyAppIsAlone(name, capabilities);
  }
}

/** One capability's recorded outcome in `seed-manifest.json` (Rust's own output shape, mirrored here). */
export type SeedManifestOutcome = { status: 'ok' } | { status: 'error'; reason: string };

export type SeedManifest = {
  requested: string[];
  outcomes: Record<string, SeedManifestOutcome>;
};

/**
 * §25.13 rule 16, direction 1 (the pre-flight check itself): throws
 * immediately, naming the journey, the capability, and the real reason,
 * when any capability `journeyName` requires isn't recorded `ok` in
 * `manifest` -- a missing entry (the seed never ran, or ran in a
 * different process/`PANE_TEST_ROOT`) is treated the same as an explicit
 * error, never silently skipped. No-op when `requiredCapabilities` is
 * empty -- a journey that declared nothing extra never reads the manifest
 * at all.
 *
 * `empty-app` is the reverse case (#1325): it passes only when there is no
 * manifest, because any manifest means the seed step ran.
 */
export function assertSeedManifestSatisfiesRequirements(
  manifest: SeedManifest | null,
  journeyName: string,
  requiredCapabilities: string[],
): void {
  assertEmptyAppIsAlone(journeyName, requiredCapabilities);
  if (requiredCapabilities.includes(EMPTY_APP)) {
    if (manifest !== null) {
      throw new Error(
        `journey "${journeyName}" declares "${EMPTY_APP}", but seed-manifest.json is present, so the ` +
        `seed step ran and the app is not empty.`,
      );
    }
    return;
  }
  for (const capability of requiredCapabilities) {
    const outcome = manifest?.outcomes[capability];
    if (outcome === undefined) {
      throw new Error(
        `journey "${journeyName}" requires seed capability "${capability}", but ` +
        `seed-manifest.json has no outcome for it (requested=${JSON.stringify(manifest?.requested ?? [])}). ` +
        `The seed step for this journey's own process never ran, or ran against a different ` +
        `PANE_TEST_ROOT -- not the keyring, a missing step.`,
      );
    }
    if (outcome.status !== 'ok') {
      throw new Error(
        `journey "${journeyName}" requires seed capability "${capability}", which failed during ` +
        `seeding: ${outcome.reason}`,
      );
    }
  }
}
