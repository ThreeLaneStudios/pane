#!/usr/bin/env node
// pane-driver -- #585 PR 2 of 4 (tester panel plumbing: the driver CLI).
//
// Thin process entry point ONLY -- argv parsing, the one socket round
// trip, and JSON stdout. All real logic (query parsing, verb dispatch,
// the `read` extraction script) lives in `_driver.ts`, which this file
// is the only caller of; see that file's own header for the full "how
// this reuses the existing bridge" account and the stated hover limit.
//
// One invocation == one verb == one socket connect/disconnect == one
// JSON object on stdout, then exit -- a normal synchronous CLI round
// trip, never a long-lived server a caller has to manage (Reed's scope,
// item 2: "Each subcommand prints one JSON object (`{ok, result,
// error?}`) and exits"). Pane itself stays running between invocations,
// the same already-open-socket model every journey already uses
// (`/tmp/tauri-playwright.sock`, `e2e/fixtures.ts`'s own default) --
// this tool never starts or stops the app.
//
// Usage: node e2e/pane-driver/cli.ts <read|click|fill|select|press|screenshot> [args...]
import { PluginClient, TauriPage } from '@srsholmes/tauri-playwright';
import { VERBS, isKnownVerb, runVerb } from './_driver.ts';

const DEFAULT_SOCKET_PATH = '/tmp/tauri-playwright.sock';

const HELP = `pane-driver -- drives the real debug Pane build through the existing
tauri-plugin-playwright test bridge (the same socket every journey
already uses: ${DEFAULT_SOCKET_PATH}). Debug build only -- #487's
#[cfg(debug_assertions)] gating keeps this bridge out of a release
build entirely; this tool is a thin client of it and adds no new way
for a release build to carry test hooks.

Usage:
  pane-driver read
      Prints the visible text (compact, truncated) and the clickable
      elements currently on screen, as one JSON object. Not a full
      accessibility-tree dump -- this output is read by an agent with a
      limited context window, so compactness is the point, not
      thoroughness.

  pane-driver click <query>
      Resolves <query> and clicks it. <query> is "<prefix>=<value>",
      where <prefix> is one of: testid, title, text, placeholder, label,
      role, css -- the exact prefixes "read"'s own elements[].query
      field reports back, so a query copied straight from "read"'s
      output always resolves the same element. A bare string with no
      recognized prefix is treated as a plain CSS selector.

      A <query> that resolves to more than one real, visible element is
      REFUSED, not guessed on: click/fill/select/press all count every
      real match first and throw, naming the query and listing every
      match (its "query" and label, capped at 6), before touching
      anything. Make the query more specific -- e.g. use the exact
      "query" field "read" reports for the one element you mean.

  pane-driver fill <query> <text>
      Resolves <query> the same way "click" does, then fills it. Routes
      through the journey runner's own universalFill
      (docs/spec/testing.md §25.13 rule 14) -- works on <input>,
      <textarea>, and [contenteditable], never a second fill
      implementation.

  pane-driver select <query> <value>
      Resolves <query> the same way "click" does, then selects <value>
      on it -- the target <option>'s "value" attribute, or its text when
      it has none. Routes through tauri-plugin-playwright's own native
      selectOption command (already correct -- sets the real property
      and fires a real "change" event the app's own bind:value/onchange
      listens for), never a second select implementation.

  pane-driver press <query> <key>
      Resolves <query> the same way "click" does, then dispatches a real
      keydown/keyup for <key> on it. <key> is a Playwright-style key
      spec -- "+"-joined modifiers, the real key last ("Enter",
      "Escape", "Control+k", "Shift+Tab"). NOT routed through the native
      plugin's own "press" command -- that command cannot represent a
      modifier at all (e2e/pane-driver/_press.ts's own header has the
      full story); this builds the KeyboardEvent directly instead.

  pane-driver screenshot <path>
      Waits for the screen to be visually stable, then writes a PNG to
      <path> (docs/spec/testing.md §25.13 rule 8's own stability wait
      and blank-frame rejection -- the same gate every journey
      screenshot already passes through).

Known limit -- there is no "hover" verb, and none is coming without an
upstream fix. Every action this bridge drives (click, fill, focus) goes
through tauri-plugin-playwright's webview.eval(), a synthetic
MouseEvent dispatch -- WebKitGTK does not set real CSS :hover state from
a synthetic event (this is why #592 exists). A verb that looked like it
hovered but silently did something else would be worse than no verb at
all, so there isn't one -- do not ask for it.

Exit code 0 and one line of JSON ({"ok":true,"result":...}) on stdout
on success; exit code 1 and ({"ok":false,"error":"..."}) on failure.
Exit code 2 for a usage error (no verb, an unknown verb, --help/-h).`;

async function main(): Promise<void> {
  const [verbArg, ...args] = process.argv.slice(2);

  if (verbArg === '--help' || verbArg === '-h') {
    console.log(HELP);
    process.exit(0);
  }
  if (verbArg === undefined) {
    console.error(HELP);
    process.exit(2);
  }
  if (!isKnownVerb(verbArg)) {
    console.error(
      `pane-driver: unknown verb "${verbArg}" -- expected one of: ${VERBS.join(', ')} (run with --help for usage)\n\n${HELP}`,
    );
    process.exit(2);
  }

  const client = new PluginClient(DEFAULT_SOCKET_PATH);
  try {
    await client.connect();
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        error: `could not connect to ${DEFAULT_SOCKET_PATH} -- is a debug Pane running? (${err instanceof Error ? err.message : String(err)})`,
      }),
    );
    process.exit(1);
  }

  const tauriPage = new TauriPage(client);
  try {
    const result = await runVerb(tauriPage, verbArg, args);
    console.log(JSON.stringify({ ok: true, result }));
    client.disconnect();
    process.exit(0);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    try {
      client.disconnect();
    } catch {
      // Best effort -- the real failure is already captured and printed
      // above; a disconnect error on top of it is never the thing to
      // report.
    }
    process.exit(1);
  }
}

main();
