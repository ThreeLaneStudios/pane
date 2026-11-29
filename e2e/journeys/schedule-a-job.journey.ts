// #470 Coverage PR 5 — the sixth journey, "schedule a job" (Reed's batch
// scope, `2026-11-29-scope-470-coverage-batch.md`, § "PR 5 —
// `schedule-a-job`"). Captions, titles and structure deliberately match
// `create-an-agent.journey.ts`'s voice (§25.13 rule 3) — read that file
// first if you haven't; this one doesn't re-explain the convention.
//
// Entry point traced directly against `src/routes/+page.svelte`:
// `<ScheduledPanel>` is mounted unconditionally whenever
// `$canvasState.view === 'home'` — the default landing view on boot
// (`canvas.ts`'s initial `view: 'home'`) — docked on the left of Home,
// always, no toggle (`ScheduledPanel.svelte`'s own header comment, §36.3.8).
// There is nothing to click to "open" it; this journey's first step shows
// that it's already there, same as every other journey's opening step
// shows a reader how to reach a feature, just without a click this time.
//
// Fake provider endpoint: none. Scheduling a job is a local form
// submission (`api.createScheduledJob` → the real `create_scheduled_job`
// Tauri command, a plain SQLite write) — no AI call happens until a job
// later RUNS, which is outside this journey's scope (confirmed against
// Reed's scope doc §2, "PR 5"). The "Create job" click in this journey's
// last step is a REAL, unmocked IPC round trip to the compiled app, same
// as the create-an-agent journey's own real `create_local_agent` call.
//
// Seeded data: none beyond the one fixture every other journey already
// shares (`seed_journey_fixture.rs`'s two `ai_agents` rows, Scout +
// Juno). No `agent_jobs` row is seeded — an empty Active/Done list is the
// legitimate "before" state for a "create your first job" journey (Reed's
// scope doc, same section). `openNewScheduleModal()`'s own
// `formAgentId = agentsList[0]?.id` pre-fills Scout as the job's agent,
// so this journey never needs to touch the Agent/Project pickers at all.
//
// Test labels: already fully covered, no new `data-testid` work.
// `ScheduledPanel.svelte` already carries `data-testid="scheduled-panel"`,
// `"new-schedule-modal"`, `"preset-card-{id}"` (the empty-state quick-start
// cards this journey's second step clicks), `"frequency-select"`, and
// more — confirmed by direct read, `ScheduledPanel.svelte:626-1000`.
// Neither `Settings.svelte` nor `Onboarding.svelte` is touched by this
// journey at all (it never leaves Home), so there is no
// `check-spec-first.sh` `CORE_BEHAVIORAL_PATTERN` match and no rule-4
// spec-touch obligation.
//
// The one app fix this journey's own existence justifies, already landed
// in this same PR: the "New job" dialog (`ScheduledPanel.svelte`'s
// `.modal`, `data-testid="new-schedule-modal"`) had NO `role="dialog"`
// marking at all — zero hits for `role="dialog"`/`aria-modal` anywhere in
// that file before this PR, confirmed by direct grep. This dialog fell
// outside every one of #486's four survey buckets (backdrop-marked,
// container-marked, mismarked-popover, unmarked) — it simply was never
// surveyed; already flagged as a gap in #486 itself (comment added
// separately, not re-filed here). Same situation, same fix, as PR 3's
// `NewSessionSheet.svelte` gap: without the marking, `_frame.ts`'s dialog
// candidate (`[role="dialog"][aria-modal="true"]`) never matches
// `.modal`, and this journey's 'pick-a-preset' step's climb would fall
// back to a much wider panel boundary than the dialog itself — a
// full-window-ish screenshot captioned about filling in a job form. One
// attribute (plus `aria-label`, matching every other dialog's own
// convention in this codebase), approved on the §25.13 marking convention
// (the visible `.modal` container, never the `.scrim` backdrop around
// it) — not a redesign, and not touched again by this file. Confirmed by
// grep (this PR's own check, same one that cleared PR 3's): nothing in
// `src/` reads `role="dialog"`/`aria-modal` behaviourally anywhere — every
// existing hit is either a component's own marking or a test asserting
// that attribute is present, never a focus trap, Escape handler, or
// dismissal keyed off it.
//
// This journey never hovers anything — every element below is reached by
// a real click or a plain visibility/value check, consistent with
// `captain-and-crew.journey.ts`'s own §25.13 known-limit line: the runner
// cannot produce a real hover, so no step may depend on one.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

