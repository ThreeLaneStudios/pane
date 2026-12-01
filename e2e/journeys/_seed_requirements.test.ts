// #470 seed hardening -- permanent self-test for `_seed_requirements.ts`,
// §25.13 rule 16's two "fails loudly, by name" guarantees. Both directions
// asserted for each guarantee, same bar #547's self-tests (`_image.test.ts`,
// `_fill.test.ts`) already set -- a self-test that only exercises the
// passing case proves nothing about the failing one, and vice versa.
import { describe, it, expect } from 'vitest';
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
