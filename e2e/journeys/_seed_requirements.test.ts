// #470 seed hardening -- permanent self-test for `_seed_requirements.ts`,
// §25.13 rule 16's two "fails loudly, by name" guarantees. Both directions
// asserted for each guarantee, same bar #547's self-tests (`_image.test.ts`,
// `_fill.test.ts`) already set -- a self-test that only exercises the
// passing case proves nothing about the failing one, and vice versa.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateSeedRequirementsJourneyNames,
  assertSeedManifestSatisfiesRequirements,
  requiredCapabilitiesFor,
  type SeedManifest,
} from './_seed_requirements';

describe('validateSeedRequirementsJourneyNames — §25.13 rule 16, "a journey name with no matching journey file fails the run, by name"', () => {
  it('FAILS, naming the journey, when a key has no matching journey file', () => {
    expect(() =>
      validateSeedRequirementsJourneyNames(
        { 'generate-an-imagee': ['openrouter-connected'] },
        ['generate-an-image', 'create-an-agent'],
      ),
    ).toThrowError(/generate-an-imagee/);
  });

  it('names every unmatched key, not just the first', () => {
    expect(() =>
      validateSeedRequirementsJourneyNames(
        { 'bogus-one': ['x'], 'bogus-two': ['y'] },
        ['create-an-agent'],
      ),
    ).toThrowError(/bogus-one.*bogus-two|bogus-two.*bogus-one/s);
  });

  it('PASSES when every key matches a real journey file', () => {
    expect(() =>
      validateSeedRequirementsJourneyNames(
        { 'generate-an-image': ['openrouter-connected'] },
        ['generate-an-image', 'create-an-agent'],
      ),
    ).not.toThrow();
  });

  it('PASSES on an empty requirements object -- nothing to validate', () => {
    expect(() =>
      validateSeedRequirementsJourneyNames({}, ['generate-an-image']),
    ).not.toThrow();
  });
});

describe('requiredCapabilitiesFor', () => {
  it('returns the declared list for a known journey', () => {
    expect(
      requiredCapabilitiesFor({ 'generate-an-image': ['openrouter-connected'] }, 'generate-an-image'),
    ).toEqual(['openrouter-connected']);
  });

  it('returns an empty array for a journey with no entry', () => {
    expect(
      requiredCapabilitiesFor({ 'generate-an-image': ['openrouter-connected'] }, 'create-an-agent'),
    ).toEqual([]);
  });
});

describe('assertSeedManifestSatisfiesRequirements — §25.13 rule 16, "the runner\'s pre-flight check fails immediately, naming the journey, the capability, and the real reason"', () => {
  it('FAILS, naming the journey, the capability, and the real reason, when the manifest recorded an error', () => {
    const manifest: SeedManifest = {
      requested: ['openrouter-connected'],
      outcomes: {
        'openrouter-connected': { status: 'error', reason: 'Secret Service: unlock prompt was dismissed' },
      },
    };
    expect(() =>
      assertSeedManifestSatisfiesRequirements(manifest, 'generate-an-image', ['openrouter-connected']),
    ).toThrowError(/generate-an-image.*openrouter-connected.*unlock prompt was dismissed/s);
  });

  it('FAILS, naming the journey and capability, when the manifest has no entry for the required capability at all', () => {
    const manifest: SeedManifest = { requested: [], outcomes: {} };
    expect(() =>
      assertSeedManifestSatisfiesRequirements(manifest, 'generate-an-image', ['openrouter-connected']),
    ).toThrowError(/generate-an-image.*openrouter-connected/s);
  });

  it('FAILS when the manifest is entirely missing (null) and a capability is required', () => {
    expect(() =>
      assertSeedManifestSatisfiesRequirements(null, 'generate-an-image', ['openrouter-connected']),
    ).toThrowError(/generate-an-image.*openrouter-connected/s);
  });

  it('PASSES when the manifest recorded "ok" for every required capability', () => {
    const manifest: SeedManifest = {
      requested: ['openrouter-connected'],
      outcomes: { 'openrouter-connected': { status: 'ok' } },
    };
    expect(() =>
      assertSeedManifestSatisfiesRequirements(manifest, 'generate-an-image', ['openrouter-connected']),
    ).not.toThrow();
  });

  it('PASSES (never even reads the manifest) for a journey with no required capabilities', () => {
    expect(() =>
      assertSeedManifestSatisfiesRequirements(null, 'create-an-agent', []),
    ).not.toThrow();
  });
});