const steps: JourneyStep[] = [
  {
    name: 'see-the-jobs-panel',
    title: `See the Jobs panel.`,
    caption: `The Jobs panel sits on the left of Home. Give an agent a recurring job — pick a preset below to start quickly, or build one from scratch.`,
    action: async (tauriPage) => {
      // Nothing to click — the panel is already docked on Home, the
      // default landing view. This step shows a reader it's already
      // there, the same way every other journey's opening step shows how
      // to reach a feature, just without a click this time.
      await tauriPage.waitForSelector('[data-testid="scheduled-panel"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="scheduled-panel"]')).toBe(true);
      // The empty-state copy and quick-start presets — only rendered when
      // `jobs.length === 0`, the seeded fixture's real starting state
      // (no `agent_jobs` row is seeded; see this file's header comment).
      expect(await tauriPage.getByText('No schedules yet', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="preset-card-morning-brief"]')).toBe(true);
    },
  },
  {
    name: 'pick-a-preset',
    title: `Pick a preset.`,
    caption: `Click “Morning brief.” Pane opens the New job dialog and fills in a name, a brief for the agent, and a daily 07:00 schedule — change any of it before creating the job.`,
    action: async (tauriPage) => {
      // The empty-state quick-start cards (`preset-card-{id}`) call
      // `selectPreset()` directly -- the same `openNewScheduleModal()`
      // the modal's own "Start from" list (`modal-preset-{id}`) uses --
      // so one click both opens the dialog AND pre-fills it, pre-selecting
      // Scout (the seeded fixture's one default agent, `agentsList[0]`)
      // and the workspace project. No separate "choose how to start"
      // screen exists between the empty state and the filled-in form.
      await tauriPage.click('[data-testid="preset-card-morning-brief"]');
      await tauriPage.waitForSelector('[data-testid="new-schedule-modal"]', 10000);
      await tauriPage.waitForSelector('[data-testid="frequency-select"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="new-schedule-modal"]')).toBe(true);
      // The preset's own name/frequency/time actually landed in the form
      // state, not just that the dialog opened -- proves this is the
      // filled-in screen the caption describes, not an empty one.
      expect(await tauriPage.getByPlaceholder('Job name').inputValue()).toBe('Morning brief');
      expect(await tauriPage.inputValue('[data-testid="frequency-select"]')).toBe('daily');
      // Both buttons present and un-clicked -- this is the review screen,
      // not a result of submitting it.
      expect(await tauriPage.getByText('Create job', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Cancel', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'job-created',
    title: `Your job is ready.`,
    caption: `Click “Create job.” Pane saves it and shows it in the Active list — its own runs will land in a new session named after it.`,
    action: async (tauriPage) => {
      // ADR-0059-style transaction boundary, same shape as create-an-
      // agent's own "agent-created" step: the real `create_scheduled_job`
      // command runs here, a genuine unmocked IPC round trip (see this
      // file's header comment on why no fake provider endpoint is needed
      // for this click).
      await tauriPage.getByText('Create job', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="scheduled-row"]', 10000);
    },
    check: async (tauriPage) => {
      // The dialog is gone -- this is the real post-create screen, not a
      // moment still inside the form.
      expect(await tauriPage.isVisible('[data-testid="new-schedule-modal"]')).toBe(false);
      expect(await tauriPage.isVisible('[data-testid="scheduled-row"]')).toBe(true);
      // The seeded fixture has no other job, and the empty-state quick-
      // start cards (the only other place "Morning brief" text appears)
      // are gone now that `jobs.length` is 1 -- this can only be the real
      // Active row the create just produced, proving the backend write
      // actually landed, not merely that some row rendered.
      expect(await tauriPage.getByText('Morning brief', { exact: false }).isVisible()).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'schedule-a-job',
  title: 'Schedule a job',
  // No existing group fits "scheduling" more specifically than this one
  // -- 'Using Pane' is the same group Notes and Tasks/Projects/Templates
  // already publish under (`paneapp-ai`'s `nav.ts`), and a recurring job
  // is a feature of using the app day to day, not an AI-connection step
  // ('Getting started') or a memory/agent concept ('AI & Memory').
  docsSection: 'Using Pane',
  prerequisite: PREREQUISITE,
  steps,
};

test('schedule-a-job', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
