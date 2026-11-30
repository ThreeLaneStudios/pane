// #470 PR 547 -- permanent self-test for §25.13 rule 15
// (`_consecutive_images.ts`). Same shape as `_fill.test.ts`/
// `_image.test.ts`: the real function, both directions, a named-failure
// assertion rather than a bare non-zero/falsy check.
import { describe, it, expect } from 'vitest';
import {
  hashImageFile,
  assertConsecutiveImagesDiffer,
  CONSECUTIVE_IDENTICAL_IMAGES_MARKER,
  type HashedStep,
} from './_consecutive_images';

describe('hashImageFile — the real md5, not a stub', () => {
  it('two byte-identical buffers hash the same', () => {
    const a = Buffer.from([1, 2, 3, 4, 5]);
    const b = Buffer.from([1, 2, 3, 4, 5]);
    expect(hashImageFile(a)).toBe(hashImageFile(b));
  });

  it('two different buffers hash differently', () => {
    const a = Buffer.from([1, 2, 3, 4, 5]);
    const b = Buffer.from([1, 2, 3, 4, 6]);
    expect(hashImageFile(a)).not.toBe(hashImageFile(b));
  });
});

describe('assertConsecutiveImagesDiffer — §25.13 rule 15, both directions', () => {
  it('FAILS the run when two consecutive steps hash identically, naming BOTH steps', () => {
    const step7: HashedStep = { name: 'ask-for-an-image', hash: hashImageFile(Buffer.from('same frame')) };
    const step8: HashedStep = { name: 'image-appears-in-chat', hash: hashImageFile(Buffer.from('same frame')) };

    let thrown: Error | null = null;
    try {
      assertConsecutiveImagesDiffer(step7, step8);
    } catch (e) {
      thrown = e as Error;
    }

    expect(thrown).not.toBeNull();
    expect(thrown!.message).toContain(CONSECUTIVE_IDENTICAL_IMAGES_MARKER);
    // Both step names, by requirement ("a message naming both steps") --
    // asserted on the actual step names, not a stand-in, so this test
    // would catch a future refactor that dropped one of the two.
    expect(thrown!.message).toContain('ask-for-an-image');
    expect(thrown!.message).toContain('image-appears-in-chat');
  });

  it('PASSES when two consecutive steps hash differently — the normal, every-step-shows-something-new case', () => {
    const stepA: HashedStep = { name: 'open-image-generation', hash: hashImageFile(Buffer.from('screen A')) };
    const stepB: HashedStep = { name: 'pick-a-provider', hash: hashImageFile(Buffer.from('screen B')) };

    expect(() => assertConsecutiveImagesDiffer(stepA, stepB)).not.toThrow();
  });

  it('PASSES on a journey\'s first step — nothing to compare against yet', () => {
    const first: HashedStep = { name: 'open-image-generation', hash: hashImageFile(Buffer.from('anything')) };
    expect(() => assertConsecutiveImagesDiffer(null, first)).not.toThrow();
  });

  it('does not false-positive on two DIFFERENT steps that happen to be non-adjacent with the same hash — rule 15 only ever compares to the IMMEDIATELY previous step, which is `_runner.ts`\'s job to track, not this function\'s to search for', () => {
    // This function only ever sees one "previous" at a time -- it has no
    // way to compare against anything further back, by construction. The
    // test exists to document that constraint, not to exercise new logic.
    const stepA: HashedStep = { name: 'step-a', hash: 'deadbeef' };
    const stepB: HashedStep = { name: 'step-b', hash: 'cafef00d' };
    const stepC: HashedStep = { name: 'step-c', hash: 'deadbeef' }; // same hash as A, NOT adjacent to it
    expect(() => assertConsecutiveImagesDiffer(stepA, stepB)).not.toThrow();
    expect(() => assertConsecutiveImagesDiffer(stepB, stepC)).not.toThrow();
  });
});
