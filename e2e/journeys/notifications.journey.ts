// #470 — the eleventh journey, "notifications" (Reed's scope audit, issue
// #470 comment 7353442503: "Scope: #470 — Notifications journey" / later
// "Re-scope ... agent-driven journeys for Pane"). Captions, titles and
// structure deliberately match `create-an-agent.journey.ts`'s own voice
// (§25.13 rule 3) — read that file first if you haven't; this one doesn't
// re-explain the convention.
//
// Path traced directly against `src-tauri/src/notifications.rs` and the
// real UI (Reed's scope §1, re-verified here, not trusted blind): the
// bell lives in `Sidebar.svelte`'s `.bottom-section`, reachable from any
// screen; clicking it mounts `<NotificationPanel>`, whose list row click
// marks the notification read and navigates to the task's own note
// editor (`handleRowClick`, `target_kind: 'note'`). Matt's ruling on this
// journey (replacing Reed's own recommended stopping point): go PAST the
// open panel and click the row, proving the notification actually does
// something, not just that it appears.
//
// The one app change this journey justifies (Matt's ruling, approved,
// nothing else in src/ or src-tauri/src/ touched): `NotificationPanel.
// svelte`'s `.nt-pop` panel root carried `role="dialog"` with no
// `aria-modal` — the sixth instance of the #486 pattern (NewSessionSheet,
// PR 3; ScheduledPanel's New job dialog, PR 5; and others already fixed
// before this PR) — `_frame.ts`'s dialog candidate
// (`[role="dialog"][aria-modal="true"]`) never matched it, so any step
// touching the open panel would have derived the full `.app` window as
// its frame: a picture of the whole app captioned "the panel." Fixed by
// adding the one attribute to the existing `role="dialog"`, same
// convention (§25.13 rule 11), same `aria-label` already present,
// nothing else in that file changed — confirmed by grep that nothing in
// `src/` reads `role="dialog"`/`aria-modal` behaviourally anywhere
// (every existing hit is either a component's own marking or a test
// asserting the attribute, never a focus trap or dismissal keyed off it).
//
// Seeded data: a new capability, "due-tasks-seeded" (`seed-requirements.
// json`, `src-tauri/src/seed_journey_fixture.rs`'s `KNOWN_SEED_
// CAPABILITIES`) — a project ("Website Launch," favorited so it shows in
// the sidebar's project list) and one task ("Write the launch
// announcement," status 'todo', due_date UNSET), created through the
// real `create_project_internal`/`create_note` command paths, never raw
// SQL, never a committed DB (Matt's ruling 2). Additive and gated
// (`seed_requirements.iter().any(...)`, the same shape "openrouter-
// connected" already uses) — every other journey sharing this fixture is
// unaffected.
//
// Trigger, as scoped (Matt's ruling 3, Reed's §4): this journey sets the
// task's own due date to today THROUGH THE REAL UI — `Editor.svelte`'s
// "Due date" pill, inside the task's own Kanban editor panel — which
// calls `invoke('update_note', { request })` directly (`updateEditorMeta`),
// the exact real command whose own synchronous hook
// (`notes.rs`'s `update_note`, `due_date_changed` branch) calls
// `check_due_dates_for_task` INLINE, before the command even returns — no
// timer, no debounce, no background thread, and no direct
// `invoke('check_due_dates_cmd')` shortcut around the UI (refused three
// times already; not reached for in this file). Reaching the task: Home
// → open the sidebar's project list (`create-a-sheet.journey.ts`'s own
// non-hover toggle, `[aria-label="Toggle sidebar menu"]` — #504) → the
// seeded project's `.project-name-link` → its Kanban board → the one
// seeded card in the To Do column.
//
// Dates (Matt's ruling 5, Reed's §3): computed at run time on both
// sides — `todayLocalDateString()` below mirrors `chrono::Local::now().
// date_naive()`'s own "NEVER UTC" rule using the SAME OS clock the Rust
// process reads (both are the same machine, same run), so this journey
// is correct on any day it runs, including across a month/year boundary,
// and in whatever timezone the runner's own host is set to — no
// hardcoded date string anywhere in this file. The final two screens
// (the due-date pill after it's set, and the note editor's own due-date
// pill after the click-through) DO show a literal, every-day-different
// date, by design (`Editor.svelte`'s `toLocaleDateString()`) — accepted,
// per Matt's ruling 5, not worked around with date-masking, CSS hiding,
// or cropping; #591 tracks the fixed clock for later.
//
// Hover (Matt's ruling 6, Reed's §4): `NotificationPanel.svelte`'s
// dismiss `×` (`.nt-x`) is revealed only via `.nt-row:hover .nt-x` — a
// genuine hover-only affordance, squarely inside §25.13's known-limit
// line (the runner cannot produce real CSS `:hover` under WebKitGTK).
// This journey never clicks it, and never will from here — a pre-
// existing app gap (#592), not worked around.
//
// This journey never hovers anything — every element below is reached by
// a real click, fill, or focus, consistent with every other journey's own
// §25.13 known-limit line.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

