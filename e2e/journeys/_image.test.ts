// #470 PR 547 -- permanent self-test for `_image.ts`'s `imageAwareIsVisible`,
// the runner's general "image loaded" check. Modeled on `_fill.test.ts`'s
// own shape (jsdom, real DOM/event primitives, both directions asserted,
// not just one) -- see that file's header for why jsdom is the right
// environment here too.
//
// `naturalWidth` is not something jsdom's own image loading can produce
// (jsdom never actually decodes image bytes -- it has no real image
// codec and performs no network fetch for `<img src>`), so these fixtures
// set `naturalWidth` directly via `Object.defineProperty` to stand in for
// "the browser decoded N real pixels of width" vs. "the browser never
// decoded anything" (`naturalWidth` stays its real default, `0`, on a
// browser's own broken/unloaded `<img>` too -- this is not a test-only
// shortcut, it's the exact value a real broken image already has). What's
// under test is `imageAwareIsVisible`'s OWN logic -- the real function, the
// real generated `evaluate()` script string, run against a real DOM -- not
// a mock of it.
import { describe, it, expect, afterEach } from 'vitest';
import { imageAwareIsVisible, type EvaluatablePage } from './_image';

const jsdomPage: EvaluatablePage = {
  evaluate: <T>(script: string) => Promise.resolve(eval(script) as T),
};

function mount(el: Element): void {
  document.body.appendChild(el);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('imageAwareIsVisible — §25.13 "any check on an image passes only if naturalWidth > 0"', () => {
  it('FAILS on a broken image: the plugin says visible, but naturalWidth is 0', async () => {
    const img = document.createElement('img');
    img.id = 'broken-img';
    img.setAttribute('src', 'https://example.invalid/does-not-exist.png');
    // jsdom's own default (no real decode happened) -- made explicit so
    // this test's intent survives even if a future jsdom version starts
    // doing something unexpected here.
    Object.defineProperty(img, 'naturalWidth', { value: 0, configurable: true });
    mount(img);

    const realIsVisible = async () => true; // the plugin's real "laid out, not hidden" verdict

    const result = await imageAwareIsVisible(
      realIsVisible,
      jsdomPage,
      `document.getElementById('broken-img')`,
    );

    expect(result).toBe(false);
  });

  it('PASSES on a loaded image: the plugin says visible AND naturalWidth > 0', async () => {
    const img = document.createElement('img');
    img.id = 'good-img';
    img.setAttribute('src', 'https://example.invalid/real-photo.png');
    Object.defineProperty(img, 'naturalWidth', { value: 512, configurable: true });
    mount(img);

    const realIsVisible = async () => true;

    const result = await imageAwareIsVisible(
      realIsVisible,
      jsdomPage,
      `document.getElementById('good-img')`,
    );

    expect(result).toBe(true);
  });

  it('never calls the naturalWidth check at all if the real isVisible already says false (nothing to be "loaded")', async () => {
    const img = document.createElement('img');
    img.id = 'hidden-img';
    Object.defineProperty(img, 'naturalWidth', { value: 512, configurable: true }); // would pass if checked
    mount(img);

    const realIsVisible = async () => false; // e.g. display:none

    const result = await imageAwareIsVisible(
      realIsVisible,
      jsdomPage,
      `document.getElementById('hidden-img')`,
    );

    expect(result).toBe(false);
  });

  it('is a complete no-op for a non-<img> element — every existing isVisible call in this repo targets one of these', async () => {
    const div = document.createElement('div');
    div.id = 'plain-div';
    mount(div);

    const realIsVisible = async () => true;

    const result = await imageAwareIsVisible(
      realIsVisible,
      jsdomPage,
      `document.getElementById('plain-div')`,
    );

    expect(result).toBe(true);

    const realIsVisibleFalse = async () => false;
    const resultFalse = await imageAwareIsVisible(
      realIsVisibleFalse,
      jsdomPage,
      `document.getElementById('plain-div')`,
    );
    expect(resultFalse).toBe(false);
  });
});
