/**
 * scheduledPanel.ts — the Jobs page (#3050 PR 8, §36.3.8; a Desk page since #927).
 *
 * Pure, side-effect-free logic for the panel: the Active/Done tab
 * partition, the Active tab's sort ("failed and missed first, then by
 * next run, paused last" — design sheet 1a annotation #1), each row's
 * visual state (maps to `sched.css`'s `.sc.k-*`/`.st-*` classes), and
 * time formatting.
 *
 * Kept separate from `ScheduledPanel.svelte` so this has a real Vitest
 * surface with zero Tauri/`invoke` import-time dependency — same split
 * `jobStatusChip.ts` already established for the chat chip's own
 * formatting logic (4d-skip only covers the pixel walk, never the
 * data-level logic itself).
 *
 * §36.3.8 (Reed's PR 8 scope audit §1): the backend's `list_scheduled_jobs`
 * returns every job except ordinary spawns and wakes (#1184), unsorted beyond a stable `next_run_at` tie
 * break — tab membership (a pure `status` concern) and sort are THIS
 * module's job, not the backend's.
 */

export interface ScheduledJobRow {
  id: string;
  title: string;
  /** 'once' | 'recurring' | 'heartbeat' | 'reminder', and 'spawn' or 'wake'
   *  only while that job waits for the user's OK (#1184). */
  kind: string;
  agent: string;
  project: string;
  project_id: string;
  next_run_at: string | null;
  /** 'pending' | 'running' | 'sent' | 'paused' (Active) |
   *  'done' | 'failed' | 'stopped' | 'cancelled' (Done) */
  status: string;
  missed_count: number;
  started_at: string | null;
  finished_at: string | null;
  last_error: string | null;
  session_id: string;
  /** #3134 C26: added to `list_scheduled_jobs`'s SELECT for the Edit
   *  dialog's pre-fill — the backend's own row already carried every one
   *  of these columns (no schema change), this panel's query just didn't
   *  read them until Edit needed to. */
  brief: string;
  cron: string | null;
  run_at: string | null;
  agent_id: string;
  /** #553 build PR 4d (spec 41.9): a consent request for this job is
   *  pending (`list_scheduled_jobs`). Optional so older fixtures that
   *  predate the field still type-check; absent reads as false. */
  needs_ok?: boolean;
  /** #834: `list_scheduled_jobs` sets this only while the row is `pending`
   *  and due and the Concurrent jobs limit is reached. Optional so older
   *  fixtures type-check; absent reads as false. */
  queued?: boolean;
  /** #939: a finished (`done`) job with an open Allow or Not now request.
   *  `list_scheduled_jobs` sets it; the row is listed under Active.
   *  Optional so older fixtures type-check; absent reads as false. */
  waiting_on_you?: boolean;
}

/** §36.3.8: "Two tabs, driven by `status`." */
export const ACTIVE_STATUSES = ['pending', 'running', 'sent', 'paused'] as const;
export const DONE_STATUSES = ['done', 'failed', 'stopped', 'cancelled'] as const;

/** #1184 (Matt's #553 ruling): a background helper or wake-up job has no
 *  "Run now", as it has no "Run job again" (`RUN_ONCE_MORE_KINDS`). */
export function canRunNow(row: ScheduledJobRow): boolean {
  return row.kind !== 'spawn' && row.kind !== 'wake';
}

export function isActiveStatus(status: string): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(status);
}

export function isDoneStatus(status: string): boolean {
  return (DONE_STATUSES as readonly string[]).includes(status);
}

/** §3151 PR2/C24 — the Done tab's own "Show deleted" toggle (NOT the
 *  SessionsDrawer's unrelated `showHidden`/`hidden_at` toggle — different
 *  mechanism, different column, see that PR's own scope note). By
 *  default, `cancelled` ("Deleted") rows are hidden from the Done tab so
 *  it shows "completed and failed only," matching what the tab name
 *  implies. `showDeleted = true` reveals them. `stopped` rows are
 *  unaffected either way — they were never part of this toggle's scope
 *  (#3136/#3151 both name only `cancelled` as the hidden-by-default
 *  status). Archived rows never reach this function at all — the
 *  backend's `list_scheduled_jobs` excludes `archived_at IS NOT NULL`
 *  unconditionally, before the toggle is ever consulted. */
