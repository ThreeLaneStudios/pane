// TEMP PROOF (PR #503 runtime session-count proof, pass 1).
//
// NOT part of the permanent journey/runner code. This file, and every
// call site that imports it, is temporary instrumentation for Matt's
// objection on PR #503's diagnosis comment (#503#issuecomment-7260407857):
// "zero sessions before the click" was derived from reading
// seed_journey_fixture.rs, not measured in the running app. This file
// measures the real running app at the real moments, by two independent
// routes that can be compared against each other:
//
//   1. dbSessionCount() — a DIRECT sqlite3 CLI query against the exact
//      same $PANE_TEST_DB file the running Pane process reads/writes,
//      counting rows the same way the UI's own `loadAllSessions()`
//      (SessionsDrawer.svelte) does: `project_id='workspace' AND
//      hidden_at IS NULL` (workspaceSessions; recoveredSessions is a
//      separate `project_id='__recovered__'` query the fixture never
//      seeds any rows for, so it is not queried separately here — see
//      the report for the one-time confirmation that recovered is 0
//      throughout this fixture).
//   2. uiSessionRowCount() — counts `.session-row` elements actually
//      present in the live DOM, via `tauriPage.evaluate()` (runs inside
//      the real webview, not a mock).
//
// Per the brief: "If a DOM count and a database count can disagree,
// report BOTH and label which is which." Both are logged with a
// greppable `[PROOF503]` prefix straight to the Playwright/Node process
// stdout, which lands directly in the CI job's own log for the "Run
// every journey" step (no artifact upload needed for this part — the
// per-journey Pane process log, which carries the backend
// `[PROOF503][BE]` lines, is a separate file; see the report for its
// exact path and why it needed a workflow-level artifact-upload addition
// to survive the runner).
//
// Must be deleted, along with every call site, in pass 2 once the raw
// output is captured — this is not permanent journey infrastructure.
import { execSync } from 'node:child_process';
import type { TauriPage } from '@srsholmes/tauri-playwright';

/**
 * Direct sqlite3 CLI read against $PANE_TEST_DB — a SEPARATE process
 * opening the same file the running Pane process holds open, not a value
 * read out of the app. `.timeout 3000` (sqlite3 CLI's own busy-wait, ms)
 * tolerates a brief writer lock rather than racily failing — a count
 * query is a very short read either way.
 */
function dbSessionCount(label: string): number {
  const dbPath = process.env.PANE_TEST_DB;
  if (!dbPath) {
    console.log(`[PROOF503][DB-COUNT][${label}] SKIPPED — $PANE_TEST_DB is not set in this environment`);
    return -1;
  }
  try {
    const out = execSync(
      `sqlite3 -cmd ".timeout 3000" "${dbPath}" "SELECT COUNT(*) FROM chat_sessions WHERE project_id='workspace' AND hidden_at IS NULL;"`,
      { encoding: 'utf8' },
    ).trim();
    const n = parseInt(out, 10);
    console.log(`[PROOF503][DB-COUNT][${label}] ts=${Date.now()} count=${n} (chat_sessions WHERE project_id='workspace' AND hidden_at IS NULL — same filter SessionsDrawer.svelte's loadAllSessions() applies for workspaceSessions)`);
    return n;
  } catch (e: any) {
    console.log(`[PROOF503][DB-COUNT][${label}] ERROR ts=${Date.now()} ${e?.message ?? e}`);
    return -1;
  }
}

/**
 * Live DOM read, inside the real webview, via tauriPage.evaluate(). Counts
 * every `.session-row` element currently in the document — the unconditional
 * class SessionRow.svelte sets on its own root element for every row the
 * drawer renders (`data-testid="session-row-crew-cluster"` is a child of
 * each row but is conditional on the row's captain agent having already
 * resolved — `.session-row` itself has no such precondition, so it is the
 * more reliable "how many rows does the UI show right now" signal).
 */
async function uiSessionRowCount(tauriPage: TauriPage, label: string): Promise<number> {
  try {
    const n = await tauriPage.evaluate<number>('document.querySelectorAll(".session-row").length');
    console.log(`[PROOF503][UI-COUNT][${label}] ts=${Date.now()} count=${n} (document.querySelectorAll(".session-row").length, live webview DOM)`);
    return n;
  } catch (e: any) {
    console.log(`[PROOF503][UI-COUNT][${label}] ERROR ts=${Date.now()} ${e?.message ?? e}`);
    return -1;
  }
}

/** Runs both counts for one labeled moment, back to back. */
export async function measureBoth(tauriPage: TauriPage, label: string): Promise<void> {
  console.log(`[PROOF503][MOMENT] ===== ${label} ts=${Date.now()} =====`);
  dbSessionCount(label);
  await uiSessionRowCount(tauriPage, label);
}
