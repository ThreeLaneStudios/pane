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

## Verbs — four, nothing more

| Verb | What it does | Reuses |
| --- | --- | --- |
| `read` | Prints the visible text (compact, truncated) and the clickable elements on screen, as one JSON object. | New — `tauriPage.evaluate()`, the same primitive every other file here is built on. |
| `click <query>` | Resolves `<query>` and clicks it. | `e2e/journeys/_frame.ts`'s `withTouchedElementRecording` — the same wrapper every journey step runs through. |
| `fill <query> <text>` | Resolves `<query>` the same way `click` does, then fills it. | The SAME wrapper, which routes `fill` through `e2e/journeys/_fill.ts`'s `universalFill` (§25.13 rule 14) — never a second fill implementation. |
| `screenshot <path>` | Waits for visual stability, writes a PNG. | `e2e/helpers/screenshot.ts`'s `captureAndValidateScreenshot` (§25.13 rule 8's own stability wait and blank-frame rejection). |

Each invocation does one socket round trip and exits — never a
long-lived server a caller has to manage. Pane itself stays running
between invocations; this tool never starts or stops the app.

```
node e2e/pane-driver/cli.ts read
node e2e/pane-driver/cli.ts click "title=Settings"
node e2e/pane-driver/cli.ts fill "testid=agent-name-input" "My agent"
node e2e/pane-driver/cli.ts screenshot /tmp/out.png
node e2e/pane-driver/cli.ts --help
```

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
  `read` extraction script. Kept separate from `cli.ts` so it can be
  unit-tested without opening a socket.
- `_driver.test.ts` — the permanent self-test (`npm run test`, picked up
  by `vitest.config.ts`'s `include`).

## CI proof

`.github/workflows/pane-driver-proof.yml` is a permanent CI job (stays on
`main`, not a one-off) that proves this tool against the real debug
build: lists a screen's elements, clicks one, and verifies — by decoded
pixels, not an assumption — that the screen actually changed. See that
workflow's own header comment, or `docs/spec/testing.md` §25.13 rule 26,
for the full mechanism.
