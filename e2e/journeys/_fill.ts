// #470 PR 547: generalize `fill` to any text field (input, textarea,
// contenteditable), in the runner -- never in a journey, never in the app.
// See docs/spec/testing.md §25.13 rule 14 and the brief this file closes
// (`generate-an-image`'s chat-prompt step, run 46508358621): `fill`ing
// `ChatPanel.svelte`'s `<textarea class="message-input">` failed, both
// attempts, deterministically, with:
//
//   TauriPage command 'fill' failed: The HTMLInputElement.value setter
//   can only be used on instances of HTMLInputElement
//
// `tauri-plugin-playwright` (crates.io `tauri-plugin-playwright = "0.4"`,
// a real third-party dependency, not vendored in this repo) and its JS
// client (`@srsholmes/tauri-playwright`, `node_modules/` only) both
// implement `fill`/`TauriLocator.fill` by reading
// `HTMLInputElement.prototype.value`'s own property descriptor and
// calling its setter UNCONDITIONALLY, regardless of the resolved
// element's actual tag -- correct for an `<input>`, and a thrown
// `TypeError` (the message above) for anything else. That's a bug in
// code this repo doesn't own and can't patch from here (see this PR's
// own hard-stop: no app change, and a third-party crate/npm package is
// equally off limits) -- so this module replaces WHAT `fill` does for
// every journey, at the one place the runner already wraps `tauriPage`
// before handing it to a step's `action`/`check` (`_frame.ts`'s
// recording proxy, `withTouchedElementRecording`/`wrapLocator` below).
// A journey still just calls `tauriPage.fill(selector, text)` --
// `generate-an-image.journey.ts`'s own call is untouched by this PR,
// per the brief's explicit "no selector change, no app change."
//
// Every kind resolves through the page's own generic `evaluate()` --
// the one TauriPage method that already works on any element, since it
// just runs arbitrary JS in the webview -- rather than the plugin's
// broken 'fill'/'type_text' socket commands. `evaluate()` is NOT one of
// `_frame.ts`'s `DIRECT_METHODS`/`LOCATOR_METHODS`, so this module
// resolving through it does not, by itself, record anything for frame
// derivation -- `_frame.ts`'s call sites below still push the matching
// `TouchedElement` exactly as they did before this PR, so rule 3 (the
// recording proxy still sees the filled element) holds unchanged; see
// that file's own comments at each `fill` call site.
//
// Must ALSO fire the events the app's OWN handlers are listening for --
// a bare value/textContent assignment updates the DOM but never reaches
// Svelte's `bind:value`, which Svelte compiles to an `oninput` listener
// on an `<input>`/`<textarea>` -- a bare assignment would leave a bound
// `$state` (e.g. `ChatPanel.svelte`'s `messageInput`) stale, and any
// control gated on it (the Send button's own
// `disabled={... || !messageInput.trim() ...}`) would stay disabled
// while the journey proceeds as though it were enabled. `input` is
// fired for both `<input>` and `<textarea>` (the actual event Svelte's
// binding reacts to); `change` is fired too, matching what a real
// blur-after-typing produces, even though this app's own composer
// binding doesn't need it -- the next journey to fill a field that DOES
// need `change` (e.g. a native `<select>`-adjacent text field) must not
// need its own special case here. `contenteditable` has no `value`
// property at all; a real rich-text editor reacts to `beforeinput` (the
// event `document.execCommand('insertText', ...)` or real typing fires
// before the DOM mutates) and `input` (after) -- so this fires that
// exact pair, in that order, around the one DOM mutation this module
// makes (`el.textContent = text`).
//
// A `<select>`, a `<button>`, or any other non-text-field element is a
// named, loud failure (`UNFILLABLE_ELEMENT`) -- never a silent no-op --
// satisfying this PR's own self-test requirement (§25.13 rule 14; see
// `_fill.test.ts`) that reverting this file must make that self-test
// fail, not merely that the self-test is vacuously unreachable.

/** The one capability this module needs from a `TauriPage` (or a
 * `TauriLocator`'s own `.page`) -- narrowed so this file never imports
 * `@srsholmes/tauri-playwright` at runtime, only the one method both
 * `TauriPage.evaluate` and `TauriLocator._eval`'s underlying page
 * already provide with this exact signature. */
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