// #1325: `empty-app` means "do not seed at all", so the app launches as a new
// install. It cannot be mixed with a seeded capability, and a seed manifest on
// disk means the seed ran after all.
describe('the empty-app launch', () => {
  it('fails, naming the walkthrough, when empty-app is not its only entry', () => {
    for (const list of [['empty-app', 'docs-demo-seeded'], ['docs-demo-seeded', 'empty-app']]) {
      expect(() =>
        validateSeedRequirementsJourneyNames({ 'getting-started': list }, ['getting-started']),
      ).toThrowError(/getting-started.*empty-app.*only entry/s);
      expect(() => assertSeedManifestSatisfiesRequirements(null, 'getting-started', list)).toThrowError(
        /getting-started.*empty-app.*only entry/s,
      );
    }
  });

  it('accepts empty-app on its own', () => {
    expect(() =>
      validateSeedRequirementsJourneyNames({ 'getting-started': ['empty-app'] }, ['getting-started']),
    ).not.toThrow();
  });

  it('fails when a seed manifest is present, even one that says ok', () => {
    const manifest: SeedManifest = { requested: ['empty-app'], outcomes: { 'empty-app': { status: 'ok' } } };
    expect(() => assertSeedManifestSatisfiesRequirements(manifest, 'getting-started', ['empty-app'])).toThrowError(
      /getting-started.*empty-app.*seed step ran/s,
    );
  });

  it('passes when there is no seed manifest', () => {
    expect(() => assertSeedManifestSatisfiesRequirements(null, 'getting-started', ['empty-app'])).not.toThrow();
  });
});

describe('the walkthrough runner and the empty-app launch', () => {
  /** The real runner in a folder of its own, with one walkthrough. The seed
   * step, the key store, the app, and Playwright are stand-ins that only note
   * that they were called. */
  function run(requirements: string[]) {
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-empty-app-'));
    for (const dir of ['bin', 'e2e/journeys', 'scripts/ci', 'src-tauri']) fs.mkdirSync(path.join(box, dir), { recursive: true });
    for (const file of ['scripts/ci/run-journeys-isolated.sh', 'scripts/ci/journeys-evidence.sh']) fs.copyFileSync(file, path.join(box, file));
    fs.writeFileSync(path.join(box, 'e2e/journeys/zz.journey.ts'), '');
    fs.writeFileSync(path.join(box, 'e2e/journeys/validate-seed-requirements.ts'), '');
    fs.writeFileSync(path.join(box, 'e2e/journeys/seed-requirements.json'), JSON.stringify({ zz: requirements }));
    const note = (word: string) => `#!/usr/bin/env bash\necho ${word} >> "$BOX/calls"\n`;
    fs.writeFileSync(path.join(box, 'bin/cargo'), note('seed'), { mode: 0o755 });
    fs.writeFileSync(path.join(box, 'bin/npx'), note('walkthrough'), { mode: 0o755 });
    fs.writeFileSync(path.join(box, 'bin/pane'), `${note('app')}touch "$SOCKET_PATH"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(box, 'scripts/ci/keyring-attempt.sh'), 'echo "keyring-$1" >> "$BOX/calls"\n');
    fs.mkdirSync(path.join(box, 'root'));
    fs.writeFileSync(path.join(box, 'root/left-over'), '');
    const out = spawnSync('bash', ['scripts/ci/run-journeys-isolated.sh'], {
      cwd: box,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...process.env,
        PATH: `${path.join(box, 'bin')}:${process.env.PATH}`,
        BOX: box,
        PANE_BIN: path.join(box, 'bin/pane'),
        PANE_TEST_MODE: '1',
        PANE_TEST_ROOT: path.join(box, 'root'),
        PANE_TEST_DB: path.join(box, 'root/test.db'),
        JOURNEY_MAX_ATTEMPTS: '1',
        SOCKET_PATH: path.join(box, 'sock'),
      },
    });
    const calls = fs.readFileSync(path.join(box, 'calls'), 'utf8').trim().split('\n');
    const leftOver = fs.existsSync(path.join(box, 'root/left-over'));
    fs.rmSync(box, { recursive: true });
    expect(out.error, out.stdout + out.stderr).toBeUndefined();
    return { calls, leftOver };
  }

  it('skips the seed step, and only the seed step, for empty-app', () => {
    const { calls, leftOver } = run(['empty-app']);
    expect(calls).not.toContain('seed');
    // The key store starts, the app launches, the walkthrough runs, and the
    // test folder is still wiped.
    expect(calls).toEqual(expect.arrayContaining(['keyring-start', 'app', 'walkthrough', 'keyring-stop']));
    expect(leftOver).toBe(false);
  });

  it('still seeds a walkthrough that asks for anything else', () => {
    expect(run(['docs-demo-seeded']).calls).toContain('seed');
  });
});
