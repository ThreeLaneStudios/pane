// #470 seed hardening -- run once, at the top of
// scripts/ci/run-journeys-isolated.sh, before any journey's loop starts.
// Plain `node` (Node 26's native TS execution, the same convention
// e2e-linux.yml's "Generate docs page" step already uses for
// e2e/docs-template/generate.ts) -- a build step, not a Playwright test.
//
// Validates `seed-requirements.json`'s own keys against the real glob of
// journey files (§25.13 rule 16, direction 2) and exits non-zero with the
// named failure if any key doesn't match -- a typo'd journey name in that
// file must fail the run loudly, not be silently ignored (it would
// otherwise just never match anything, since every real journey looks
// itself up by its OWN correct name).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSeedRequirements, validateSeedRequirementsJourneyNames } from './_seed_requirements.ts';

const JOURNEYS_DIR = path.dirname(fileURLToPath(import.meta.url));

function knownJourneyNames(): string[] {
  return fs
    .readdirSync(JOURNEYS_DIR)
    .filter((f) => f.endsWith('.journey.ts'))
    .map((f) => f.slice(0, -'.journey.ts'.length));
}

try {
  const requirements = loadSeedRequirements();
  validateSeedRequirementsJourneyNames(requirements, knownJourneyNames());
  console.log('[validate-seed-requirements] ok -- every seed-requirements.json key matches a real journey file');
} catch (err) {
  console.error(`[validate-seed-requirements] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
