// #470 Coverage PR 2 (new numbering: the sheets journey Reed's batch scope
// calls "PR 2 — `create-a-sheet`", `2026-11-29-scope-470-coverage-batch.md`
// § "PR 2"). Captions, titles and structure deliberately match
// `create-an-agent.journey.ts`'s voice (§25.13 rule 3) — read that file
// first if you haven't; this one doesn't re-explain the convention.
//
// History: this journey was started once before (the now-merged #497,
// "coverage PR 2 — four general runner fixes") and pulled back out of
// that PR before merge, because the only path to a project's board was
// hover-only — `.projects-section` was effectively unreachable by a
// synthetic click, and the runner cannot produce a real hover
// (`tauri-playwright` delivers every command through a synthetic
// `MouseEvent` dispatch, which WebKitGTK does not turn into real CSS
// `:hover` state — §25.13's own known-limit line, named by Reed). Matt
// fixed that gap separately in #504 (1.0.89): a keyboard/click-reachable
// toggle button in `<Sidebar>` that opens the project list as a real,
// explicit overlay — independent of hover, independent of window width.
// This file is this journey's first real pass, now that the toggle
// exists on `main`.
//
// The toggle, confirmed directly against current `Sidebar.svelte`: a
// plain `<button class="nav-item" ...>` in the sidebar's top nav
// section, `aria-label="Toggle sidebar menu"` (also carries
// `title="Toggle Menu (⌘⇧\)"`, but the attribute selector below sidesteps
// having to escape that backslash in a selector string). Clicking it
// flips `$sidebarMenuOpen`, which is OR'd into `sidebarExpanded` —
// `.sidebar.expanded` is what actually reveals `.projects-section`.
// Confirmed this is genuinely driven by a click, not a disguised hover:
// the toggle button itself lives in `.nav-section`, which carries no
// `display:none`/hover gate at any width (unlike `.projects-section`),
// and its `onclick` branches on `event.detail` only to choose a
// keyboard-aware vs. mouse-aware focus path (#502's own ruling) — the
// state write (`$sidebarMenuOpen = !$sidebarMenuOpen`) happens on the
// real-click branch unconditionally. No hover anywhere in this file.
//
// One correction to how "hover-only" reads at first glance: the
// width-band store (`$sidebarCollapsed`, narrow/medium/wide) only
// controls whether `.projects-section` is `display: none` vs `block` —
// it does NOT control `.sidebar`'s own rendered width. `--sidebar-rail-
// width` is a flat `40px` at every width band (`+page.svelte`); `.sidebar`
// only grows to 220px via `.expanded` (hover, the toggle, or an open
// context menu), at every band, including the wide 1200×800 window this
// journey's own CI run launches at. So even at wide, `.projects-section`
// is technically `display: block` but visually clipped to 40px wide by
// `.sidebar`'s own `overflow: hidden` until something sets `.expanded` —
// the toggle is the only non-hover way to do that, at any width. Confirmed
// by direct read of every relevant rule in `Sidebar.svelte`'s `<style>`
// block, not assumed from the width-band store alone.
//
// Seeded data — a correction to Reed's own scope doc, found while writing
// this, not guessed: the scope doc says "none beyond the existing
// fixture... reachable from any project; no pre-existing sheet needed."
// That's true about the SHEET (no sheet needs to pre-exist) but
// `seed_journey_fixture.rs` seeds zero `projects` rows at all — confirmed
// by direct read of the whole file, which only ever touches `ai_agents`/
// `ai_settings`. There is no existing project to reach via the sidebar.
// Rather than touch the Rust seed fixture (out of scope for a journey-only
// PR, and every other journey sharing that fixture would be affected),
// this journey creates its own project through the real UI — the same
// technique `create-an-agent.journey.ts` already uses to create its own
// demo agent rather than seeding one. No `src-tauri/` change, no seed
// change: this is journey content, not app or fixture code. A project
// must be marked a sidebar favorite to ever appear in `.projects-section`
// at all (`Sidebar.svelte`'s `pinnedProjects`/`categoryGroups` both filter
// on `is_favorite`, confirmed directly) — `ProjectSettings.svelte`'s own
// create-mode form has a real checkbox for exactly this
// ("Add to favorites (show in sidebar)"), so step 1 below checks it.
//
// Fake provider endpoint: none. Creating a project is a local DB write
// (`create_project`, a plain SQLite INSERT) and creating a sheet is too
// (`handleCreateNewSheet` in `KanbanBoard.svelte` → `api.createSheet` →
// the real `create_sheet` Tauri command) — no AI call on this entire path,
// confirmed by direct read of both. The project's "Agent for the first
// session" picker auto-selects Scout (`is_default`), already seeded by
// every other journey's shared fixture — this journey never touches that
// picker.
//
// Test labels: the New Sheet button is in the Desk's header band
// (`DeskHeader.svelte`), with `title="New Sheet"` and
// `data-testid="desk-band-new-sheet"` — this journey uses the title
// selector `[title="New Sheet"]`, the same pattern
// `getByTitle('Settings')`/`getByTitle('Home')` already establish for
// title-controls elsewhere in this repo's journeys.
//
// #486 dialog-marking: none needed, and there is no dialog on this path
// at all to check against the survey. Confirmed by direct read of
// `DeskHeader.svelte` and `KanbanBoard.svelte`: clicking "New Sheet" creates the sheet and
// navigates to `note_editor` (#917), so the sheet fills the Desk in `DeskNote`
// (a plain header and body, not a floating dialog, no `role="dialog"`, no
// backdrop/scrim, nothing to mark). Before #917 it opened a side panel beside
// the board. Whether `_frame.ts` derives a frame for the Desk screen the way it
// did for `.canvas-container` on the board is confirmed by the CI journeys run.
//
// No spec touch: every file this journey touches (`Sidebar.svelte`,
// `ProjectsView.svelte`, `ProjectSettings.svelte`, `KanbanBoard.svelte`,
// `DeskHeader.svelte`) is outside `scripts/check-spec-first.sh`'s `CORE_BEHAVIORAL_PATTERN`
// (anchored to `Onboarding.svelte$`/`Settings.svelte$` plus a handful of
// `src-tauri/src/` modules, none of which this journey's steps reach) —
// confirmed by direct read of the gate script, not trusted from Reed's
// scope doc alone. This PR adds zero lines under `src/` or
// `src-tauri/src/`, so the gate's own "no source changes — not
// applicable" branch fires regardless.
//
// This journey never hovers anything — every element below is reached by
// a real click, fill, or focus, consistent with every other journey's own
// §25.13 known-limit line.
//
// The buttons are in the Desk's header band: "New Sheet" is a plain labelled
// button at this window size and the sheet grid icon in a narrow window, so the journey
// clicks the visible "New Sheet" button by its title (`[title="New Sheet"]`),
// which the band keeps in every state.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

