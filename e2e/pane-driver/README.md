# pane-driver

A small CLI that drives the real **debug** Pane build through the
existing `tauri-plugin-playwright` test bridge — the same socket
(`/tmp/tauri-playwright.sock`) every journey under `e2e/journeys/`
already connects to. Built for #585 PR 2 of 4 (tester panel plumbing):
Reed's scope on [#585](https://github.com/ThreeLaneStudios/pane/issues/585)
is the authority on why this exists and how it's built — "a tester agent
needs to decide one step and get one answer back," which nothing in
`e2e/journeys/*.ts` offered before this (those files are Playwright
test-file helpers, imported into a fixed `.journey.ts` script a test
runner executes, not something a running agent can call mid-conversation).

Debug build only. This tool is a thin client of a plugin that only ever
compiles into a debug binary (#487's `#[cfg(debug_assertions)]` gating,
proven absent from release artifacts by `scripts/check-no-test-hooks-in-
binary.sh`) — it adds no new way for a release build to carry a test
hook.

## Verbs — six, nothing more

| Verb | What it does | Reuses |
| --- | --- | --- |
| `read` | Prints the visible text (compact, truncated) and the clickable elements on screen, as one JSON object. Each element carries an optional `checked` field (from `aria-checked`) for a radio/checkbox/switch — omitted entirely for anything else. | New — `tauriPage.evaluate()`, the same primitive every other file here is built on. |
| `click <query>` | Resolves `<query>` and clicks it. | `e2e/journeys/_frame.ts`'s `withTouchedElementRecording` for most query kinds; a `text=`/`label=` query resolves instead through the SAME broadened, cross-descendant match the ambiguity guard already counted (#641 — see below), never the upstream library's own narrower `getByText`/`getByLabel`. |
| `fill <query> <text>` | Resolves `<query>` the same way `click` does, then fills it. | The SAME wrapper, which routes `fill` through `e2e/journeys/_fill.ts`'s `universalFill` (§25.13 rule 14) — never a second fill implementation. |
| `select <query> <value>` | Resolves `<query>` the same way `click` does, then selects `<value>` on it — the target `<option>`'s `value` attribute, or its text when it has none. | `tauri-plugin-playwright`'s own, already-correct native `selectOption` command (confirmed by reading `server.rs`'s `Command::SelectOption` directly: `el.value = v; el.dispatchEvent(new Event('change', {bubbles:true}))`, the exact recipe `universalFill` already uses for a text field) — never a second "universalSelect". |
| `press <query> <key>` | Resolves `<query>` the same way `click` does, then dispatches a real `keydown`/`keyup` (with modifiers) for `<key>` on it — a Playwright-style spec, `"+"`-joined modifiers then the real key (`"Enter"`, `"Escape"`, `"Control+k"`, `"Shift+Tab"`). | New (`_press.ts`) — NOT the native plugin's own `press` command, which has no modifier support at all (`server.rs`'s `Command::Press` builds its `KeyboardEvent` as `{key, bubbles: true}` only, so it cannot represent a real shortcut combo). Built on `evaluate()`, the same primitive every other verb here uses. |
| `screenshot <path>` | Waits for visual stability, writes a PNG. | `e2e/helpers/screenshot.ts`'s `captureAndValidateScreenshot` (§25.13 rule 8's own stability wait and blank-frame rejection). |

Each invocation does one socket round trip and exits — never a
long-lived server a caller has to manage. Pane itself stays running
between invocations; this tool never starts or stops the app.

```
node e2e/pane-driver/cli.ts read
node e2e/pane-driver/cli.ts click "title=Settings"
node e2e/pane-driver/cli.ts fill "testid=agent-name-input" "My agent"
node e2e/pane-driver/cli.ts select "testid=frequency-select" "daily"
node e2e/pane-driver/cli.ts press "testid=chat-input" "Enter"
node e2e/pane-driver/cli.ts press "css=body" "Control+k"
node e2e/pane-driver/cli.ts screenshot /tmp/out.png
node e2e/pane-driver/cli.ts --help
```

### Ambiguity — refused, never guessed on

`click`, `fill`, and `select` all count every REAL, visible, enabled
element a query resolves to before acting. Zero or one match: unchanged
behavior. Two or more: the verb throws instead of acting on the first
match, naming the query, the total count, and every real match (its
`query` string and label, capped at 6) — e.g. `text=Send` matching both
a chat "Send" button and a task card titled "Send proposal" now refuses
rather than silently clicking whichever one `tauri-plugin-playwright`'s
own `Array.prototype.find`-based resolution happened to hit first. Make
the query more specific — copy the exact `query` field `read` reports
for the one element you mean. A limit you hit here (an ambiguous query
you cannot make more specific) is a real finding worth reporting, never
something to work around with a guess — an unreliable observation is
worse than a blocked one.

