// #470 Coverage PR 1 — permanent self-test for `discoverKnownJourneys`
// (§25.13 rule 18's other half: "fix the generator so it knows every
// journey in the run, not only the one it is rendering"). See that
// function's own header comment in `known-journeys.ts` for the full
// defect this replaces. Imported from `known-journeys.ts`, not
// `generate.ts` -- `generate.ts` is a CLI entry point that calls `main()`
// unconditionally at module load (parsing `process.argv`), so importing
// it here would throw on the missing CLI args; `known-journeys.ts` is
// the pure-logic half with no such side effect, the same split
// `page.ts`/`render-prose.ts` already keep.
//
// Non-vacuity, same bar #547's/#561's self-tests were held to: reverting
// this function to the old behavior (`new Set([manifest.journey])`,
// ignoring `journeysOutputDir` entirely) makes the "sibling journey
// already published in this run" case below fail — the sibling's name
// would be absent from the returned set. Confirmed by hand before
// writing this file's assertions (see this PR's own report).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverKnownJourneys } from './known-journeys.ts';

let tmpDir: string;

function writeManifest(journeysOutputDir: string, dirName: string, journeyName: string): void {
  const dir = path.join(journeysOutputDir, dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ journey: journeyName, title: 't', docsSection: 'AI & Memory', steps: [] }),
  );
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-journeys-output-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('discoverKnownJourneys — §25.13 rule 18', () => {
  it('includes a SIBLING journey whose manifest exists in this run, not just the one directory name passed', () => {
    writeManifest(tmpDir, 'create-an-agent', 'create-an-agent');
    writeManifest(tmpDir, 'answer-a-few-questions', 'answer-a-few-questions');

    const known = discoverKnownJourneys(tmpDir);

    expect(known.has('create-an-agent')).toBe(true);
    expect(known.has('answer-a-few-questions')).toBe(true);
    expect(known.size).toBe(2);
  });

  it('skips a journey directory with no manifest.json (that journey failed this run)', () => {
    writeManifest(tmpDir, 'create-an-agent', 'create-an-agent');
    fs.mkdirSync(path.join(tmpDir, 'generate-an-image')); // no manifest.json -- failed

    const known = discoverKnownJourneys(tmpDir);

    expect(known.has('create-an-agent')).toBe(true);
    expect(known.has('generate-an-image')).toBe(false);
    expect(known.size).toBe(1);
  });

  it('skips a malformed manifest.json rather than throwing', () => {
    const dir = path.join(tmpDir, 'broken');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ not valid json');
    writeManifest(tmpDir, 'create-an-agent', 'create-an-agent');

    expect(() => discoverKnownJourneys(tmpDir)).not.toThrow();
    expect(discoverKnownJourneys(tmpDir).has('create-an-agent')).toBe(true);
  });

  it('returns an empty set when the journeys-output directory does not exist yet', () => {
    const missing = path.join(tmpDir, 'does-not-exist');
    expect(discoverKnownJourneys(missing).size).toBe(0);
  });
});
