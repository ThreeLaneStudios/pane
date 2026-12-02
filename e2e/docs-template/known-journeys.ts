// #470 Coverage PR 1 fix (§25.13 rule 18): pure logic, no `main()`, same
// split `page.ts`/`render-prose.ts` already keep from `generate.ts`'s own
// CLI entry point -- so this function is importable (by `generate.ts`
// itself, and by this file's own self-test, `known-journeys.test.ts`)
// without also running `generate.ts`'s unconditional `main()` as a side
// effect of the import.
//
// Discovers every journey that produced a `manifest.json` IN THIS RUN --
// not just the one `generate.ts`'s `main()` happens to be rendering right
// now -- by reading every sibling directory under `journeysOutputDir`
// (e.g. `e2e/journeys-output/`), the SAME directory `_runner.ts`'s
// `runJourney` writes every journey's own output under.
//
// Why the old code (`generate.ts`, pre-PR 1: `new Set([manifest.journey])`)
// was wrong: that one-element set was correct only by accident, back when
// `fork` had never been set by any real step. The first step that
// actually forks to a sibling journey (`create-an-agent`'s
// `'agent-created'`, this PR) needs to know whether that sibling ALSO
// published a page in this same run -- a fact this function's caller
// (`journeys.yml`'s publish loop) already guarantees is knowable, because
// every journey's own `runJourney` call (and therefore its
// `manifest.json`) completes before the docs-generation loop even starts
// calling `generate.ts` once per journey. Without this fix, a fork to a
// journey publishing in the SAME run would render "(coming soon)" anyway,
// self-healing only on the NEXT publish run -- the exact gap Reed's scope
// audit named as dormant-until-the-first-real-fork-exists.
//
// This is deliberately NOT the same "never `fs.readdir`" rule
// `generate.ts`'s own header comment states for `manifest.steps`' image
// filenames -- that rule is about not re-deriving an ALREADY-KNOWN,
// ordered list (the images a manifest already names) from a directory
// listing, which could silently include extra/stale files. This is the
// opposite case: there is no list anywhere of "every journey that ran
// this run" to read instead -- `journeysOutputDir`'s own directory
// entries, each gated by having a real, parseable `manifest.json` (a
// journey that FAILED never writes one, by `runJourney`'s own invariant
// -- see `_runner.ts`'s header comment), is the actual source of truth
// for that fact. A malformed or unreadable manifest is skipped, not
// thrown on -- "present" already means "valid JSON with the fields
// `runJourney` always writes," so one that isn't readable is the same as
// one that isn't there.
import fs from 'node:fs';
import path from 'node:path';
import type { JourneyManifest } from '../journeys/_runner.ts';

export function discoverKnownJourneys(journeysOutputDir: string): Set<string> {
  const known = new Set<string>();
  if (!fs.existsSync(journeysOutputDir)) return known;
  for (const entry of fs.readdirSync(journeysOutputDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const siblingManifestPath = path.join(journeysOutputDir, entry.name, 'manifest.json');
    if (!fs.existsSync(siblingManifestPath)) continue;
    try {
      const siblingManifest: JourneyManifest = JSON.parse(fs.readFileSync(siblingManifestPath, 'utf8'));
      known.add(siblingManifest.journey);
    } catch {
      // Skip -- see this file's own header comment.
    }
  }
  return known;
}
