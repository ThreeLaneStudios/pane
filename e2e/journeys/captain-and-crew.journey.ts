// #470 Coverage PR 3 — the fourth journey, "starting a session with a
// captain + optional crew" (Reed's batch scope,
// `2026-11-29-scope-470-coverage-batch.md`, § "PR 3 — `captain-and-crew`").
// Captions, titles and structure deliberately match `create-an-agent.
// journey.ts`'s voice (§25.13 rule 3) — read that file first if you
// haven't; this one doesn't re-explain the convention.
//
// #503 round 2 (PR #503's own round 2 fix pass, Reed's adjudication on
// PR #503 accepted: NO BUG, one click creates one session — see
// `docs/audits/2026-11-29-adjudication-503-session-counts.md`): this
// round rewrote this journey in three ways, all below —
//
//   1. The final step's check (item 1) now asserts the session COUNT
//      went up by exactly one across the Start click, and that the row
//      which is now active is the one at the top of the list — not a
//      session name. The two sessions this journey's own run produces
//      (the app's own boot-time default session, created by
//      `get_or_create_active_session_id`'s lazy safety net before this
//      journey's first action ever runs, and the one this journey's own
//      Start click creates via `create_session_with_crew`) legitimately
//      share an auto-title, so matching on that name proved nothing
//      about which session was actually new — exactly what made a
//      correct app look broken in the original measurement.
//   2. The Start click (item 2) is now two real clicks, fired back-to-
//      back inside one `evaluate()` round trip — see the 'session-
//      started' step's own comment for why TWO separate
//      `tauriPage.click()` calls can't exercise this at all. The next
//      item's count-delta check is what proves this worked: if
//      `NewSessionSheet.svelte`'s new `starting` guard (also added this
//      round) didn't block the second click, the count would go up by
//      two, not one.
//   3. The fixture now seeds a second agent ("Juno", a real, connected
//      crew candidate — see `seed_journey_fixture.rs`'s own comment on
//      why `upsert_agent`, not a second `create_local_agent` call), so
//      step 2 below actually clicks a crew candidate into the session
//      instead of describing an empty crew section's hypothetical "if
//      you have any."
//
// No new fixture file or mock — the fixture `seed_journey_fixture.rs`
// already builds for every journey in this repo now seeds TWO
// `ai_agents` rows: "Scout" (is_default=1/is_active=1/runtime_type=
// 'ollama', unchanged from before this round — every other journey
// sharing this fixture still finds Scout pre-selected/default exactly as
// before) and "Juno" (is_default=0/is_active=1/runtime_type='ollama',
// new this round — a real, connected crew candidate, never Scout's
// default/captain status).
//
// Entry point traced directly against `src/routes/+page.svelte` and
// `SessionsDrawer.svelte`: Home mounts `<SessionsDrawer>` (never
// `SessionDropdownHeader.svelte`, which only mounts inside a project's
// own dropdown) whenever `$canvasState.view === 'home'`, closed by
// default (`let open = $state(false)`). Its "New Session" button calls
// `handleNewSession()`, which loads the connected-agent roster and opens
// `NewSessionSheet.svelte` — the same captain/crew sheet
// `SessionDropdownHeader.svelte`'s own "New Session" button opens inside
// a project, reused unchanged here. Nothing in this journey touches a
// project or its board (Matt's ruling on #470: the hover-only project
// board is a real app gap, fixed separately — this journey never needs
// one, confirmed against Reed's scope before writing a single step).
//
// No new `Settings.svelte` touch: step 1 below reuses
// `Settings.svelte:3649`'s existing `data-testid="agents-captain-crew-
// helper"` — the exact helper line `create-an-agent.journey.ts`'s own
// opening step already asserts — unchanged by this PR.
//
// The one app fix this journey's own existence justifies, already landed
// in this same PR: `NewSessionSheet.svelte:135` had `role="dialog"` but
// was missing `aria-modal="true"`. `_frame.ts`'s dialog candidate is
// `[role="dialog"][aria-modal="true"]` — without the attribute, step 2's
// climb never matches `.ns-sheet`, and falls back to a much wider panel
// boundary; a full-window-ish screenshot captioned about picking a
// captain and crew would pass every mechanical gate here and still fail
// a real audit read. One attribute, approved on the §25.13 convention
// (marking the sheet's own visible container, never a backdrop) — not a
// redesign, and not touched again by this file.
//
// The second app fix this round's own measurement justifies, also
// already landed in this same PR: `NewSessionSheet.svelte`'s Start
// button gained a `starting` flag (disables `ns-start-btn` for the
// duration of a create) — approved defense-in-depth per Reed's
// adjudication above, not a fix for a bug this journey ever actually
// found (the Start click only ever fired once; see that adjudication's
// own verdict). See that component's own header comment for the full
// shape.
//
// This journey never hovers anything — every element below is reached by
// a real click, fill, or focus, consistent with this PR's own new §25.13
// known-limit line: the runner cannot produce a real hover, so no step
// may depend on one.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

