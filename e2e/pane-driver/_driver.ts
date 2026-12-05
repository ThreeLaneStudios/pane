// pane-driver -- #585 PR 2 of 4 (tester panel plumbing: the driver CLI).
// Reed's scope on #585 (item 2, "How a tester agent takes one action")
// is the authority on mechanism: a tester agent needs a small CLI that
// decides one step and gets one answer back, built ON the existing
// `tauri-plugin-playwright` bridge every journey already drives through
// -- never a second driving mechanism.
//
// This module is the pure logic: parsing a query string into something
// resolvable against a real `TauriPage`, and running one of the four
// verbs. `cli.ts` is the thin process entry point (argv, socket connect,
// JSON stdout, exit code) -- kept separate so this file can be imported
// and unit-tested (`_driver.test.ts`) without opening a socket, the same
// split `_seed_requirements.ts`/`validate-seed-requirements.ts` already
// use in this repo for the identical reason.
//
// Reuse, file by file -- nothing here is a second implementation of
// anything the journeys already solved:
//   - click/fill element resolution routes through `_frame.ts`'s
//     `withTouchedElementRecording` (the SAME wrapper every journey step
//     already gets wrapped in, §25.13 rule 11's own mechanism) -- this
//     gets `fill`'s generalization to any text field (`_fill.ts`'s
//     `universalFill`, §25.13 rule 14) and `isVisible`'s image-aware
//     generalization (`_image.ts`) for free, with no second selector-
//     resolution path written here. `_frame.ts`'s own occlusion/frame
//     machinery is never invoked (the `touched` array this file collects
//     is immediately discarded) -- pane-driver has no screenshot-cropping
//     need, so only the wrapper's method-interception half is reused.
//   - `screenshot` routes through `e2e/helpers/screenshot.ts`'s
//     `captureAndValidateScreenshot` -- the same stability wait (every
//     running animation/transition finished, two consecutive captures
//     identical, §25.13 rule 8) and blank-frame rejection every journey
//     step and the `smoke` test already depend on.
//   - `read` is genuinely new (Reed's scope names it as such: "needs a
//     new ~150-250 line CLI... built on the existing primitives rather
//     than duplicating them") -- nothing in this repo already answers
//     "what's on screen, compactly" for an interactive caller. It uses
//     only `tauriPage.evaluate()`, the same primitive `_frame.ts`/
//     `_fill.ts`/`_image.ts` already build on, never a second bridge.
//
// Known, stated limit -- no "hover" verb, and none is coming without an
// upstream fix: every action this bridge drives (click, fill, focus)
// goes through `tauri-plugin-playwright`'s `webview.eval()`, a synthetic
// `MouseEvent` dispatch -- WebKitGTK does not set real CSS `:hover` state
// from a synthetic event (`docs/spec/testing.md` §25.13's own "Known
// limit — cannot hover" note; this is why #592 exists). A verb that
// looked like it hovered but silently did something else would be worse
// than no verb at all (Matt's ruling on #585), so there is deliberately
// no `hover` case below -- an unrecognized verb is a named, loud failure
// (§25.13 rule 3's own posture: a message states the real reason, in
// plain language, rather than failing silently or papering over the gap)
// -- see `cli.ts`'s `HELP` text and `docs/spec/testing.md` §25.13 rule 26
// for the same limit stated in the tool's own docs and in spec.
//
// #632 adds a `press` verb (prior commit -- see `_press.ts`'s own
// header) and, this commit, a `select` verb. `select` reuses the
// native, already-correct `TauriPage.selectOption`/
// `TauriLocator.selectOption` (confirmed by reading
// `tauri-plugin-playwright-0.4.1/src/server.rs`'s own
// `Command::SelectOption` directly -- `el.value = v; el.dispatchEvent(new
// Event('change', {bubbles:true}))`, the exact recipe `_fill.ts`'s
// `universalFill` already uses for a text field, just via a command
// that isn't broken the way `fill`'s own native command is for anything
// but an `HTMLInputElement` -- so there is nothing to work around here,
// never a second "universalSelect" reimplementing the same two lines).
// Ambiguity detection for `click`/`fill`/`select` lands in its own,
// later commit on the same issue.
import type { TauriPage } from '@srsholmes/tauri-playwright';
import { withTouchedElementRecording, type TouchedElement } from '../journeys/_frame.ts';
import { captureAndValidateScreenshot, type ScreenshotVariation } from '../helpers/screenshot.ts';
import { universalPress } from './_press.ts';