/**
 * The exact substring every "not a text field" failure's message
 * carries -- named and exported so `_fill.test.ts` (and any future
 * caller) can assert on it directly rather than pattern-matching prose
 * that might get reworded later (§25.13 rule 14's "fails with a named
 * message", required by this PR's own brief).
 */
export const UNFILLABLE_ELEMENT_MARKER = 'UNFILLABLE_ELEMENT';

/**
 * Fills `resolveExpr` (a JS expression, evaluated inside the webview,
 * yielding the real target element or `null` -- the exact same shape
 * `_frame.ts`'s `measureTouched`/`resolveExprFor` already use, so this
 * always resolves the SAME element a touch's own selector/`_jsFind`
 * would) the way a real user's typing would, for whichever of the three
 * supported kinds of text field it resolves to:
 *
 *   - `<input>`: sets `.value` through `HTMLInputElement.prototype`'s
 *     own setter (so a framework-owned property-descriptor override, if
 *     any, still runs), then fires `input` and `change`.
 *   - `<textarea>`: same shape, through `HTMLTextAreaElement.prototype`.
 *   - any OTHER element with `isContentEditable === true`: focuses it,
 *     fires `beforeinput`, sets `.textContent`, fires `input` -- the
 *     `beforeinput`/`input` pair this PR's own brief names explicitly.
 *
 * Anything else (resolves to `null`, or resolves to a real element that
 * is none of the above) throws, inside the webview, with a message
 * containing `UNFILLABLE_ELEMENT_MARKER` -- `TauriPage.command()`'s own
 * error-wrapping (`eval` is the command this routes through) surfaces
 * that message verbatim as `TauriPage command 'eval' failed: ...`, so
 * the thrown `Error`'s message always contains the marker, no matter
 * which layer above this one reports it.
 */
export async function universalFill(
  page: EvaluatablePage,
  resolveExpr: string,
  text: string,
): Promise<void> {
  const encodedText = JSON.stringify(text);
  const script = `(() => {
    const el = ${resolveExpr};
    if (!el) {
      throw new Error('${UNFILLABLE_ELEMENT_MARKER}: no element matched -- nothing to fill');
    }
    const fireInputChange = () => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    if (el.tagName === 'INPUT') {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (desc && desc.set) { desc.set.call(el, ${encodedText}); } else { el.value = ${encodedText}; }
      fireInputChange();
    } else if (el.tagName === 'TEXTAREA') {
      const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      if (desc && desc.set) { desc.set.call(el, ${encodedText}); } else { el.value = ${encodedText}; }
      fireInputChange();
    } else if (
      el.isContentEditable === true ||
      (el.getAttribute('contenteditable') !== null && el.getAttribute('contenteditable') !== 'false')
    ) {
      // The attribute check (not just the \`isContentEditable\` IDL
      // property) is what makes this branch reachable at all in jsdom
      // (\`_fill.test.ts\`'s own fixtures) -- jsdom does not implement
      // \`HTMLElement.isContentEditable\` (confirmed: both
      // \`.contentEditable\` and \`.isContentEditable\` read back
      // \`undefined\` even after \`setAttribute('contenteditable', 'true')\`),
      // while a real WebKitGTK webview (what this script actually runs
      // against in a journey) supports both. Reading the attribute
      // directly is not a test-only shortcut: it is the same thing the
      // IDL property itself is defined in terms of for an element that
      // sets its OWN attribute (as opposed to inheriting editability
      // from an ancestor, which only \`isContentEditable\` can see) --
      // this \`||\` is strictly more permissive than either check alone,
      // covering both the direct-attribute case every test fixture and
      // every real contenteditable field actually sets, and the
      // inherited-from-ancestor case a real browser's own property
      // still reports correctly.
      el.focus();
      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${encodedText} }));
      el.textContent = ${encodedText};
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: ${encodedText} }));
    } else {
      const tag = (el.tagName || 'UNKNOWN').toLowerCase();
      throw new Error('${UNFILLABLE_ELEMENT_MARKER}: target is a <' + tag + '>, not a text field (expected input, textarea, or [contenteditable])');
    }
    return null;
  })()`;
  await page.evaluate<null>(script);
}