// Carries the workspace session count measured at the end of step 2
// (sheet open, nothing clicked yet) forward to step 3's check — a plain
// module-level closure variable, not component/app state; see step 2's
// own comment for why the session count, not a name, is what step 3
// asserts against (#503 round 2, item 1).
let sessionCountBeforeStart = -1;

const steps: JourneyStep[] = [
  {
    name: 'see-captain-and-crew',
    title: `See captain and crew.`,
    caption: `In Settings, open the Agents tab. Any agent can be a captain, who runs a session, or crew, who takes jobs for one.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('Agents', { exact: true }).click();
    },
    check: async (tauriPage) => {
      // Same helper line, same selector, create-an-agent.journey.ts's own
      // 'open-agents-settings' step already asserts — confirms we really
      // landed on the Agents tab, not just some screen that shares text.
      await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
      expect(await tauriPage.isVisible('[data-testid="agents-captain-crew-helper"]')).toBe(true);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-new-session',
    title: `Open New Session.`,
    caption: `Back on Home, open Sessions and click “New Session.” Scout is already selected as captain — add Juno as crew so it can take on jobs for this session too.`,
    action: async (tauriPage) => {
      // Leave Settings — `<Sidebar>`'s own "Home" nav button is mounted
      // unconditionally (outside the view-specific main/chat area), so
      // it's reachable from any screen.
      await tauriPage.getByTitle('Home').click();
      // SessionsDrawer only mounts on Home, closed by default — this is
      // the real click path a reader takes to reach it.
      await tauriPage.getByTitle('Open Sessions').click();
      await tauriPage.getByTitle('New Session').click();
      await tauriPage.waitForSelector('[data-testid="ns-sheet"]', 10000);
      // #503 round 2, item 3: a real crew pick, not a described
      // hypothetical — Juno (seeded this round, never Scout's
      // default/captain) is the ONLY crew candidate once Scout is
      // captain (crew pool = every non-OpenClaw agent minus the
      // captain), so this plain CSS descendant selector is unambiguous
      // without needing `getByText` (whose own `exact` match would hit
      // Juno's CAPTAIN-list row first — it's earlier in document order
      // than the crew section — not this crew chip; see `getByText`'s
      // own global, unscoped `querySelectorAll('*')` search in
      // `@srsholmes/tauri-playwright`'s source, confirmed directly
      // rather than assumed).
      await tauriPage.click('[data-testid="ns-crew-section"] .ns-cc');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(true);
      // Non-OpenClaw captain (Scout is 'ollama') — the optional crew
      // section renders, not the "brings its own crew" OpenClaw note.
      expect(await tauriPage.isVisible('[data-testid="ns-crew-section"]')).toBe(true);
      // Proves the sheet actually resolved a real, connected agent as
      // captain — not an empty picker.
      expect(await tauriPage.getByText('Scout', { exact: false }).isVisible()).toBe(true);
      // Juno's crew chip shows selected (`.ns-cc--on`) after the click
      // above, and the footer's own read-back text confirms the pick
      // actually took effect in state, not just that the chip painted a
      // class (#503 round 2, item 3).
      expect(await tauriPage.isVisible('[data-testid="ns-crew-section"] .ns-cc--on')).toBe(true);
      expect(await tauriPage.textContent('[data-testid="ns-footer-text"]')).toBe('Scout + 1 crew');
      expect(await tauriPage.isVisible('[data-testid="ns-start-btn"]')).toBe(true);

      // #503 round 2, item 1: captured here — sheet open, Start not yet
      // clicked — so the NEXT step can assert the Start click's own
      // delta, not an absolute count that happens to collide with
      // whatever the app's own boot-time default session already
      // produced before this journey's first action ever ran.
      sessionCountBeforeStart = await tauriPage.count(
        '[data-testid="sessions-drawer"] .sd-list > .sd-row:not(.sd-row--recovered)',
      );
    },
  },
  {
    name: 'session-started',
    title: `Your session is ready.`,
    caption: `Click “Start session.” Pane starts a new chat with your captain and crew. Your new session is the one highlighted at the top of the list — the session Pane already had open before you started this one shares its name, so position, not the name, is what shows you which one is new.`,
    action: async (tauriPage) => {
      // #503 round 2, item 2: two REAL clicks, synchronous and back-to-
      // back inside ONE `evaluate()` round trip — not two separate
      // `tauriPage.click()` calls. Two separate calls can't exercise
      // this at all: each one is its own IPC round trip, and by the time
      // the first one's promise resolves, `handleStart()`'s own
      // synchronous body has already run to completion, including
      // `agentPickerOpen = false` (`SessionsDrawer.handleAgentPicked`) —
      // which unmounts this entire sheet, Start button included, well
      // before a second, separately-dispatched click could ever reach
      // it (a second `tauriPage.click()` on a selector that's already
      // gone would just time out, proving nothing about the guard).
      // `_frame.ts`'s own header comment is the other reason this has to
      // be ONE command, not two in parallel: concurrent in-flight
      // commands corrupt the plugin's single-slot client.
      //
      // Both `el.click()` calls below run inside the SAME synchronous JS
      // turn the first one's `handleStart()` does — before Svelte has
      // had a chance to re-render anything. This is what actually tests
      // `NewSessionSheet.svelte`'s new `starting` guard (a plain
      // variable, checked first, synchronously, inside `handleStart`)
      // rather than DOM-disabled-attribute timing: the second call
      // reaches the exact same `el` reference, still real, still
      // attached, still (at the DOM level) not-yet-disabled — and
      // `handleStart` still returns immediately because `starting` is
      // already `true` from the first call. The next step's own count
      // check (exactly one new row, not two) is what demonstrates this
      // worked — no separate assertion belongs here (Matt's "demonstrate
      // it, don't assert it").
      await tauriPage.evaluate(
        `(function(){ var el = document.querySelector('[data-testid="ns-start-btn"]'); el.click(); el.click(); return true; })()`,
      );
      await tauriPage.getByPlaceholder('Message your agents…').waitFor(10000);
      await tauriPage.waitForSelector('[data-testid="session-row-crew-cluster"]', 10000);
    },
    check: async (tauriPage) => {
      // The sheet is gone — this is the real post-start screen, not a
      // moment still inside the picker.
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(false);
      // Home's composer is open and writable — a real session is active.
      expect(await tauriPage.getByPlaceholder('Message your agents…').isVisible()).toBe(true);

      // #503 round 2, item 1: the retargeted check. Exactly one new row
      // — not two (which the double-click above would have produced
      // without `NewSessionSheet.svelte`'s new guard), not zero, and
      // never compared against a name the boot-time default session
      // legitimately shares with this one.
      const sessionCountAfterStart = await tauriPage.count(
        '[data-testid="sessions-drawer"] .sd-list > .sd-row:not(.sd-row--recovered)',
      );
      expect(sessionCountAfterStart).toBe(sessionCountBeforeStart + 1);

      // #503 round 2, item 5: the new session is the one highlighted at
      // the top of the list — proven structurally, not by name. Creating
      // a session always demotes every other workspace session and
      // promotes the new one (`create_session_internal`'s own
      // `demote_and_promote`, unconditional), and `sortSessions` always
      // sorts the active session first — so the first `.sd-row` in the
      // list carrying `.session-row.is-active` can only be the session
      // this step's own click just created, regardless of what name it
      // happens to display.
      expect(
        await tauriPage.isVisible(
          '[data-testid="sessions-drawer"] .sd-list > .sd-row:first-child .session-row.is-active',
        ),
      ).toBe(true);
      // That same top/active row shows a real crew cluster — Juno's
      // chip alongside Scout's, proof the crew pick from the previous
      // step actually landed on THIS session, not merely that some
      // session somewhere has a captain chip (the pre-#503-round-2
      // check's own flaw: the boot-time default session also resolves a
      // captain chip, so an unscoped `session-row-crew-cluster` check
      // passed whether or not the Start click did anything at all).
      expect(
        await tauriPage.isVisible(
          '[data-testid="sessions-drawer"] .sd-list > .sd-row:first-child [data-testid="session-row-crew-cluster"]',
        ),
      ).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'captain-and-crew',
  title: 'Start a session with a captain and crew',
  // Same docs group create-an-agent.journey.ts already publishes under —
  // this journey is about agents too, not a new group.
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('captain-and-crew', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