export const VERBS = ['read', 'click', 'fill', 'select', 'press', 'screenshot'] as const;
export type Verb = (typeof VERBS)[number];

export function isKnownVerb(value: string): value is Verb {
  return (VERBS as readonly string[]).includes(value);
}

/**
 * A query is "<prefix>=<value>" -- the same prefixes `read`'s own
 * `elements[].query` field reports back, so a query copied verbatim from
 * `read`'s output always resolves the same element `click`/`fill` would.
 * A bare string with no recognized prefix (or no "=" at all) is treated
 * as a plain CSS selector -- the one fallback every existing journey
 * selector (`tauriPage.click('[data-testid="..."]')`, etc.) already
 * relies on, so an author can still pass a raw selector directly.
 */
export type Query =
  | { kind: 'testid' | 'title' | 'text' | 'placeholder' | 'label'; value: string }
  | { kind: 'role'; role: string; name?: string }
  | { kind: 'css'; value: string };

export function parseQuery(raw: string): Query {
  const eq = raw.indexOf('=');
  if (eq === -1) return { kind: 'css', value: raw };
  const prefix = raw.slice(0, eq);
  const value = raw.slice(eq + 1);
  switch (prefix) {
    case 'testid':
    case 'title':
    case 'text':
    case 'placeholder':
    case 'label':
      return { kind: prefix, value };
    case 'role': {
      const colon = value.indexOf(':');
      return colon === -1
        ? { kind: 'role', role: value }
        : { kind: 'role', role: value.slice(0, colon), name: value.slice(colon + 1) };
    }
    case 'css':
      return { kind: 'css', value };
    default:
      // An unrecognized prefix (e.g. a bare selector that happens to
      // contain "=", like `[data-x="y"]`) is not an error -- the whole
      // original string becomes the CSS selector, never silently dropping
      // the part before "=".
      return { kind: 'css', value: raw };
  }
}

/**
 * Resolves a parsed `Query` against `page` -- always the SAME `getBy*`
 * methods `_frame.ts`'s own `LOCATOR_FACTORIES` list names, so a `Query`
 * this file doesn't recognize falls through to `css` rather than a
 * silent no-match.
 */
export function resolveQuery(
  page: TauriPage,
  q: Query,
): { selector: string } | { locator: ReturnType<TauriPage['locator']> } {
  switch (q.kind) {
    case 'testid':
      return { locator: page.getByTestId(q.value) };
    case 'title':
      return { locator: page.getByTitle(q.value) };
    case 'text':
      return { locator: page.getByText(q.value) };
    case 'placeholder':
      return { locator: page.getByPlaceholder(q.value) };
    case 'label':
      return { locator: page.getByLabel(q.value) };
    case 'role':
      return { locator: page.getByRole(q.role, q.name !== undefined ? { name: q.name } : undefined) };
    case 'css':
      return { selector: q.value };
  }
}

/**
 * Executed inside the webview via `tauriPage.evaluate()` -- the ONLY new
 * driving logic this PR adds (see this file's own header). Deliberately
 * compact, not exhaustive: this output is read by an agent with a
 * limited context window, so a full accessibility-tree dump is the
 * failure mode this is written to avoid, not thoroughness (Reed's scope,
 * Matt's own flag: "if read returns the full DOM text... context grows
 * much faster across 120 turns").
 *
 * Written with string concatenation, not template-literal
 * interpolation, everywhere inside this script -- this whole constant IS
 * a template literal in the OUTER (TypeScript) scope, so a `${...}` here
 * would be evaluated by `tsc`/Node at MODULE LOAD time, not inside the
 * webview at CALL time, which is never what any site below wants.
 */
