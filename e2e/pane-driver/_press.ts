// pane-driver -- #632 Piece 2 (a `press` verb).
//
// Why this is NOT routed through `tauri-plugin-playwright`'s own native
// `press` command (`TauriPage.press`/`TauriLocator.press`, both real,
// both already wired in `node_modules/@srsholmes/tauri-playwright` --
// confirmed by reading `dist/index.js` directly, not assumed): that
// command's own Rust-side implementation
// (`tauri-plugin-playwright-0.4.1/src/server.rs`, `Command::Press`)
// builds its `KeyboardEvent` as `{ key: <raw string>, bubbles: true }`
// ONLY -- no `ctrlKey`/`metaKey`/`shiftKey`/`altKey`, and the JS client
// passes whatever string it's given straight through as `key` with no
// parsing at all. That is enough for a bare key ("Enter", "Escape"), but
// cannot represent a real shortcut combo ("Control+k", "Meta+k" -- #624's
// own motivating case, "confirming whether a keyboard shortcut for
// search exists") at all: a real browser reports `e.key === 'k'` with
// `e.ctrlKey === true` for Control+K, never `e.key === 'Control+k'`. This
// is the same class of gap `_fill.ts` already found and fixed for `fill`
// (that file's own header: the native `fill` command is broken for
// anything that isn't an `HTMLInputElement`) -- a real, third-party
// command this repo doesn't own, insufficient for what a journey/tester
// needs, replaced here with a correct implementation built on
// `evaluate()`, the one primitive every file in this family already
// shares, never a second bridge.
//
// Key syntax mirrors Playwright's own convention on purpose (the same
// "+"-joined modifier-then-key shape `page.keyboard.press('Control+K')`
// already uses upstream) -- familiar to anyone who has written a
// Playwright test, not a new syntax invented for this tool.

/** The one capability this module needs from a `TauriPage` (or a
 * `TauriLocator`'s own `.page`) -- the exact same narrow type `_fill.ts`
 * already declares for the identical reason (never importing
 * `@srsholmes/tauri-playwright` at runtime just for this one method's
 * shape). */
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

/** The exact substring a "nothing matched -- can't press on it" failure's
 * message carries -- named and exported the same way `_fill.ts`'s
 * `UNFILLABLE_ELEMENT_MARKER` is, so a test (or a future caller) can
 * assert on it directly rather than pattern-matching prose. */
export const PRESS_NO_ELEMENT_MARKER = 'PRESS_NO_ELEMENT';

const MODIFIER_FLAGS = {
  control: 'ctrlKey',
  ctrl: 'ctrlKey',
  shift: 'shiftKey',
  alt: 'altKey',
  option: 'altKey',
  meta: 'metaKey',
  cmd: 'metaKey',
  command: 'metaKey',
} as const;

/** Best-effort `code`/`keyCode` for the key names a real shortcut
 * handler is actually likely to check (`ChatPanel.svelte`'s own
 * `handleKeyDown` checks `e.key === 'Enter'`, for example -- every named
 * key below is drawn from a real `e.key ===` check already grepped for
 * in `src/`, plus the handful of named keys the UIEvents spec itself
 * defines that a shortcut is most likely to use). `keyCode`/`which` are
 * legacy fields some older listener code still reads; best-effort, never
 * required for a modern `e.key`/`e.code` check to work. */
const NAMED_KEYS: Record<string, { key: string; code: string; keyCode: number }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  space: { key: ' ', code: 'Space', keyCode: 32 },
  ' ': { key: ' ', code: 'Space', keyCode: 32 },
};