export function visibleDoneRows(doneRows: ScheduledJobRow[], showDeleted: boolean): ScheduledJobRow[] {
  if (showDeleted) return doneRows;
  return doneRows.filter((r) => r.status !== 'cancelled');
}

export function partitionScheduledJobs(
  rows: ScheduledJobRow[]
): { active: ScheduledJobRow[]; done: ScheduledJobRow[] } {
  // #939 (spec runtime.md 36.3.8): the one exception to "driven by status".
  // A `done` job waiting on an Allow or Not now answer is listed under
  // Active until it is answered. The backend decides it (`waiting_on_you`),
  // never this function by guessing from the request's wording.
  const waiting = (r: ScheduledJobRow) => r.status === 'done' && r.waiting_on_you === true;
  const active = rows.filter((r) => isActiveStatus(r.status) || waiting(r));
  const done = rows.filter((r) => isDoneStatus(r.status) && !waiting(r));
  return { active, done };
}

/**
 * Row visual state — maps 1:1 to the design sheet's left-border/status-pill
 * classes (`sched.css`: `.sc.k-run` teal, `.sc.k-miss` amber, `.sc.k-fail`
 * red, `.sc.k-pause` dimmed, no stripe for a healthy "Active" row — the
 * fifth row state the Notes section calls out explicitly: "a healthy,
 * waiting schedule... the neutral pill with a green dot").
 *
 * The design sheet's Active tab (1a) shows a row with a RED "Failed"
 * badge ("Weekly review") that still has a future `next_run_at` — this is
 * NOT `agent_jobs.status = 'failed'` (that status is terminal, Done-tab
 * only, per §36.3.8's own partition). It's §36.3.4 Ruling 3's per-firing
 * failure signal on a recurring/heartbeat job that is STILL `'pending'`
 * (self-heals at the next scheduled firing — only the 3rd consecutive
 * failure flips `status` to the terminal `'failed'`): `last_error`
 * non-NULL while `status` is still an Active one. "Missed" is the
 * analogous non-terminal signal (`missed_count > 0`). `paused` overrides
 * both (Notes: "Paused rows dim instead" of showing a color stripe).
 */
export type RowVisualState = 'running' | 'missed' | 'failed' | 'paused' | 'needs_ok' | 'active' | 'done';

export function rowVisualState(row: ScheduledJobRow): RowVisualState {
  if (row.status === 'running') return 'running';
  if (row.status === 'paused') return 'paused';
  if (isActiveStatus(row.status) && row.last_error) return 'failed';
  if (isActiveStatus(row.status) && row.missed_count > 0) return 'missed';
  // #553 build PR 4d (spec 41.9, Matt's ruling 9): "Needs your OK" takes the
  // place of "Active", and of "Completed" for a job that ended `done` (a
  // one-time job that was refused still ends `done` and sits in the Done
  // tab). Running, Missed, Failed, and Paused above win over it, and so do a
  // failed, stopped, or deleted Done row.
  if (row.status === 'done' && row.needs_ok) return 'needs_ok';
  if (isDoneStatus(row.status)) return 'done';
  if (row.needs_ok) return 'needs_ok';
  return 'active';
}

/** §36.3.8/Notes: "Row sort is one flat list: failed and missed first,
 *  then by next run, paused last." #927: a row showing "Needs your OK" comes
 *  before all of them. */
function activeSortRank(row: ScheduledJobRow): number {
  const state = rowVisualState(row);
  if (state === 'needs_ok') return -1;
  if (state === 'failed' || state === 'missed') return 0;
  if (state === 'paused') return 2;
  return 1;
}

