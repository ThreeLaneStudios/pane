// #470 Coverage PR 2 — the fourth journey, "Create a sheet". Captions,
// titles and structure match create-an-agent.journey.ts's voice (§25.13
// rule 3: a short hand-written title per step plus one or two plain
// sentences, curly quotes) — read that file first if you haven't.
//
// Entry point traced against src/lib/components/ProjectsView.svelte (the
// "New Project" button and its empty-state twin), ProjectSettings.svelte
// (the create-mode form, `handleCreate()` → the real `create_project`
// command), Sidebar.svelte (`selectProject()` — a favorited root project
// navigates straight to the `kanban` view), and KanbanBoard.svelte (the
// "New Sheet" button, `handleCreateNewSheet()` → the real `create_sheet`
// command, PR9 ruling 1). None of the four is touched by this PR — every
// element below already resolves through existing, already-shipped
// markup.
//
// Reed's batch scope (§2, "PR 2 — create-a-sheet") flagged that the
// sheet-creation screen's own dialog-marking status was unchecked at
// scoping time. Traced directly for this PR: creating a sheet opens
// `.kanban-editor-panel` (KanbanBoard.svelte), a plain resizable side
// panel rendered inline next to the board — not a `role="dialog"`
// overlay, not a backdrop, nothing from the #486 survey's inventory.
// There is no dialog to mark here, so this PR makes no #486-mapped fix.
//
// Seeded data: nothing beyond the existing fixture (one default,
// connected Ollama agent, "Scout" — `seed_journey_fixture.rs`). No
// project exists in a fresh fixture, so this journey creates one itself
// — the "Agent for the first session" picker defaults to the seeded
// agent (`ProjectSettings.svelte`'s own `pickerAgents.find(a =>
// a.is_default) ?? pickerAgents[0]`), so no step needs to touch it.
//
// Test labels: no `data-testid` anywhere in ProjectsView.svelte/
// ProjectSettings.svelte/KanbanBoard.svelte's "New Sheet" button (plain
// `title="New Sheet"`, the exact `getByTitle('New Sheet')` pattern
// `create-an-agent.journey.ts` already establishes for `getByTitle(
// 'Settings')`) — every selector below is `getByTitle`/`getByText`/
// `getByPlaceholder`, same primitives every existing journey already
// uses, or a pre-existing `data-testid` on the sheet editor itself
// (`note-title-input`, `sheet-grid` — both already shipped for
// Editor.svelte/SheetGrid.svelte's own non-journey purposes, not added
// by this PR). Neither `ProjectsView.svelte`, `ProjectSettings.svelte`,
// nor `KanbanBoard.svelte` matches `scripts/check-spec-first.sh`'s
// `CORE_BEHAVIORAL_PATTERN` (anchored to `components/Onboarding.svelte`/
// `components/Settings.svelte` specifically — `ProjectSettings.svelte`
// is a different file and does not match that anchored pattern,
// confirmed by direct read) — no spec touch.
//
// `docsSection: 'Using Pane'` — an existing group in paneapp-ai's
// `src/lib/docs/nav.ts` (alongside "Notes and Tasks", "Projects"), not a
// group this repo invents. `journeys.yml`'s `JOURNEY_SLUGS` map gains
// `["create-a-sheet"]="create-a-sheet"` — no existing hand-written page
// to take over (confirmed: no `docs/create-a-sheet` or sheet-related
// route anywhere in a real `paneapp-ai` checkout), so the slug is the
// journey's own name, unlike `create-an-agent`'s rename case.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PROJECT_NAME = 'Launch Plan';

const steps: JourneyStep[] = [
  {
    name: 'open-projects',
    title: `Open Projects.`,
    caption: `In the sidebar, click “All Projects.” This is where every project in Pane lives.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('All Projects').click();
      await tauriPage.getByText('New Project', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('New Project', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'create-project',
    title: `Create a project.`,
    caption: `Click “New Project,” name it, and check “Add to favorites” so it shows up in the sidebar. Click “Create Project” to finish.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('New Project', { exact: true }).click();
      await tauriPage.getByPlaceholder('Enter project name...').waitFor(10000);
      await tauriPage.getByPlaceholder('Enter project name...').fill(PROJECT_NAME);
      // A native <label> wrapping the checkbox — clicking its own text
      // span forwards the click to the checkbox the same way a real
      // user's click on the label would (standard browser behavior, not
      // app code this journey depends on).
      await tauriPage.getByText('Add to favorites (show in sidebar)', { exact: true }).click();
      await tauriPage.getByText('Create Project', { exact: true }).click();
      await tauriPage.getByText('Project configuration and AI context', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      // The edit-mode subtitle only renders once `create_project` has
      // returned and the view has switched from the create form to the
      // new project's own config screen — proving the project was
      // actually created, not just that the form was filled in.
      expect(await tauriPage.getByText('Project configuration and AI context', { exact: true }).isVisible()).toBe(true);
      // The filled star (★, vs. the empty ☆) is this screen's one visual
      // proof that "Add to favorites" actually took — the exact state
      // the next step's sidebar click depends on.
      expect(await tauriPage.getByText('★', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-project-board',
    title: `Open its board.`,
    caption: `In the sidebar, click your new project. This opens its board — where sheets and tasks live.`,
    action: async (tauriPage) => {
      // Resolves to the sidebar's own project link, not the config
      // screen's heading that shares the same text — Sidebar.svelte
      // renders before `.main-content` in `+page.svelte`'s markup, and
      // `getByText` returns the first document-order match (confirmed by
      // direct read of the plugin's own `getByText`, which walks
      // `document.querySelectorAll('*')` in order and returns the first
      // hit, never a strict-mode error on more than one match).
      await tauriPage.getByText(PROJECT_NAME, { exact: true }).click();
      await tauriPage.getByTitle('New Sheet').waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByTitle('New Sheet').isVisible()).toBe(true);
      // "Cabinet" is one of the board's standard columns
      // (KanbanBoard.svelte's own `columns` list) — proves the kanban
      // board itself rendered, not just that the button exists somewhere.
      expect(await tauriPage.getByText('Cabinet', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'create-a-sheet',
    title: `Create a sheet.`,
    caption: `Click “New Sheet.” Pane creates it and opens it for editing right away.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('New Sheet').click();
      await tauriPage.waitForSelector('[data-testid="sheet-grid"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="sheet-grid"]')).toBe(true);
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe('Untitled Sheet');
    },
  },
];

const journey: Journey = {
  name: 'create-a-sheet',
  title: 'Create a sheet',
  docsSection: 'Using Pane',
  steps,
};

test('create-a-sheet', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