const steps: JourneyStep[] = [
  {
    name: 'create-a-project',
    title: `Create a project.`,
    caption: `Open “All Projects” and click “New Project.” Give it a name, check “Add to favorites” so it shows in the left menu, then create it.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('All Projects').click();
      await tauriPage.getByText('New Project', { exact: true }).click();
      await tauriPage.waitForSelector('[placeholder="Enter project name..."]', 10000);
      await tauriPage.fill('[placeholder="Enter project name..."]', 'Marketing Launch');
      // Agent-for-the-first-session picker loads asynchronously
      // (ProjectSettings.svelte's own `onMount`); `.apr-pick--sel` only
      // appears once `selectedAgentId` has actually been auto-set to
      // Scout (the default agent) — waiting for it here, rather than
      // assuming it's instant, is what makes the Create click below safe
      // (an unset `selectedAgentId` would alert and abort the create).
      await tauriPage.waitForSelector('.apr-pick--sel', 10000);
      // Real checkbox, nested inside its own `<label>` (an implicit
      // label, no `for`/`id` pair to resolve) — the plain class selector
      // sidesteps any ambiguity in how `getByLabel` would handle that
      // shape. This is the one click that makes the project reachable
      // from the sidebar at all; see this file's header comment.
      await tauriPage.click('.toggle-checkbox');
      await tauriPage.getByText('Create Project', { exact: true }).click();
      await tauriPage.getByText('Project configuration and AI context', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      // "Project configuration and AI context" only renders in edit mode
      // — proves the real `create_project` IPC round trip finished and
      // this screen is the just-created project's own settings, not
      // still the create form. Deliberately not asserting on the project
      // NAME text here: `<Sidebar>` is mounted globally on every screen,
      // and its own now-favorited project link renders that same exact
      // string simultaneously (clipped, not gone — see this file's
      // header comment on the rail) — the same kind of ambiguous-match
      // risk `create-an-agent.journey.ts`'s own round 3 fix named and
      // avoided for "Research Agent".
      expect(
        await tauriPage.getByText('Project configuration and AI context', { exact: true }).isVisible(),
      ).toBe(true);
      expect(await tauriPage.isVisible('.favorite-btn.favorited')).toBe(true);
    },
  },
  {
    name: 'open-the-project',
    title: `Open the project.`,
    caption: `Back on Home, open the left menu — click the menu icon or press ⌘⇧\\ — then click your project to open its board.`,
    action: async (tauriPage) => {
      // `<Sidebar>`'s own "Home" nav button is mounted unconditionally
      // (outside the view-specific main/chat area), reachable from any
      // screen — same pattern `captain-and-crew.journey.ts` already uses
      // to leave Settings.
      await tauriPage.getByTitle('Home').click();
      // The toggle — not hover. See this file's header comment for why
      // this is the one non-hover path to a project's board that exists
      // on `main` today (#504).
      await tauriPage.click('[aria-label="Toggle sidebar menu"]');
      // Exactly one favorited root project exists in this fresh fixture
      // (the one step 1 just created) — `.project-name-link` is unique,
      // no text match needed.
      await tauriPage.waitForSelector('.project-name-link', 10000);
      await tauriPage.click('.project-name-link');
      await tauriPage.waitForSelector('[data-testid="kanban-board"]', 10000);
      // Closes the overlay again once the board is open — the menu has
      // no auto-close on navigate (`$sidebarMenuOpen` is a persisted,
      // explicit signal, unaffected by `selectProject`'s own navigation —
      // confirmed by direct read), so without this the next step's
      // screenshot would show the open menu overlaying the board's left
      // edge instead of the board itself. Same toggle, same selector,
      // closing what it just opened — not a new control.
      await tauriPage.click('[aria-label="Toggle sidebar menu"]');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="kanban-board"]')).toBe(true);
      // Both create buttons are in the Desk's header band (`DeskHeader.svelte`),
      // by title, which the band keeps whether a button shows its label or its icon.
      expect(await tauriPage.isVisible('[data-testid="desk-band"] [title="New Sheet"]')).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="desk-band"] [title="New Note"]')).toBe(true);
    },
  },
  {
    name: 'add-a-sheet',
    title: `Add a sheet.`,
    caption: `Click “New Sheet” at the top of the Desk. In a narrow window it shows as the small grid icon sheets use. Pane creates a blank sheet and opens it full size on the Desk, ready to fill in.`,
    action: async (tauriPage) => {
      await tauriPage.click('[title="New Sheet"]');
      // The new sheet's grid is a real, unmocked IPC round trip (`api.createSheet`
      // → `create_sheet`, then the grid's own `get_sheet_data`): waiting for the
      // real grid, not the loading text, keeps this step's screenshot from
      // landing mid-load.
      await tauriPage.waitForSelector('[data-testid="sheet-grid"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="sheet-grid"]')).toBe(true);
      // #917: the sheet fills the Desk. The board is gone and the band's Board
      // button is there.
      expect(await tauriPage.isVisible('[data-testid="kanban-board"]')).toBe(false);
      expect(await tauriPage.isVisible('[data-testid="desk-band-board"]')).toBe(true);
      // The sheet's title field — a real `<input>`, checked by value, the
      // same `inputValue` pattern `create-an-agent.journey.ts` uses for
      // its own name field, not `getByText` (an input's value is not text
      // content).
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe('Untitled Sheet');
      // A real column header rendered — proves the grid itself loaded
      // with its default columns, not just an empty wrapper.
      expect(await tauriPage.isVisible('[data-testid="sheet-col-header-0"]')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'create-a-sheet',
  title: 'Create a sheet',
  // Same group "Notes and Tasks"/"Projects"/"Templates" already publish
  // under — a sheet is a kind of note inside a project, not a new
  // feature area; `schedule-a-job.journey.ts` already uses this same
  // group for the same reason.
  docsSection: 'Using Pane',
  prerequisite: PREREQUISITE,
  steps,
};

test('create-a-sheet', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