export function sortActiveRows(rows: ScheduledJobRow[]): ScheduledJobRow[] {
  return [...rows].sort((a, b) => {
    const ra = activeSortRank(a);
    const rb = activeSortRank(b);
    if (ra !== rb) return ra - rb;
    // Within the same rank, order by next_run_at ascending. A paused row
    // has no meaningful next_run_at (claim_due_jobs never selects it) —
    // sorts after any row that has one, stable among themselves.
    if (!a.next_run_at && !b.next_run_at) return 0;
    if (!a.next_run_at) return 1;
    if (!b.next_run_at) return -1;
    return a.next_run_at.localeCompare(b.next_run_at);
  });
}

/** §36.3.8: Done tab is "newest first" — by `finished_at` descending,
 *  falling back to `id` for a stable order among ties/missing values
 *  (e.g. a `cancelled` row's `finished_at` may be unset — Reed's scope
 *  audit §5 confirms `cancel_job` never writes `finished_at`). */
export function sortDoneRows(rows: ScheduledJobRow[]): ScheduledJobRow[] {
  return [...rows].sort((a, b) => {
    const at = a.finished_at ?? '';
    const bt = b.finished_at ?? '';
    if (at !== bt) return bt.localeCompare(at);
    return b.id.localeCompare(a.id);
  });
}

/** SQLite's `datetime('now')`-shaped string ("YYYY-MM-DD HH:MM:SS", no
 *  offset, implicitly UTC) — same parse shape `jobStatusChip.ts`'s
 *  `parseStoredDatetime` already uses. */
