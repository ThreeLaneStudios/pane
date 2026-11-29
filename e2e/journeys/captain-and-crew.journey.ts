// #470 Coverage PR 3 — the fourth journey, "starting a session with a
// captain + optional crew" (Reed's batch scope,
// `2026-11-29-scope-470-coverage-batch.md`, § "PR 3 — `captain-and-crew`").
// Captions, titles and structure deliberately match `create-an-agent.
// journey.ts`'s voice (§25.13 rule 3) — read that file first if you
// haven't; this one doesn't re-explain the convention.
//
// No new fixture or mock. This journey reuses the exact same seeded
// fixture every other journey in this repo already starts from
// (`seed_journey_fixture.rs`'s one `ai_agents` row, "Scout",
// is_default=1/is_active=1/runtime_type='ollama') — starting a session
// needs the same single active agent the onboarding gate already
// requires, nothing more.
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
// This journey never hovers anything — every element below is reached by
// a real click, fill, or focus, consistent with this PR's own new §25.13
// known-limit line: the runner cannot produce a real hover, so no step
// may depend on one.
//
// With only one connected agent seeded, the crew pool (every other
// non-OpenClaw agent, minus the captain) is genuinely empty — this
// journey's captions describe what the crew section always offers, not a
// crew pick this particular fixture happens to have on hand. Scout is
// pre-selected as captain (`is_default`), so no step needs to click an
// agent row to prove the concept; what each step actually drives and
// checks is the real screen the real click path reaches.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
// TEMP PROOF (PR #503 runtime session-count proof, pass 1) -- this import
// and every call site below must be removed in pass 2, along with
// _proof503-measure.ts itself. See that file's own header for the full
// reasoning and /tmp/470-cov3-proof-report.md for the handoff.
import { measureBoth } from './_proof503-measure';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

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
    caption: `Back on Home, open Sessions and click “New Session.” Pick a captain to run it — Scout is already selected — and add crew here too, if you have any to hand off jobs to.`,
    action: async (tauriPage) => {
      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): baseline
      // BEFORE Home has even loaded — still on the Settings screen. If
      // this is already non-zero, the seeded fixture itself (not Home's
      // load, not the button) put a row there, which would be a third
      // explanation distinct from both of Matt's and Reed's.
      await measureBoth(tauriPage, 'T0-still-on-settings-before-home-nav');

      // Leave Settings — `<Sidebar>`'s own "Home" nav button is mounted
      // unconditionally (outside the view-specific main/chat area), so
      // it's reachable from any screen.
      await tauriPage.getByTitle('Home').click();

      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): Home has
      // now mounted (ChatSidebar included) — this is BEFORE the Sessions
      // drawer or the New Session sheet have been touched at all. This is
      // the exact moment that proves or disproves the live alternative
      // hypothesis: does Home's own load path (ChatSidebar.
      // resolveHomeBoundAgent -> sessionStore.getActiveSession('workspace')
      // -> get_or_create_active_session_id, chat.rs) silently create a
      // session before the user ever opens the picker?
      await measureBoth(tauriPage, 'T1-after-home-nav-before-sessions-drawer');

      // SessionsDrawer only mounts on Home, closed by default — this is
      // the real click path a reader takes to reach it.
      await tauriPage.getByTitle('Open Sessions').click();
      await tauriPage.getByTitle('New Session').click();
      await tauriPage.waitForSelector('[data-testid="ns-sheet"]', 10000);

      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): the sheet
      // is open, Start has not been clicked yet — this is the count Matt's
      // objection says must be MEASURED here, not assumed from the seed.
      await measureBoth(tauriPage, 'T2-sheet-open-before-start-click');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(true);
      // Non-OpenClaw captain (Scout is 'ollama') — the optional crew
      // section renders, not the "brings its own crew" OpenClaw note.
      expect(await tauriPage.isVisible('[data-testid="ns-crew-section"]')).toBe(true);
      // Proves the sheet actually resolved a real, connected agent as
      // captain — not an empty picker.
      expect(await tauriPage.getByText('Scout', { exact: false }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="ns-start-btn"]')).toBe(true);
    },
  },
  {
    name: 'session-started',
    title: `Your session is ready.`,
    caption: `Click “Start session.” Pane starts a new chat with your chosen captain, shown with the session in the list.`,
    action: async (tauriPage) => {
      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): the
      // literal "immediately before the click" measurement the brief asks
      // for — identical moment to T2 above (re-measured here, directly
      // adjacent to the click, in case anything happened between steps).
      await measureBoth(tauriPage, 'A-immediately-before-start-click');

      await tauriPage.click('[data-testid="ns-start-btn"]');

      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): the
      // instant tauriPage.click() itself resolves — the click's own
      // synchronous handler (handleStart -> onConfirm -> handleAgentPicked)
      // has started, but handleAgentPicked's own await apiCreateSessionWithCrew
      // may not have resolved yet (race, logged honestly either way).
      await measureBoth(tauriPage, 'B-immediately-after-click-returns-raw');

      await tauriPage.getByPlaceholder('Message your agents…').waitFor(10000);
      await tauriPage.waitForSelector('[data-testid="session-row-crew-cluster"]', 10000);

      // TEMP PROOF (PR #503 runtime session-count proof, pass 1): the
      // literal "immediately after the click" moment — the create path has
      // settled (composer open, the new row's own crew-cluster chip
      // rendered) — this is the state step 3's own screenshot captures.
      await measureBoth(tauriPage, 'C-after-click-settled-composer-and-row-visible');
    },
    check: async (tauriPage) => {
      // The sheet is gone — this is the real post-start screen, not a
      // moment still inside the picker.
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(false);
      // Home's composer is open and writable — a real session is active.
      expect(await tauriPage.getByPlaceholder('Message your agents…').isVisible()).toBe(true);
      // The new session's own row shows its captain chip — proof the
      // captain choice from the previous step actually took effect, not
      // just that some session exists.
      expect(await tauriPage.isVisible('[data-testid="session-row-crew-cluster"]')).toBe(true);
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