export const READ_SCRIPT = `(() => {
  var MAX_ELEMENTS = 40;
  var MAX_LABEL = 60;
  var MAX_TEXT = 2000;

  function compact(s) {
    return (s || '').replace(/\\s+/g, ' ').trim();
  }

  function isVisible(el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function labelFor(el) {
    var aria = el.getAttribute('aria-label');
    if (aria) return compact(aria).slice(0, MAX_LABEL);
    var title = el.getAttribute('title');
    if (title) return compact(title).slice(0, MAX_LABEL);
    var placeholder = el.getAttribute('placeholder');
    if (placeholder) return compact(placeholder).slice(0, MAX_LABEL);
    var text = compact(el.innerText !== undefined ? el.innerText : el.textContent);
    if (text) return text.slice(0, MAX_LABEL);
    if ('value' in el && el.value) return compact(String(el.value)).slice(0, MAX_LABEL);
    return '';
  }

  // The SAME prefixes parseQuery (TypeScript side, this file) knows how
  // to read back -- a query this function emits always round-trips
  // through click/fill to the exact same element, never a
  // reimplementation that could drift from the parser.
  function queryFor(el) {
    var testid = el.getAttribute('data-testid');
    if (testid) return 'testid=' + testid;
    var title = el.getAttribute('title');
    if (title) return 'title=' + title;
    var placeholder = el.getAttribute('placeholder');
    if (placeholder) return 'placeholder=' + placeholder;
    var text = compact(el.innerText !== undefined ? el.innerText : el.textContent);
    if (text && text.length > 0 && text.length <= 40) return 'text=' + text;
    var tag = el.tagName.toLowerCase();
    var cls = (el.className && typeof el.className === 'string') ? el.className.split(/\\s+/).filter(Boolean)[0] : '';
    return 'css=' + (cls ? tag + '.' + cls : tag);
  }

  var SELECTOR = 'button, a[href], input, textarea, select, [role="button"], [role="link"], ' +
    '[role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"], ' +
    '[contenteditable="true"], [data-testid]';

  var all = Array.prototype.slice.call(document.querySelectorAll(SELECTOR));
  var elements = [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.disabled) continue;
    if (!isVisible(el)) continue;
    elements.push({
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      label: labelFor(el),
      query: queryFor(el),
    });
  }

  var elementCountTotal = elements.length;
  var text = compact(document.body.innerText || document.body.textContent || '');
  var textTruncated = text.length > MAX_TEXT;

  return {
    text: textTruncated ? text.slice(0, MAX_TEXT) + '\u2026' : text,
    textTruncated: textTruncated,
    elements: elements.slice(0, MAX_ELEMENTS),
    elementCountTotal: elementCountTotal,
    elementsTruncated: elementCountTotal > MAX_ELEMENTS,
  };
})()`;

export type ReadElement = { role: string; label: string; query: string };
export type ReadResult = {
  text: string;
  textTruncated: boolean;
  elements: ReadElement[];
  elementCountTotal: number;
  elementsTruncated: boolean;
};

export type ScreenshotResult = { path: string; bytes: number; variation: ScreenshotVariation };

/**
 * For `press` only: derives the resolve-expression shape `_press.ts`'s
 * `universalPress` (and `_fill.ts`'s `universalFill`) shares -- a JS
 * expression, evaluated inside the webview, yielding the real element
 * or `null` -- from whatever `resolveQuery` already resolved. Never a
 * separate "which real element" implementation for `press`, just a
 * different ACTION once that element is found. `_jsFind` is real but
 * private-by-TS-convention-only on a `TauriLocator` (`_frame.ts`'s own
 * `AnyLocator` type already documents and relies on this same fact for
 * the identical reason) -- reading it here, rather than re-deriving a
 * selector, is what keeps `press` targeting the exact same element
 * `click`/`fill` would for a `text=`/`label=` query.
 */
function resolveExprForResolved(resolved: { selector: string } | { locator: ReturnType<TauriPage['locator']> }): string {
  if ('selector' in resolved) {
    return `document.querySelector(${JSON.stringify(resolved.selector)})`;
  }
  const loc = resolved.locator as unknown as { selector?: string; _jsFind?: string };
  return loc._jsFind ?? `document.querySelector(${JSON.stringify(loc.selector)})`;
}