function parseStored(raw: string | null): Date | null {
  if (!raw) return null;
  const parsed = new Date(raw.replace(' ', 'T') + 'Z');
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** #820, #833: a row is still waiting to start only while it is `pending`
 *  and its next run time is already due. A repeating job the tick claimed
 *  stays `running` for its whole run, and its next run time moves to the
 *  future; neither state is waiting to start. When the run ends it returns
 *  to `pending` with that future time. Reads the stored format (UTC, no
 *  zone) and an ISO time with a zone. */
export function isDueToStart(row: ScheduledJobRow, now: Date = new Date()): boolean {
  if (row.status !== 'pending' || !row.next_run_at) return false;
  const raw = row.next_run_at;
  const at = /(Z|[+-]\d\d:\d\d)$/i.test(raw) ? new Date(raw) : parseStored(raw);
  return at !== null && !Number.isNaN(at.getTime()) && at.getTime() <= now.getTime();
}

/** #834: the row is held back by the Concurrent jobs limit. The backend
 *  computes the flag from the same count as the claim, so the panel never
 *  guesses the limit. A running row is never queued, and neither is a row
 *  that needs the user's OK. */
export function isQueued(row: ScheduledJobRow): boolean {
  return row.queued === true && row.status === 'pending' && rowVisualState(row) !== 'needs_ok';
}

/** Zero-padded 24-hour `HH:MM` — Matt's explicit override of the design
 *  sheet's 12-hour rendering (`9:00 AM`) for this build. No `hour12`. */
function formatClock24(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today 18:00" / "Tomorrow 07:00" / "Mon Nov 2, 09:00" — same relative-
 *  day vocabulary the design sheet uses ("Today 6:00 PM", "Mon Nov 2,
 *  9:00 AM"), rendered in 24-hour time per Matt's override. */
export function formatScheduleDateTime(raw: string | null, now: Date = new Date()): string {
  const d = parseStored(raw);
  if (!d) return '';
  if (isSameCalendarDay(d, now)) return `Today ${formatClock24(d)}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (isSameCalendarDay(d, tomorrow)) return `Tomorrow ${formatClock24(d)}`;
  return `${WEEKDAY_NAMES[d.getDay()]} ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}, ${formatClock24(d)}`;
}

/** The "Next" column. A paused row has no next run (per the sheet's own
 *  muted "Paused" text in that cell). */
export function formatNextRun(row: ScheduledJobRow, now: Date = new Date()): string {
  if (row.status === 'paused') return 'Paused';
  if (!row.next_run_at) return '—';
  return formatScheduleDateTime(row.next_run_at, now);
}

/** C19 (#3120 PR 3): job-aware copy for a job session's own empty state,
 *  replacing the generic "Fresh session…" hint (`sessionStore.ts`'s
 *  `FRESH_SESSION_HINT`/`FRESH_SESSION_HINT_HOME`) when the zero-message
 *  session IS a job's own session — "Morning brief · Brit · next run
 *  tomorrow 07:30. Reports land here." (the issue's own example copy).
 *  Reuses `formatNextRun` verbatim (the "next run"/"Paused"/"—" column
 *  logic the panel already shows), lowercasing only the leading
 *  relative-day word ("Today"/"Tomorrow"/"Paused") to read naturally
 *  inside a sentence — an absolute weekday date ("Mon Nov 2, 09:00")
 *  stays capitalized, same as any other mid-sentence proper noun. */
export function jobAwareEmptyStateHint(row: ScheduledJobRow, now: Date = new Date()): string {
  const nextRun = formatNextRun(row, now);
  const nextRunText = nextRun === '—' ? 'not scheduled yet' : nextRun.replace(/^(Today|Tomorrow|Paused)/, (m) => m.toLowerCase());
  return `${row.title} · ${row.agent} · next run ${nextRunText}. Reports land here.`;
}

/** The "Last" column — never-run / running-now / failed / missed / plain
 *  completion, matching the sheet's own per-state text (1a's "Not run
 *  yet", "Running now · 0:42", "Today 9:00 AM · failed",
 *  "Fri Oct 23 · 3 missed"). Elapsed-seconds-while-running is left to
 *  the caller (needs a live clock tick this pure function doesn't have);
 *  this returns the static "Running now" text for that state. */
export interface SessionOpenDeps {
  /** `api.switchSession` — the Tauri `switch_session` command, PR 6's
   *  origin-guarded `demote_and_promote`. Must be called for every row
   *  click: it is the ONLY mechanism that resolves a job-origin session
   *  WITHOUT demoting the project's real active interactive session. */
  switchSession: (sessionId: string) => Promise<{ id: string; project_id: string }>;
  /** #904 (§42.12): `openSessionInChat` (`$lib/services/openInChat.ts`),
   *  the one way every job-open path puts a session in the chat. It is
   *  handed the session `switchSession` already returned (#938: no second
   *  `switch_session`), sets the header's session (#3166 C58), and leaves
   *  the Desk where it is. Injected for the same reason as `switchSession`. */
  openInChat: (session: { id: string; project_id: string }) => Promise<unknown>;
  /**
   * #3151 PR1 Commit F: the chat view's own current session, read ONCE
   * before switching — handed to `recordBackTarget` below so the back
   * button/`Cmd+[` can return to wherever the user was. Optional —
   * omitted entirely by `scheduledPanel.test.ts`'s existing pure-logic
   * tests, which don't exercise the back-target side effect.
   */
  getCurrentSessionId?: () => string | null;
  /**
   * #3151 PR1 Commit F: injected rather than imported directly — this
   * module's own header states "zero Tauri/`invoke` import-time
   * dependency," and `$lib/services/jobSessionBack.ts`'s real
   * `recordJobSessionEntry` imports `$lib/api`. The real caller
   * (`ScheduledPanel.svelte`) wires the real function in; tests inject
   * a spy, same as `switchSession`/`openInChat` above.
   */
  recordBackTarget?: (previousSessionId: string | null, targetSessionId: string) => void;
}

/**
 * Row click → open that schedule's session in the chat, via the EXACT SAME
 * path a notification's click-to-open uses (`NotificationPanel.svelte`'s
 * `target_kind === 'session'` case): `switchSession` (PR 6's origin-guarded
 * `demote_and_promote`) then `openSessionInChat`. Never a new command,
 * never a new guard — task item 4. #904 (§42.12): the Desk does not move.
 *
 * Extracted as a pure, dependency-injected function (not inline in
 * `ScheduledPanel.svelte`) so it has a real Vitest surface without
 * mounting the component or a live Tauri runtime.
 */
export async function openScheduledJobSession(
  row: ScheduledJobRow,
  deps: SessionOpenDeps
): Promise<void> {
  // #3151 PR1 Commit F: read BEFORE switching — this is "where the user
  // was a moment ago," the one-deep back target.
  const previousSessionId = deps.getCurrentSessionId?.() ?? null;
  const session = await deps.switchSession(row.session_id);
  await deps.openInChat(session);
  deps.recordBackTarget?.(previousSessionId, row.session_id);
}

/** #3134 C26 — the Edit dialog's two inverse formatters. Both pure, zero
 *  DOM, same file/pattern as `parseStored`/`formatClock24`/`buildCron`'s
 *  own forward-direction siblings (the latter lives in
 *  `ScheduledPanel.svelte`, not here — see that file's own `buildCron`
 *  doc comment, which `cronToFrequency` below is the literal inverse of).
 */

/** The simplified frequency picker's recurring subset — `'once'` is
 *  deliberately excluded (that path uses `toDatetimeLocalValue` below,
 *  never this type). */
export type Frequency = 'daily' | 'weekdays' | 'hourly' | 'weekly';

/** The names the New job form's "When" picker and a job's row both use. */
export const FREQUENCY_LABELS: Record<'once' | Frequency, string> = {
  once: 'Once',
  daily: 'Daily',
  weekdays: 'Weekdays',
  hourly: 'Every 4 hours',
  weekly: 'Weekly (Monday)',
};

/** #927: a job's schedule in words, from its stored run time or cron. A cron
 *  the form cannot express (or no time at all) gives no words. */
export function scheduleWords(row: ScheduledJobRow, tz?: string): string {
  if (row.kind === 'once') {
    const time = toDatetimeLocalValue(row.run_at, tz).split('T')[1];
    return time ? `${FREQUENCY_LABELS.once} at ${time}` : '';
  }
  const parsed = row.cron ? cronToFrequency(row.cron) : null;
  if (!parsed) return '';
  if (parsed.frequency === 'hourly') return FREQUENCY_LABELS.hourly;
  return `${FREQUENCY_LABELS[parsed.frequency]} at ${parsed.time}`;
}

/** Once-job pre-fill: the stored UTC datetime string → the exact
 *  `<input type="datetime-local">` value shape (`YYYY-MM-DDTHH:MM`,
 *  local, no seconds). **Never `.toISOString()`** — that's UTC and
 *  would silently shift the pre-filled time by the local offset
 *  (Ruling 1's "inverse formatters" item). `''` for `null`/unparseable
 *  input (an empty, not-yet-filled control, same as a fresh "New job"
 *  open with no `formOnceDateTime` set).
 *
 *  `tz` (Matt's ruling, #3134 C26 post-merge TZ-mocking fix): an
 *  optional explicit IANA zone name. Omitted (the only way any real
 *  caller ever invokes this — `ScheduledPanel.svelte`'s
 *  `openEditJobModal` passes its own `editDatetimeTz` prop through
 *  unchanged, which is `undefined` for the one real mount in
 *  `+page.svelte`) → **identical to the original behavior**: LOCAL
 *  `Date` getters, same ones `formatClock24` above uses, i.e. whatever
 *  zone the process/browser is actually running in. A real user's
 *  pre-filled time is byte-for-byte unchanged by this parameter's
 *  existence. Supplied → resolved via `Intl.DateTimeFormat`'s
 *  `timeZone` option instead of the ambient getters, so a test can
 *  state the exact zone it means without mutating `process.env.TZ`
 *  (vitest's default `threads` pool does not honor a mid-test
 *  reassignment of that for already-initialized `Date` local getters —
 *  see `scheduledPanel.test.ts`'s and
 *  `ScheduledPanel.editJob.test.ts`'s own call sites). */
export function toDatetimeLocalValue(raw: string | null, tz?: string): string {
  const d = parseStored(raw);
  if (!d) return '';
  if (tz) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

/** #846: the default date and time for a new Once job: the next full hour
 *  strictly after `now` (exactly on the hour still moves to the next one),
 *  as wall-clock `YYYY-MM-DD` and `HH:MM` in `tz` (an IANA zone name) or,
 *  when `tz` is omitted, the local zone, the same rule as
 *  `toDatetimeLocalValue`. Pure: the caller passes `now`, nothing here reads
 *  the clock. The hour is added on the wall-clock fields, so the date rolls
 *  over midnight (23:30 gives 00:00 the next day). */
export function defaultOnceDateTime(now: Date, tz?: string): { date: string; time: string } {
  let y: number, mo: number, d: number, h: number;
  if (tz) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    y = num('year');
    mo = num('month');
    d = num('day');
    h = num('hour');
  } else {
    y = now.getFullYear();
    mo = now.getMonth() + 1;
    d = now.getDate();
    h = now.getHours();
  }
  // Wall-clock arithmetic in UTC fields so month and year roll correctly.
  const next = new Date(Date.UTC(y, mo - 1, d, h + 1, 0, 0));
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`,
    time: `${pad(next.getUTCHours())}:00`,
  };
}

/** Recurring-job pre-fill: the inverse of `ScheduledPanel.svelte`'s
 *  `buildCron()` — matches exactly the 4 literal shapes that function
 *  can produce (`daily`: `MM HH * * *`; `weekdays`: `MM HH * * 1-5`;
 *  `weekly`: `MM HH * * 1`; `hourly`/every-4-hours (step-4 hour field),
 *  which discards the hour field entirely, same as `buildCron`'s own
 *  hourly branch does on the way out — so the round-tripped `time`'s
 *  hour component is a `'00'` placeholder, never read back out by
 *  `buildCron` either). Returns `null` for ANYTHING else — most
 *  plausibly a cron authored by the `schedule_job` AI tool's free-form
 *  expression, which the picker was never meant to express (§36.3.8:
 *  "a deliberate subset, not free-form cron entry"). `null` is Ruling
 *  3's exact trigger for showing the raw cron text field instead of the
 *  frequency controls — checked ONCE, at dialog-open, never on every
 *  keystroke (so the control doesn't flicker mid-edit). */
export function cronToFrequency(cron: string): { frequency: Frequency; time: string } | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, month, dow] = parts;
  if (dom !== '*' || month !== '*') return null;
  if (!/^\d{1,2}$/.test(min) || Number(min) > 59) return null;
  const mm = min.padStart(2, '0');

  if (hour === '*/4') {
    if (dow !== '*') return null;
    return { frequency: 'hourly', time: `00:${mm}` };
  }
  if (!/^\d{1,2}$/.test(hour) || Number(hour) > 23) return null;
  const hh = hour.padStart(2, '0');
  if (dow === '*') return { frequency: 'daily', time: `${hh}:${mm}` };
  if (dow === '1-5') return { frequency: 'weekdays', time: `${hh}:${mm}` };
  if (dow === '1') return { frequency: 'weekly', time: `${hh}:${mm}` };
  return null;
}

export function formatLastRun(row: ScheduledJobRow, now: Date = new Date()): string {
  if (row.status === 'running') return 'Running now';
  if (!row.started_at && !row.finished_at) return 'Not run yet';
  const when = formatScheduleDateTime(row.finished_at ?? row.started_at, now);
  if (row.status === 'failed' || row.last_error) return `${when} · failed`;
  if (row.missed_count > 0) return `${when} · ${row.missed_count} missed`;
  return when;
}