### `click` on a `text=`/`label=` query — resolves the same way `read` reported it (#641)

A radio whose visible text is split across sibling elements (no text
node directly under the control itself — `AgentCreateOverlay.svelte`'s
provider picker and `AgentPickerRows.svelte`'s captain/crew picker both
look like this) used to time out on `click`, with the real
`"timeout waiting for element"` error, on the EXACT query `read` had
just reported for it: `read`'s own query is computed from the
element's full, cross-descendant text, but `@srsholmes/tauri-playwright`'s
`getByText`/`getByLabel` only ever match an element's direct child text
nodes, which is empty for this shape. `click` now resolves a `text=`/
`label=` query through the same broadened match the ambiguity guard
above already uses to count real candidates — so the two halves of the
contract (`assertUnambiguous`'s count, and the element actually acted
on) can never disagree again. Scoped to `click` only — `fill`/`select`/
`press` still use the narrower native resolution for these two query
kinds; nothing has reported any of those three broken against a
radio-shaped target.

Output: one line of JSON on stdout. `{"ok":true,"result":...}` and exit
code 0 on success; `{"ok":false,"error":"..."}` and exit code 1 on
failure; exit code 2 for a usage error (no verb, an unknown verb,
`--help`/`-h`).

### Query syntax

A query is `<prefix>=<value>`. The prefix is one of `testid`, `title`,
`text`, `placeholder`, `label`, `role` (as `role=<role>:<name>`, the
`:<name>` part optional), or `css`. These are the exact prefixes `read`'s
own `elements[].query` field reports back, so a query copied straight
from `read`'s output always resolves the same element `click`/`fill`
would reach. A bare string with no recognized prefix (or no `=` at all)
is treated as a plain CSS selector.

## Known limit — no `hover` verb

The runner cannot produce a real hover. Every action this bridge drives
(click, fill, focus) goes through `tauri-plugin-playwright`'s
`webview.eval()`, a synthetic `MouseEvent` dispatch, not real OS pointer
movement — WebKitGTK does not set genuine CSS `:hover` state from a
synthetic event. This is a known upstream limitation
([#592](https://github.com/ThreeLaneStudios/pane/issues/592)), not
something `pane-driver` works around.

**There is deliberately no `hover` verb.** A verb that looked like it
hovered but silently did something else (e.g. a fake `:hover` class
toggle) would be worse than an absent one — a reader would trust a
result that never happened. If a flow is reachable only by hovering, that
is an app gap to report, not something to script around here. See
`e2e/pane-driver/cli.ts --help` and `docs/spec/testing.md` §25.13 rule 26
for the same limit stated in the tool's own help output and in spec.

## Files

- `cli.ts` — the process entry point: argv parsing, the one socket
  connect/disconnect, JSON stdout, exit code. Run directly with plain
  `node` (Node's native TypeScript support — the same invocation
  `e2e/docs-template/compare-images.ts` already uses), never a build
  step.
- `_driver.ts` — the pure logic: query parsing, verb dispatch, the
  `read` extraction script, and the ambiguity-detection guard
  (`assertUnambiguous`) `click`/`fill`/`select`/`press` all run before
  acting. Kept separate from `cli.ts` so it can be unit-tested without
  opening a socket.
- `_driver.test.ts` — the permanent self-test (`npm run test`, picked up
  by `vitest.config.ts`'s `include`).
- `_press.ts` — `press`'s own implementation (`universalPress`, key-spec
  parsing) — see that file's own header for why it does not route
  through the native plugin's `press` command.
- `_press.test.ts` — `_press.ts`'s own permanent self-test.

## CI proof

`.github/workflows/pane-driver-proof.yml` is a permanent CI job (stays on
`main`, not a one-off) that proves this tool against the real debug
build, every run: lists a screen's elements; clicks one and verifies —
by decoded pixels, not an assumption — that the screen actually
changed; selects a different option in a real `<select>` (the "When"
frequency dropdown in the New job form) and verifies the screen changed
the same way; presses Escape to close that same dialog and verifies the
screen changed again; runs an intentionally ambiguous `click` query and
asserts it is REFUSED (`ok:false`, every match named) rather than
silently clicking the first match; and — STATE 7, #641 — clicks a real
`role="radio"` control by the exact `text=` query `read` reports for
it and confirms it ends up genuinely `checked:true`, both directions
shown against the same running app (the pre-#641 driver swapped in and
back, no rebuild): it times out exactly the way all four #641 reports
described, then the fixed driver resolves and selects it. See that
workflow's own header comment, or `docs/spec/testing.md` §25.13 rules
26, 30, and 34, for the full mechanism.
