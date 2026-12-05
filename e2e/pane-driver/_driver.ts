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
// #632 adds two more verbs (`select`, `press`) and one cross-cutting fix
// (ambiguity detection for `click`/`fill`/`select`) -- see each's own
// comment below for the mechanism. Still never a second driving
// mechanism: `select` reuses the native, already-correct
// `TauriPage.selectOption`/`TauriLocator.selectOption` (confirmed by
// reading `tauri-plugin-playwright-0.4.1/src/server.rs`'s own
// `Command::SelectOption` directly -- `el.value = v; dispatchEvent(new
// Event('change', {bubbles:true}))`, the exact recipe `_fill.ts`'s
// `universalFill` already uses for a text field, just not broken the way
// `fill`'s own native command is for a non-`<input>`, so there is nothing
// here to work around); `press` is new (`./_press.ts`) because the
// native `press` command IS broken for a real shortcut combo -- see that
// file's own header.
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
 * Shared JS source -- `compact`/`isVisible`/`labelFor`/`queryFor` -- used
 * by BOTH `READ_SCRIPT` below and the ambiguity-detection scripts further
 * down this file (`candidatesExprFor`/`countScript`, #632 Piece 3). One
 * definition, string-concatenated into every script that needs it,
 * rather than four separate copies that could drift apart (the same
 * AGENTS.md "one function per operation" rule this repo already applies
 * to its own Rust/SQL call sites, applied here to webview-script JS) --
 * in particular, "what counts as visible" can never silently diverge
 * between what `read` reports and what `click`/`fill`/`select`/`press`
 * treat as a real candidate. Not a template literal with `${}`
 * interpolation (same reasoning `READ_SCRIPT`'s own prior header comment
 * gave: nothing here is per-call, so there is nothing that should be
 * substituted by `tsc`/Node at module-load time) -- a plain backtick
 * string with no `${}` markers of its own, safe to splice into another
 * template literal via `${JS_SHARED_HELPERS}` (a MODULE-LOAD-TIME
 * substitution of this exact static text, not a per-call one).
 *
 * `ACTIONABLE_SELECTOR` (added for the #641 read/click radio fix) is the
 * ONE definition of "which elements `read` ever draws a `query` from" --
 * `READ_SCRIPT` below used to carry its own private copy of this exact
 * string (`var SELECTOR = ...`), and `matchExprFor`'s `text` case (further
 * down this file) had no equivalent at all. Hoisted here so both sides of
 * the read/click contract -- "what read enumerates" and "what a `text=`
 * query's broadened fallback is allowed to match" -- can never drift to
 * two different element sets, which is exactly the kind of divergence
 * #641 traced the underlying bug to in the first place.
 */
const JS_SHARED_HELPERS = `
  var MAX_LABEL = 60;

  var ACTIONABLE_SELECTOR = 'button, a[href], input, textarea, select, [role="button"], [role="link"], ' +
    '[role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"], ' +
    '[contenteditable="true"], [data-testid]';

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
`;

/**
 * Executed inside the webview via `tauriPage.evaluate()` -- the ONLY new
 * driving logic #585 PR 2 added (see this file's own header). Deliberately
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
 * webview at CALL time, which is never what any site below wants. The one
 * exception is `${JS_SHARED_HELPERS}` itself -- a deliberate, static,
 * module-load-time splice of the shared helpers above, not a per-call one
 * (see that constant's own header).
 */
export const READ_SCRIPT = `(() => {
  ${JS_SHARED_HELPERS}
  var MAX_ELEMENTS = 40;
  var MAX_TEXT = 2000;

  var all = Array.prototype.slice.call(document.querySelectorAll(ACTIONABLE_SELECTOR));
  var elements = [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.disabled) continue;
    if (!isVisible(el)) continue;
    // #641: a radio/checkbox/switch's SELECTED state never shows up in
    // its own label/query text (a radio's aria-checked attribute toggles
    // with no visible text change at all -- see AgentPickerRows.svelte/
    // AgentCreateOverlay.svelte's own radio markup, no backtick chars in
    // this comment -- this whole script is itself one outer TS template
    // literal, so a literal backtick here would terminate it early) --
    // without this, a caller has no way through read to tell "did my
    // click actually select it" apart from "did my click return" for
    // exactly the control class this issue is about. Omitted (not
    // false) for an element with no aria-checked attribute at all, so
    // this stays compact for the vast majority of elements that aren't
    // a radio/checkbox/switch.
    var ariaChecked = el.getAttribute('aria-checked');
    elements.push({
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      label: labelFor(el),
      query: queryFor(el),
      checked: ariaChecked === null ? undefined : ariaChecked === 'true',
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

export type ReadElement = { role: string; label: string; query: string; checked?: boolean };
export type ReadResult = {
  text: string;
  textTruncated: boolean;
  elements: ReadElement[];
  elementCountTotal: number;
  elementsTruncated: boolean;
};

export type ScreenshotResult = { path: string; bytes: number; variation: ScreenshotVariation };

// ---------------------------------------------------------------------------
// #632 Piece 3 -- ambiguity detection.
//
// The bug, traced to its real cause (not assumed): `click`/`fill`'s
// element resolution (`resolveQuery` above) hands a `Query` to
// `TauriPage.getByText`/`getByTitle`/etc., then calls `.click()`/`.fill()`
// on whatever locator comes back. For `getByText`/`getByLabel`
// specifically, `@srsholmes/tauri-playwright`'s OWN implementation
// (`dist/index.js`, read directly) resolves via
// `Array.from(document.querySelectorAll('*')).find(...)` -- `Array.prototype.find`,
// which returns the FIRST match and silently ignores every other one.
// The native plugin's `Click`/`Fill` commands (`server.rs`) do the exact
// same thing one level down, via a bare `document.querySelector(...)`.
// This is the literal mechanism behind #632's `text=Send` (hit a task
// card named "Send proposal" instead of the chat Send button) and
// `text=Add` (may have hit the "Add Category" label instead of the
// button) -- first-match-wins, at TWO layers, neither of which this repo
// owns or can patch (one is a third-party npm package, the other its own
// Rust plugin's compiled server loop).
//
// The library provides no reliable way to ask "how many real elements
// does this resolve to" either: `TauriLocator.count()` falls back, for a
// `_jsFind`-based locator (getByText/getByLabel), to
// `document.querySelectorAll(this.selector).length` -- but `this.selector`
// for those two is a FAKE placeholder attribute (`[data-pw-text="..."]`)
// that is never actually written to any real DOM node (grepped the
// plugin's own Rust source to confirm), so that call always returns 0.
// There is nothing upstream to reuse for counting -- this is new logic,
// not a second implementation of something the journeys already solved.
//
// The fix: before `click`/`fill`/`select` act, count every REAL, VISIBLE,
// ENABLED match for the query using logic this file owns (mirroring each
// `getBy*` method's own matching rule exactly, so "exactly one real
// match" is never a different answer from "which one the library's own
// first-match call would have picked anyway"). Zero or one match is a
// no-op here -- the verb's own existing resolution and error handling
// (the native command's "timeout waiting for X", `universalFill`'s "no
// element matched") runs completely unchanged. More than one match
// throws, naming and listing every real match (capped, with a total
// count), before anything is clicked/filled/selected -- failing loudly,
// never guessing.

/** Mirrors each `Query` kind's own matching rule from `resolveQuery`
 * above (and, for `text`, `@srsholmes/tauri-playwright`'s own `getByText`
 * `_jsFind` predicate, read directly from `dist/index.js`) -- but returns
 * an EXPRESSION yielding every real match, never just the first, which
 * is the one thing nothing upstream provides at all for `text`/`label`
 * queries (see this section's own header). `title`/`placeholder` mirror
 * the library's own default (substring, via `*=`) semantics using
 * `.includes()` on the raw attribute value rather than a CSS attribute
 * selector -- deliberately: the library's own `[title*="${text}"]`-style
 * construction has no escaping at all for a value containing a `"`,
 * which this avoids entirely by never building a CSS selector string out
 * of untrusted content in the first place. */
function matchExprFor(q: Query): string {
  switch (q.kind) {
    case 'testid':
      return `Array.from(document.querySelectorAll('[data-testid]')).filter(function(el){ return el.getAttribute('data-testid') === ${JSON.stringify(q.value)}; })`;
    case 'title':
      return `Array.from(document.querySelectorAll('[title]')).filter(function(el){ return (el.getAttribute('title') || '').includes(${JSON.stringify(q.value)}); })`;
    case 'placeholder':
      return `Array.from(document.querySelectorAll('[placeholder]')).filter(function(el){ return (el.getAttribute('placeholder') || '').includes(${JSON.stringify(q.value)}); })`;
    case 'label':
      return `(function(){
        var found = [];
        Array.from(document.querySelectorAll('label')).forEach(function(l){
          var t = l.textContent || '';
          if (t.includes(${JSON.stringify(q.value)})) {
            var f = l.getAttribute('for');
            var target = f ? document.getElementById(f) : l.querySelector('input,textarea,select');
            if (target) found.push(target);
          }
        });
        return found;
      })()`;
    case 'text':
      // Mirrors `@srsholmes/tauri-playwright`'s `getByText` `_jsFind`
      // predicate (direct-child text nodes only when the element has
      // real element children, else full `textContent`) -- `.filter()`
      // over ALL matches, where the library's own version uses `.find()`
      // for the first one only -- PLUS one addition (#641): the #585/
      // #632 bug this file's own header now documents. `read`'s own
      // `queryFor()` (JS_SHARED_HELPERS above) emits a `text=` query from
      // an element's FULL `compact(innerText)`, spanning every descendant
      // -- but the library's direct-child-only rule can structurally
      // never match that value when the text is split across child
      // elements with no real text node directly under the element
      // itself (confirmed against a real build: `AgentCreateOverlay.svelte`'s
      // provider-choice radio is `<button role="radio"><div>Anthropic</div>
      // <div>sk-a...xxxx</div></button>` -- `direct` is a single space,
      // `.trim()` is empty, so the ORIGINAL predicate returns `false` for
      // every element on the page, `read`'s own query included; a #633
      // reproduction against the real debug build confirmed `click`
      // hanging on exactly this query). Falls back to the full
      // descendant-combined text (`compact(innerText)`, the SAME
      // computation `labelFor`/`queryFor` already use) when the
      // direct-child check finds nothing to compare at all -- but ONLY
      // for an element `read`'s own `queryFor()` would ACTUALLY emit a
      // `text=` query for, in the first place. An EARLIER version of
      // this fix gated the fallback on `ACTIONABLE_SELECTOR` membership
      // alone -- caught locally, against the real debug build, before
      // this ever reached a PR: `ns-sheet`/`sessions-drawer`/
      // `app-loaded` all carry a `data-testid` (so all match
      // `ACTIONABLE_SELECTOR`, which explicitly includes `[data-testid]`
      // -- see that constant's own definition above) and all have only
      // element children (no direct text node either), so ALL THREE
      // fell into the fallback and "matched" `text=JU Juno llama3.2`
      // purely because their own full descendant text happens to
      // CONTAIN that substring somewhere deep inside -- turning one real
      // match into a FALSE four-way "ambiguous" refusal on the exact
      // query this fix exists to make resolvable. `queryFor()`'s own
      // priority order (testid > title > placeholder > text > css,
      // JS_SHARED_HELPERS above) is the actual authority on "would read
      // report a text= query for this element" -- an element carrying
      // ANY of the three higher-priority attributes would never get a
      // `text=` query from `read` regardless of its own text, so it must
      // never enter this branch either. Checking all three explicitly
      // (not just re-deriving `queryFor()` and comparing its prefix,
      // which would also have to handle the `length <= 40` cutoff and
      // recompute `compact()` a second time) keeps this one direct
      // boolean condition cheap and exactly mirrors the three checks
      // that run before `queryFor()` would ever reach its own `text`
      // branch. This can still never manufacture a NEW ambiguous match
      // against some arbitrary non-testid/title/placeholder
      // non-interactive wrapper `<div>` the way falling back to
      // `el.textContent` for every one of `querySelectorAll('*')`'s
      // results would (every ancestor up to `<body>` "contains" any
      // substring that appears anywhere on the page) -- strictly
      // additive, never removes a match the unmodified predicate already
      // found (the #632 "text=Send" test, a plain leaf `<div>` with no
      // element children, never reaches this branch at all; it still
      // matches via the existing `else` arm below, byte-for-byte
      // unchanged).
      return `Array.from(document.querySelectorAll('*')).filter(function(el){
        if (el.children.length > 0 && el.querySelector('*:not(br):not(wbr)')) {
          var direct = Array.from(el.childNodes).filter(function(n){ return n.nodeType === 3; }).map(function(n){ return n.textContent; }).join('');
          if (direct.trim()) return direct.includes(${JSON.stringify(q.value)});
          if (el.matches(ACTIONABLE_SELECTOR) && !el.getAttribute('data-testid') && !el.getAttribute('title') && !el.getAttribute('placeholder')) {
            var full = compact(el.innerText !== undefined ? el.innerText : el.textContent);
            return full.includes(${JSON.stringify(q.value)});
          }
          return false;
        }
        var t = el.textContent || '';
        return t.includes(${JSON.stringify(q.value)});
      })`;
    case 'role':
      // Mirrors the library's own `getByRole`: exact-equals `role`, and
      // exact-equals `aria-label` when a name filter was given (never a
      // substring match for either, matching `[role="x"][aria-label="y"]`).
      return q.name !== undefined
        ? `Array.from(document.querySelectorAll('[role]')).filter(function(el){ return el.getAttribute('role') === ${JSON.stringify(q.role)} && el.getAttribute('aria-label') === ${JSON.stringify(q.name)}; })`
        : `Array.from(document.querySelectorAll('[role]')).filter(function(el){ return el.getAttribute('role') === ${JSON.stringify(q.role)}; })`;
    case 'css':
      return `Array.from(document.querySelectorAll(${JSON.stringify(q.value)}))`;
  }
}

/** The real candidates for a query: every match from `matchExprFor`,
 * deduplicated, filtered to visible + enabled -- the same "actionable"
 * bar `READ_SCRIPT` already applies (`el.disabled` + `isVisible(el)`),
 * so a hidden duplicate elsewhere in the DOM (common in this app: a
 * `{#if activeTab === ...}` tab's contents, or a closed dialog's markup)
 * never manufactures a false "ambiguous" refusal for the one match a
 * reader can actually see and interact with. */
function candidatesExprFor(q: Query): string {
  return `Array.from(new Set((${matchExprFor(q)}).filter(function(el){ return isVisible(el) && !el.disabled; })))`;
}

function countScript(q: Query): string {
  return `(() => {
    ${JS_SHARED_HELPERS}
    var MAX_LISTED = 6;
    var candidates = ${candidatesExprFor(q)};
    return {
      count: candidates.length,
      elements: candidates.slice(0, MAX_LISTED).map(function(el){ return { label: labelFor(el), query: queryFor(el) }; }),
    };
  })()`;
}

export type MatchCount = { count: number; elements: ReadElement[] };

async function countMatches(tauriPage: TauriPage, query: Query): Promise<MatchCount> {
  return tauriPage.evaluate<MatchCount>(countScript(query));
}

/**
 * The ambiguity guard itself. A count of 0 or 1 is a no-op -- the
 * caller's own existing resolution/error-handling for "not found" runs
 * completely unchanged. A count of 2+ throws, naming the query, the
 * count, and every real match (capped at 6, with "...and N more" past
 * that), before the caller does anything to any element -- the whole
 * point of #632 Piece 3: failing loudly is strictly better than the
 * first-match guess that turned two of Priya's real findings into
 * "cannot say" (`text=Send` hit a task card; `text=Add` may have hit a
 * label).
 */
export async function assertUnambiguous(tauriPage: TauriPage, rawQuery: string, query: Query): Promise<void> {
  const { count, elements } = await countMatches(tauriPage, query);
  if (count <= 1) return;
  const listed = elements.map((e) => `${e.query} (${e.label || 'no label'})`).join('; ');
  const more = count > elements.length ? `, and ${count - elements.length} more` : '';
  throw new Error(
    `pane-driver: query "${rawQuery}" matched ${count} elements, refusing to guess which one -- ` +
      `${listed}${more}. Use a more specific query -- e.g. copy the exact "query" field \`read\` ` +
      `reports for the one element you mean.`,
  );
}

/**
 * For `press` only: derives the SAME resolve-expression shape
 * `_fill.ts`'s `universalFill` and `_frame.ts`'s own (private)
 * `resolveExprFor` already use (a JS expression yielding the real
 * element or `null`) from whatever `resolveQuery` already resolved --
 * never a separate "which real element" implementation for `press`, just
 * a different ACTION once that element is found. `_jsFind` is real but
 * private-by-TS-convention-only on a `TauriLocator` (`_frame.ts`'s own
 * `AnyLocator` type already documents and relies on this same fact for
 * the identical reason) -- reading it here, rather than re-deriving a
 * selector, is what keeps `press` targeting the exact same element
 * `click`/`fill` would for a `text=`/`label=` query. Safe to assume at
 * most one real candidate here specifically because every call site
 * below runs `assertUnambiguous` first and never reaches this function
 * when more than one real match exists.
 *
 * `press` ONLY -- still used for every query kind, `text`/`label`
 * included. #641 fixed `click`'s own `text=`/`label=` resolution (see
 * `textOrLabelResolveExprFor`/`universalClick` below) because that is
 * the verb all four #641 reports actually hit; `press` was not
 * reported broken for a radio (a radio is never a `press` target in
 * practice) and is deliberately left on this narrower, native
 * `loc._jsFind` path -- a real, open gap for `press`/`fill`/`select`
 * against a radio-shaped `text=`/`label=` target, not silently papered
 * over, just out of this fix's scope (nothing has reported it).
 */
function resolveExprForResolved(resolved: { selector: string } | { locator: ReturnType<TauriPage['locator']> }): string {
  if ('selector' in resolved) {
    return `document.querySelector(${JSON.stringify(resolved.selector)})`;
  }
  const loc = resolved.locator as unknown as { selector?: string; _jsFind?: string };
  return loc._jsFind ?? `document.querySelector(${JSON.stringify(loc.selector)})`;
}

/**
 * #641 fix -- the read/click contract for `text=`/`label=` queries.
 *
 * The bug, traced to its real cause (not assumed, not worked around):
 * `@srsholmes/tauri-playwright`'s OWN `getByText`/`getByLabel` (`dist/
 * index.js`, read directly -- see this file's own header, and
 * `matchExprFor`'s `text` case above) resolve via a `_jsFind` expression
 * that only ever looks at an element's DIRECT child text nodes once it
 * has real element children -- never the full, cross-descendant text
 * `read`'s own `queryFor()` (`labelFor`'s same `compact(innerText)`
 * computation) reports back as the query to copy. For a radio whose
 * label is split across sibling `<div>`s with no text node directly
 * under the button itself (confirmed against a real build:
 * `AgentCreateOverlay.svelte`'s "Choose a provider" step, and
 * `AgentPickerRows.svelte`'s captain/crew picker -- both this PR's own
 * `pane-driver-proof.yml` STATE 7 below exercises), that `_jsFind`
 * NEVER matches anything, so `TauriLocator.click()`/`.fill()` -- which,
 * for a `_jsFind`-based locator, polls that expression for up to 5s and
 * then still has to round-trip back through `evaluate`'s own socket
 * timeout -- hangs and times out on the EXACT query `read` just printed.
 * Four testers hit this independently (run 47566066084): the provider
 * chooser, the New Project agent picker, and the New Session captain
 * picker all use one of these two components.
 *
 * `assertUnambiguous` above was already fixed (#632) to count real
 * matches with this repo's OWN mirrored predicate rather than trust the
 * library's `count()` (which is always 0 for a `_jsFind` locator in the
 * first place -- see that section's header) -- #641 widens that SAME
 * mirrored predicate (`matchExprFor`'s `text` case) to actually find the
 * cross-descendant match, and this function is the other half, for
 * `click` specifically: the REAL resolution `click` uses for a `text=`/
 * `label=` query is now `candidatesExprFor`'s own first result, the
 * exact same expression `assertUnambiguous` just counted -- never a
 * second, independent "which real element" answer that could disagree
 * with what was just counted (the literal shape of the original bug:
 * `assertUnambiguous` and the real click used two different answers to
 * "does this match anything"). Self-contained (splices its OWN copy of
 * `JS_SHARED_HELPERS`, not relying on an outer script to have included
 * it) -- `fill`/`select`/`press` are NOT wired through this (see
 * `resolveExprForResolved`'s own header, and `universalClick`'s own
 * "Scope note" below, for why: nothing has reported any of those three
 * broken against a radio-shaped target).
 */
function textOrLabelResolveExprFor(q: Query): string {
  return `(function(){ ${JS_SHARED_HELPERS} var candidates = ${candidatesExprFor(q)}; return candidates[0] || null; })()`;
}

/** `true` for the two query kinds whose NATIVE resolution
 * (`@srsholmes/tauri-playwright`'s own `getByText`/`getByLabel`) is the
 * narrow, direct-child-text-only `_jsFind` #641's own header documents --
 * `testid`/`title`/`placeholder`/`role`/`css` all resolve via real CSS
 * attribute selectors already (confirmed in this file's own original
 * header comment: "the `_jsFind`-based locator (getByText/getByLabel)"
 * names only these two), so only these two ever need the
 * `textOrLabelResolveExprFor` bypass below. */
function needsBroadenedTextResolution(q: Query): q is Query & { kind: 'text' | 'label' } {
  return q.kind === 'text' || q.kind === 'label';
}

const CLICK_NO_ELEMENT_MARKER = 'CLICK_NO_ELEMENT';

/**
 * Dispatches a REAL click on `resolveExpr`'s resolved element --
 * mirroring EXACTLY what `TauriLocator.click()` already does one layer
 * down for a `_jsFind`-based locator (`el.scrollIntoView({block:
 * "center"}); el.click();`, read directly from `dist/index.js`), just
 * fed from `textOrLabelResolveExprFor`'s broadened match instead of the
 * library's own narrower one -- never a second click implementation,
 * the same action, a corrected target.
 *
 * Scope note (#641): only `click` is fixed by this function. `fill`,
 * `select`, and `press` are untouched -- `fill`/`press` target text
 * fields/keyboard-focusable controls, and `select` targets a native
 * `<select>` element; none of #641's four real reports hit any of
 * those three verbs, and a radio button (the one shape this bug is
 * about) is never a `fill`/`select` target in the first place. Widening
 * this fix to verbs nothing has actually reported broken would be
 * scope creep this PR doesn't need.
 */
async function universalClick(page: TauriPage, resolveExpr: string): Promise<void> {
  const script = `(() => {
    const el = ${resolveExpr};
    if (!el) {
      throw new Error('${CLICK_NO_ELEMENT_MARKER}: no element matched -- nothing to click');
    }
    el.scrollIntoView({ block: 'center' });
    el.click();
    return null;
  })()`;
  await page.evaluate<null>(script);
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
      const parsedQuery = parseQuery(query);
      // #632 Piece 3: refuses, loudly, before clicking anything, when
      // `query` resolves to more than one real element -- see the
      // "ambiguity detection" section above for the mechanism. Zero or
      // one match: no-op, everything below is unchanged.
      await assertUnambiguous(tauriPage, query, parsedQuery);
      // #641: a `text=`/`label=` query resolves through the SAME
      // broadened, cross-descendant match `assertUnambiguous` just
      // counted (`candidatesExprFor`/`matchExprFor`'s `text` case,
      // `textOrLabelResolveExprFor` above) -- never the library's own
      // `getByText`/`getByLabel`, whose narrow `_jsFind` (direct-child
      // text nodes only) can structurally never match an element like a
      // `role="radio"` button whose visible text is split across
      // sibling `<span>`/`<div>` children with no text node directly
      // under the button itself. Before this branch existed, `click`
      // still called `resolveQuery` -> `page.getByText(...)` below for
      // these two kinds, which is the literal #641 bug: `assertUnambiguous`
      // correctly counted ONE real match while the actual click target
      // resolution still used the library's own locator that matches
      // ZERO elements for the exact same query -- two different answers
      // to "does this match anything," resolved by making both halves
      // use the one candidate list, never two.
      if (needsBroadenedTextResolution(parsedQuery)) {
        await universalClick(tauriPage, textOrLabelResolveExprFor(parsedQuery));
        return { clicked: query };
      }
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parsedQuery);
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
      const parsedQuery = parseQuery(query);
      // #632 Piece 3: same ambiguity guard as `click` -- see that case's
      // own comment.
      await assertUnambiguous(tauriPage, query, parsedQuery);
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parsedQuery);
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
      const parsedQuery = parseQuery(query);
      // #632 Piece 3: same ambiguity guard as `click`/`fill`.
      await assertUnambiguous(tauriPage, query, parsedQuery);
      const touched: TouchedElement[] = [];
      const page = withTouchedElementRecording(tauriPage, touched, 'action');
      const resolved = resolveQuery(page, parsedQuery);
      // #632 Piece 1: `TauriPage.selectOption`/`TauriLocator.selectOption`
      // are the plugin's own, ALREADY-CORRECT native commands (confirmed
      // by reading `tauri-plugin-playwright-0.4.1/src/server.rs`'s
      // `Command::SelectOption` directly: `el.value = v; el.dispatchEvent(new
      // Event('change', {bubbles:true}))`) -- the exact event recipe
      // `_fill.ts`'s `universalFill` already uses for a text field (set the
      // real property, fire the real event the app's own `bind:value`/
      // `onchange` listens for), just via a command that isn't broken the
      // way `fill`'s own native command is for anything but an
      // `HTMLInputElement`. Reused as-is -- never a second "universalSelect"
      // reimplementing the same two lines.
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
      const parsedQuery = parseQuery(query);
      // #632 Piece 3: same ambiguity guard as `click`/`fill`/`select`.
      await assertUnambiguous(tauriPage, query, parsedQuery);
      // #632 Piece 2: `press` bypasses the native `press` command
      // entirely -- see `_press.ts`'s own header for why (no modifier
      // support in the native command, confirmed by reading the Rust
      // plugin's own source). `resolveQuery` still does the actual
      // element resolution (unchanged, same as click/fill/select);
      // `resolveExprForResolved` only translates that already-resolved
      // target into the resolveExpr shape `universalPress` (and
      // `universalFill`) share.
      const resolved = resolveQuery(tauriPage, parsedQuery);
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