const SEEDED_PROJECT_NAME = 'Website Launch';
const SEEDED_TASK_TITLE = 'Write the launch announcement';

/**
 * Local calendar date, `YYYY-MM-DD` — the same format `TaskMetadataHeader
 * .svelte`/`Editor.svelte`'s own `formatDateForInput` produce and the
 * same local-date rule `notifications.rs`'s `classify_due_tasks` uses
 * (`chrono::Local::now().date_naive()`, "NEVER UTC," per that function's
 * own doc comment). Reads the SAME OS clock the Rust process this
 * journey drives reads — both are the same machine, same run — so this
 * is correct on any day the journey runs, including a month/year
 * boundary, with zero hardcoded date anywhere in this file (Matt's
 * ruling 5 / Reed's §3).
 */
function todayLocalDateString(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const steps: JourneyStep[] = [
  {
    name: 'open-the-project',
    title: `Open your project.`,
    caption: `Back on Home, open the left menu — click the menu icon or press ⌘⇧\\ — then click your project to open its board.`,
    action: async (tauriPage) => {
      // `<Sidebar>`'s own "Home" nav button is mounted unconditionally,
      // reachable from any screen — same pattern every other journey
      // leaving Settings/a project already uses.
      await tauriPage.getByTitle('Home').click();
      // The toggle, not hover — the one non-hover path to the project
      // list that exists on `main` today (#504), same primitive
      // `create-a-sheet.journey.ts` already uses.
      await tauriPage.click('[aria-label="Toggle sidebar menu"]');
      await tauriPage.getByText(SEEDED_PROJECT_NAME, { exact: true }).waitFor(10000);
      await tauriPage.getByText(SEEDED_PROJECT_NAME, { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="kanban-board"]', 10000);
      // Closes the overlay again once the board is open — same reason
      // `create-a-sheet.journey.ts`'s own step closes it: the menu has
      // no auto-close on navigate, so without this the next screenshot
      // would show the open menu overlaying the board's left edge.
      await tauriPage.click('[aria-label="Toggle sidebar menu"]');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="kanban-board"]')).toBe(true);
      // The one seeded task — in the To Do column, no due date yet.
      expect(await tauriPage.getByText(SEEDED_TASK_TITLE, { exact: false }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-the-task',
    title: `Open the task.`,
    caption: `Click the task's card. It opens full size on the Desk, with a Board button to go back — including a “Due date” field, currently empty.`,
    action: async (tauriPage) => {
      // `Card.svelte`'s own root is `role="button"`, a real click target,
      // no hover involved — clicking it calls `handleNoteSelectById`, which
      // writes the board return record and navigates to `note_editor`
      // (#917): the note fills the Desk, no side panel beside the board.
      await tauriPage.getByText(SEEDED_TASK_TITLE, { exact: false }).click();
      await tauriPage.waitForSelector('.pill.due', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="note-title-input"]')).toBe(true);
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe(SEEDED_TASK_TITLE);
      // #917: the note fills the Desk. The board is gone and the band's Board
      // button is there (a test id: it is the one Board button on the Desk, and
      // a text match would hit the first "Board" in DOM order).
      expect(await tauriPage.isVisible('[data-testid="kanban-board"]')).toBe(false);
      expect(await tauriPage.isVisible('[data-testid="desk-band-board"]')).toBe(true);
      // The seed's own real starting state — no due date set yet (Matt's
      // ruling 2: due_date is UNSET at seed time, never raw SQL).
      expect(await tauriPage.getByText('No due date', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'set-a-due-date',
    title: `Give it a due date.`,
    caption: `Click “No due date” and pick today. Pane saves it instantly — no extra button to click.`,
    action: async (tauriPage) => {
      // Opens `Editor.svelte`'s own inline `<input type="date" class=
      // "pill-date-picker">` — not a dialog, a plain popover beside the
      // pill that opened it.
      await tauriPage.click('.pill.due');
      await tauriPage.waitForSelector('.pill-date-picker', 10000);
      // `fill` here is `universalFill` (§25.13 rule 14) — the same
      // shared primitive every journey's text/date fields already go
      // through, never a journey-specific workaround. Firing `input`
      // AND `change` matters: the field's own handler listens on
      // `onchange` only (`updateEditorMeta`), which is the real UI path
      // that calls `invoke('update_note', ...)` — the exact command
      // whose own synchronous hook fires the due-task notification,
      // with no timer and no direct `check_due_dates_cmd` shortcut
      // (Matt's ruling 3 / Reed's §4).
      await tauriPage.fill('.pill-date-picker', todayLocalDateString());
      // Real-content wait (rule 8): the pill's own text changes from
      // "No due date" the instant `updateEditorMeta`'s `onUpdate`
      // callback lands — never a timer.
      await tauriPage.waitForFunction(
        `!document.body.innerText.includes('No due date')`,
        10000,
      );
    },
    check: async (tauriPage) => {
      // Date text in this picture is accepted, not worked around (Matt's
      // ruling 5 / #591) — only asserting it CHANGED from the seed's
      // "No due date," never asserting the exact literal string, which
      // would be today's real, every-day-different date.
      expect(await tauriPage.getByText('No due date', { exact: true }).isVisible()).toBe(false);
      expect(await tauriPage.isVisible('.pill.due')).toBe(true);
    },
  },
  {
    name: 'back-home-with-a-notification',
    title: `Back on Home, you have a notification.`,
    caption: `Click “Home.” The bell in the left menu now shows a badge — Pane noticed the task is due today.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      // Real-content wait: the badge is a plain `{#if unreadCount > 0}`
      // span, written the moment `refreshBadge`'s own read of
      // `get_unread_notification_count` resolves after this screen
      // mounts — never a timer.
      await tauriPage.waitForSelector('.notification-badge', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[title="Notifications"]')).toBe(true);
      expect(await tauriPage.isVisible('.notification-badge')).toBe(true);
      expect(await tauriPage.getByText('1', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-the-bell',
    title: `Open the bell.`,
    caption: `Click the bell. Pane shows you the task that's due today.`,
    action: async (tauriPage) => {
      await tauriPage.click('[title="Notifications"]');
      await tauriPage.waitForSelector('.nt-pop', 10000);
      // `loadNotifications()` (NotificationPanel's own `onMount`) is an
      // async DB read, not instant — wait on the real row's own text,
      // never a timer.
      await tauriPage.getByText('Task due today', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      // The panel itself — `role="dialog" aria-modal="true"` now both
      // present (this PR's own one app change), so `_frame.ts`'s dialog
      // candidate correctly lands on `.nt-pop`, not the full window.
      expect(await tauriPage.isVisible('.nt-pop')).toBe(true);
      // PR 594 fix pass (Matt's step-5 report, CI run 46985786416's
      // failure.json): NOT `getByText('Notifications', { exact: true })`
      // — `Sidebar.svelte`'s own bottom-section nav button carries an
      // identically-exact-text `.nav-label` span ("Notifications", the
      // bell's own label), and `TauriPage.getByText` (`@srsholmes/
      // tauri-playwright`) resolves via `Array.from(document.
      // querySelectorAll('*')).find(...)` — first DOM-order match, no
      // uniqueness check, and (confirmed by reading that library's own
      // `TauriLocator.getByText`) no real scoping even through
      // `tauriPage.locator('.nt-pop').getByText(...)`, which just calls
      // straight back to the unscoped page-level method. In the real run
      // that bare call matched the sidebar's nav-label (now hidden behind
      // the just-opened panel), not the panel's own heading — exactly
      // the "real, on-screen, but covered" case §25.13 rule 11/12 treats
      // as a hard CHECK failure by design (`_frame.ts`'s `classifyTouched`
      // Half 2): `journey step "open-the-bell": check touched
      // "[data-pw-text-exact="Notifications"]", but it is covered by
      // another element at its own centre point`. The gate did its job —
      // this check was resolving to the wrong element. Fixed by targeting
      // the panel's own heading class (`NotificationPanel.svelte`'s
      // `.nt-head__title`), unambiguous on this screen.
      expect(await tauriPage.isVisible('.nt-head__title')).toBe(true);
      expect(await tauriPage.textContent('.nt-head__title')).toBe('Notifications');
      // The one seeded task's own due-task notification — fixed title
      // text (`emit_due_notification` never renders the due date into
      // it), the seeded task's real title in the row's preview.
      expect(await tauriPage.getByText('Task due today', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText(SEEDED_TASK_TITLE, { exact: false }).isVisible()).toBe(true);
    },
  },
  {
    name: 'click-the-notification',
    title: `Click it — and land on the task.`,
    caption: `Click the notification. Pane marks it read and opens the task it's about.`,
    action: async (tauriPage) => {
      // `.nt-row`'s own `role="button"` — a real click, no hover
      // involved (the hover-only element on this screen is the dismiss
      // `×`, never touched by this journey — Matt's ruling 6 / #592).
      await tauriPage.click('.nt-row');
      // `handleRowClick` closes the panel and navigates to the task's
      // own note editor — wait on the real destination screen's own
      // content, never a timer.
      await tauriPage.waitForSelector('[data-testid="note-title-input"]', 10000);
    },
    check: async (tauriPage) => {
      // The panel is gone — this is the real post-click screen, not a
      // moment still inside it.
      expect(await tauriPage.isVisible('.nt-pop')).toBe(false);
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe(SEEDED_TASK_TITLE);
      // The due date carried through from the previous step — proves
      // the click actually opened THIS task, not merely some task.
      expect(await tauriPage.getByText('No due date', { exact: true }).isVisible()).toBe(false);
    },
  },
];

const journey: Journey = {
  name: 'notifications',
  title: 'See a notification',
  // No existing group fits "notifications" more specifically — same
  // group `schedule-a-job.journey.ts` already publishes under: a feature
  // of using the app day to day, not an AI-connection step ('Getting
  // started') or a memory/agent concept ('AI & Memory').
  docsSection: 'Using Pane',
  prerequisite: PREREQUISITE,
  steps,
};

test('notifications', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