/**
 * Runs one verb against the real `tauriPage` and returns the value that
 * becomes `result` in the CLI's one-line `{ok, result}` JSON output
 * (`cli.ts`). Throws on any failure -- naming the real reason, never a
 * generic message (§25.13 rule 3's own posture, applied to this tool's
 * own errors) -- which `cli.ts` turns into `{ok: false, error: "..."}`.
 */
export async function runVerb(tauriPage: TauriPage, verb: Verb, args: string[]): Promise<unknown> {
  switch (verb) {
    case 'read': {
      return tauriPage.evaluate<ReadResult>(READ_SCRIPT);
    }
    case 'click': {
      const [query] = args;
      if (!query) {
        throw new Error('click requires a query argument, e.g. `pane-driver click "title=Settings"`');
      }
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parseQuery(query));
      if ('selector' in resolved) {
        await page.click(resolved.selector);
      } else {
        await resolved.locator.click();
      }
      return { clicked: query };
    }
    case 'fill': {
      const [query, text] = args;
      if (!query || text === undefined) {
        throw new Error('fill requires a query and text argument, e.g. `pane-driver fill "testid=foo" "hello"`');
      }
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parseQuery(query));
      if ('selector' in resolved) {
        // `page.fill` is intercepted by `_frame.ts`'s `withTouchedElementRecording`
        // and routed through `_fill.ts`'s `universalFill` -- §25.13 rule 14,
        // never a second fill implementation here.
        await page.fill(resolved.selector, text);
      } else {
        await resolved.locator.fill(text);
      }
      return { filled: query };
    }
    case 'select': {
      const [query, value] = args;
      if (!query || value === undefined) {
        throw new Error(
          'select requires a query and a value argument, e.g. `pane-driver select "testid=theme-select" "Dark"` ' +
            '-- value is the target <option>\'s "value" attribute, or its text when it has none (the same ' +
            'resolution a real `<select>.value = ...` assignment already follows)',
        );
      }
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parseQuery(query));
      // #632 Piece 1: `TauriPage.selectOption`/`TauriLocator.selectOption`
      // are the plugin's own, ALREADY-CORRECT native commands -- see this
      // file's own header for why there is nothing to work around here.
      if ('selector' in resolved) {
        await page.selectOption(resolved.selector, value);
      } else {
        await resolved.locator.selectOption(value);
      }
      return { selected: query, value };
    }
    case 'press': {
      const [query, key] = args;
      if (!query || key === undefined) {
        throw new Error(
          'press requires a query and a key argument, e.g. `pane-driver press "testid=chat-input" "Enter"` or ' +
            '`pane-driver press "css=body" "Control+k"` for a document-level shortcut',
        );
      }
      // #632 Piece 2: `press` bypasses the native `press` command
      // entirely -- see `_press.ts`'s own header for why (no modifier
      // support in the native command, confirmed by reading the Rust
      // plugin's own source). `resolveQuery` still does the actual
      // element resolution (unchanged, same as click/fill);
      // `resolveExprForResolved` only translates that already-resolved
      // target into the resolveExpr shape `universalPress` (and
      // `universalFill`) share.
      const resolved = resolveQuery(tauriPage, parseQuery(query));
      await universalPress(tauriPage, resolveExprForResolved(resolved), key);
      return { pressed: query, key };
    }
    case 'screenshot': {
      const [outPath] = args;
      if (!outPath) {
        throw new Error('screenshot requires an output path argument, e.g. `pane-driver screenshot /tmp/out.png`');
      }
      // §25.13 rule 8: waits for visual stability, rejects a blank
      // frame -- the same gate every journey step and the `smoke` test
      // already depend on, not a second screenshot primitive.
      const { onDisk, variation } = await captureAndValidateScreenshot(tauriPage, outPath, {});
      const result: ScreenshotResult = { path: outPath, bytes: onDisk.length, variation };
      return result;
    }
  }
}