export type ParsedKey = {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

/**
 * Parses a Playwright-style key spec -- "+"-joined modifiers, the real
 * key last ("Enter", "Escape", "Control+k", "Shift+Tab", "a"). The caller
 * writes the exact character they want `KeyboardEvent.key` to carry (a
 * real browser reports the SHIFTED character for a letter+Shift combo,
 * e.g. "K" not "k" -- this function does not transform case for you; ask
 * for exactly the `.key` value the app's own listener checks, same as
 * you would read it off a real keydown in devtools). Throws, naming the
 * real problem, on an empty spec or an unrecognized modifier name --
 * never a silent fallback to "no modifiers."
 */
export function parseKeySpec(spec: string): ParsedKey {
  const parts = spec
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new Error(`press: empty key spec -- nothing to press (got "${spec}")`);
  }
  const mainRaw = parts[parts.length - 1]!;
  const modifierParts = parts.slice(0, -1);

  const flags = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
  for (const part of modifierParts) {
    const normalized = MODIFIER_FLAGS[part.toLowerCase() as keyof typeof MODIFIER_FLAGS];
    if (!normalized) {
      throw new Error(
        `press: unrecognized modifier "${part}" in key spec "${spec}" -- expected one of Control, Shift, Alt, Meta (joined with "+", the real key last, e.g. "Control+k")`,
      );
    }
    flags[normalized] = true;
  }

  const named = NAMED_KEYS[mainRaw.toLowerCase()];
  if (named) {
    return { key: named.key, code: named.code, keyCode: named.keyCode, ...flags };
  }
  if (mainRaw.length === 1) {
    const isLetter = /[A-Za-z]/.test(mainRaw);
    const isDigit = /[0-9]/.test(mainRaw);
    const code = isLetter ? `Key${mainRaw.toUpperCase()}` : isDigit ? `Digit${mainRaw}` : mainRaw;
    return { key: mainRaw, code, keyCode: mainRaw.toUpperCase().charCodeAt(0), ...flags };
  }
  // An unrecognized, multi-character key name (e.g. "F5", "PageDown") --
  // best effort, not an error: pass `key`/`code` through verbatim with
  // `keyCode: 0` rather than refuse a key this list doesn't happen to
  // name. A listener checking `e.key === 'F5'` still sees exactly that.
  return { key: mainRaw, code: mainRaw, keyCode: 0, ...flags };
}

/**
 * Dispatches a real key press on the element `resolveExpr` (a JS
 * expression, evaluated inside the webview, yielding the real target
 * element or `null` -- the exact same contract `_fill.ts`'s
 * `universalFill` already uses, so a caller building `resolveExpr` once
 * can hand it to either) resolves to: focuses the element, fires
 * `keydown` then `keyup` (bubbling, so a `document`-level shortcut
 * listener sees it too -- e.g. testing a global search shortcut against
 * `css=body`), with every modifier flag set on BOTH events. No
 * `keypress` -- every real shortcut listener this repo's own
 * `src/`.svelte files were grepped for checks `keydown` (`ChatPanel.svelte`'s
 * own `handleKeyDown`, for one), and `keypress` is not fired by real
 * browsers for non-printable keys like Escape in the first place, so
 * mirroring it only for some keys would be its own, separate source of
 * drift from "what a real press actually fires" rather than a fix for
 * one.
 *
 * Throws, naming `PRESS_NO_ELEMENT_MARKER`, when `resolveExpr` yields
 * `null` -- never a silent no-op.
 */
export async function universalPress(
  page: EvaluatablePage,
  resolveExpr: string,
  keySpec: string,
): Promise<void> {
  const parsed = parseKeySpec(keySpec);
  const initDict = JSON.stringify({
    key: parsed.key,
    code: parsed.code,
    keyCode: parsed.keyCode,
    which: parsed.keyCode,
    ctrlKey: parsed.ctrlKey,
    shiftKey: parsed.shiftKey,
    altKey: parsed.altKey,
    metaKey: parsed.metaKey,
    bubbles: true,
    cancelable: true,
  });
  const script = `(() => {
    const el = ${resolveExpr};
    if (!el) {
      throw new Error('${PRESS_NO_ELEMENT_MARKER}: no element matched -- nothing to press on');
    }
    const init = ${initDict};
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', init));
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    return null;
  })()`;
  await page.evaluate<null>(script);
}
