// #470 PR 547 -- permanent self-test for `_fill.ts`'s `universalFill`, the
// runner's generalized `fill` (§25.13 rule 14). Modeled on
// `scripts/ci-guards/test-g9-detects-test-hooks.sh`'s own shape (build a
// tiny throwaway fixture, prove the real detection/behavior against it in
// BOTH directions -- the thing that's supposed to pass passes, the thing
// that's supposed to fail fails with a NAMED message, never just a
// non-zero/falsy result) -- adapted here to jsdom fixtures instead of a
// compiled C binary, since what's under test is DOM/event behavior, not a
// binary scan.
//
// Runs under vitest (`npm run test`, the pre-existing "test" CI job in
// `.github/workflows/ci.yml`/`nightly-tests.yml`) -- `vitest.config.ts`'s
// `include` is widened by this PR to also pick up
// `e2e/journeys/**/*.test.ts` (previously `src/**` only) so this file is
// actually collected; see that config's own comment. `environment: 'jsdom'`
// (already the suite-wide default) is exactly what `universalFill`'s
// generated script needs: real `HTMLInputElement`/`HTMLTextAreaElement`
// property descriptors, real `Event`/`InputEvent` dispatch, real listener
// invocation -- the same primitives the webview `evaluate()` runs this
// script against in a real journey, not a hand-rolled stand-in for them.
//
// `page.evaluate` here is `(script) => Promise.resolve(eval(script))` --
// this is NOT mocking `universalFill`'s own logic (that would prove
// nothing about whether the generated script is actually correct); it is
// standing in for the one thing a real `TauriPage.evaluate` call does that
// jsdom can't: round-trip through a webview socket. The script string
// itself -- the actual code this module ships -- runs for real, against a
// real DOM, every time this test runs.
import { describe, it, expect, afterEach } from 'vitest';
import { universalFill, UNFILLABLE_ELEMENT_MARKER, type EvaluatablePage } from './_fill';

/** `EvaluatablePage` backed by the real jsdom `eval`, not a mock of
 * `universalFill`'s own behavior -- see this file's header. */
const jsdomPage: EvaluatablePage = {
  evaluate: <T>(script: string) => Promise.resolve(eval(script) as T),
};

function mount(el: Element): void {
  document.body.appendChild(el);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('universalFill — the three supported text-field kinds (§25.13 rule 14)', () => {
  it('fills an <input>: sets .value AND fires input+change so a bound listener sees it', async () => {
    const input = document.createElement('input');
    input.id = 'the-input';
    mount(input);

    let inputEventSeen = false;
    let changeEventSeen = false;
    input.addEventListener('input', () => { inputEventSeen = true; });
    input.addEventListener('change', () => { changeEventSeen = true; });

    await universalFill(jsdomPage, `document.getElementById('the-input')`, 'hello input');

    expect(input.value).toBe('hello input');
    expect(inputEventSeen).toBe(true);
    expect(changeEventSeen).toBe(true);
  });

  it('fills a <textarea>: the exact shape that broke in run 46508358621 — ' +
     'sets .value AND fires input+change, never touching the ' +
     'HTMLInputElement.prototype setter a <textarea> is not an instance of', async () => {
    const textarea = document.createElement('textarea');
    textarea.id = 'the-textarea';
    mount(textarea);

    let inputEventSeen = false;
    textarea.addEventListener('input', () => { inputEventSeen = true; });

    await universalFill(jsdomPage, `document.getElementById('the-textarea')`, 'hello textarea');

    expect(textarea.value).toBe('hello textarea');
    expect(inputEventSeen).toBe(true);
  });

  it('fills a contenteditable element: fires beforeinput THEN input, sets .textContent, no .value property involved', async () => {
    const div = document.createElement('div');
    div.id = 'the-editable';
    // `setAttribute`, not `div.contentEditable = 'true'` -- jsdom does not
    // implement the `contentEditable`/`isContentEditable` IDL properties
    // at all (confirmed: both read back `undefined`, and assigning the
    // former is silently dropped, never reflected to the attribute), so
    // `universalFill`'s own attribute-based fallback (see `_fill.ts`'s
    // comment at this exact branch) is what this fixture exercises — the
    // same attribute a real contenteditable field in the app always has
    // set directly on itself.
    div.setAttribute('contenteditable', 'true');
    mount(div);

    const order: string[] = [];
    div.addEventListener('beforeinput', () => { order.push('beforeinput'); });
    div.addEventListener('input', () => { order.push('input'); });

    await universalFill(jsdomPage, `document.getElementById('the-editable')`, 'hello contenteditable');

    expect(div.textContent).toBe('hello contenteditable');
    expect(order).toEqual(['beforeinput', 'input']);
  });
});

describe('universalFill — behaves like real typing, not a silent DOM poke (requirement 2)', () => {
  // Mirrors ChatPanel.svelte's real shape as closely as a plain-DOM fixture
  // can without compiling Svelte itself: a <textarea> whose bound value
  // only updates via an `input` listener (exactly what Svelte compiles
  // `bind:value` on a <textarea> to), and a Send-like button whose
  // `disabled` is recomputed from that same bound value -- the composer's
  // own `disabled={... || !messageInput.trim() ...}` shape, generalized
  // to assert the thing that actually matters: an `input` event is REQUIRED
  // for this to work, not merely for the value to visually appear in the
  // field.
  it('a bound textarea value AND a dependent Send-like control both update — the exact failure mode a bare .value= would produce', async () => {
    const textarea = document.createElement('textarea');
    textarea.className = 'message-input';
    mount(textarea);
    const sendBtn = document.createElement('button');
    sendBtn.disabled = true;
    mount(sendBtn);

    let boundMessage = ''; // stands in for ChatPanel.svelte's `messageInput` $state
    textarea.addEventListener('input', () => {
      boundMessage = textarea.value;
      sendBtn.disabled = boundMessage.trim().length === 0;
    });

    // Before the fill: bound state is stale/empty, Send is disabled — the
    // starting condition this test must actually exercise, not assume.
    expect(boundMessage).toBe('');
    expect(sendBtn.disabled).toBe(true);

    await universalFill(jsdomPage, `document.querySelector('.message-input')`, 'a friendly orange cat astronaut');

    expect(boundMessage).toBe('a friendly orange cat astronaut');
    expect(sendBtn.disabled).toBe(false);
  });
});

describe('universalFill — named failure on a non-text-field element (requirement 4)', () => {
  it('rejects with a message containing UNFILLABLE_ELEMENT_MARKER when the target is not an input/textarea/contenteditable', async () => {
    const button = document.createElement('button');
    button.id = 'not-fillable';
    mount(button);

    await expect(
      universalFill(jsdomPage, `document.getElementById('not-fillable')`, 'anything'),
    ).rejects.toThrow(UNFILLABLE_ELEMENT_MARKER);
  });

  it('rejects with a message containing UNFILLABLE_ELEMENT_MARKER when the selector matches nothing', async () => {
    await expect(
      universalFill(jsdomPage, `document.getElementById('does-not-exist')`, 'anything'),
    ).rejects.toThrow(UNFILLABLE_ELEMENT_MARKER);
  });
});
