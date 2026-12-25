<script module lang="ts">
  /**
   * The New job window's form. Module state on purpose (#927): the page is
   * destroyed when the Desk shows something else, and a half-filled form must
   * reopen when the user returns. Cancel, the X, Escape, and a successful save
   * close it (`closeModal`), and every open resets it.
   */
  let showModal = $state(false);
  let selectedPresetId: string | null = $state(null);
  let formName = $state('');
  let formBrief = $state('');
  let formProjectId = $state('workspace');
  let formAgentId = $state('');
  let formFrequency: 'once' | 'daily' | 'weekdays' | 'hourly' | 'weekly' = $state('daily');
  let formTime = $state('09:00');
  // #807: the Once field is two inputs, a date and a typed time (the same
  // time input Daily uses). `formOnceDateTime` stays the one value the
  // submit paths read, in the unchanged `YYYY-MM-DDTHH:MM` local shape.
  let formOnceDate = $state('');
  let formOnceTime = $state('');
  let formError: string | null = $state(null);
  let formSubmitting = $state(false);
  // #3134 C26 — Edit: `null` means "New job" (the only state before this
  // PR). Non-null is the job id being edited; `submitNewSchedule()`
  // branches on this to call `updateScheduledJob` instead of
  // `createScheduledJob`.
  let editingJobId: string | null = $state(null);
  // `null` = the normal frequency/time picker. A non-null string is a
  // stored cron `cronToFrequency` couldn't classify into one of the 4
  // known buckets — the raw text field replaces the picker, holding
  // this value verbatim (Ruling 3).
  let formRawCron: string | null = $state(null);
</script>

<script lang="ts">
  /**
   * ScheduledPanel.svelte — the Jobs page on the Desk (#927 + #928, part of
   * #799; spec `docs/spec/home-views.md` §42.12, §36.3.8 before it).
   *
   * A PAGE: `CanvasRenderer.svelte` draws it for the `jobs` view. Its title
   * and its "New job" button are the Desk's header band (`deskActions`). The
   * New job window sits over the Desk frame only (`position: absolute`), so
   * the chat and the menu stay usable; because the Desk can then move while
   * it is open, the form lives in module state and comes back on return.
   *
   * QUERY: the `jobs` store (`stores/jobs.ts`, also the menu's count), which
   * calls `api.listScheduledJobs()` — `ai::scheduler::list_scheduled_jobs`,
   * a bare command (not the `list_jobs` AI tool — see that command's own
   * doc comment for why). Returns every `agent_jobs` row, across
   * every project, except spawn and wake rows that are not waiting for the
   * user's OK (#1184). Tab partition/sort/visual
   * state are `scheduledPanel.ts`'s pure functions (own Vitest coverage).
   *
   * ROW CLICK: `switch_session` (PR 6's origin-guarded
   * `demote_and_promote`) + `openSessionInChat` (#904: the chat switches,
   * the Desk stays) — the EXACT frontend path
   * `NotificationPanel.svelte`'s `target_kind === 'session'` case
   * already uses for a job-origin session (§36.7). Never a new command,
   * never a new guard.
   *
   * PRESETS/NEW SCHEDULE: `api.createScheduledJob()` — a thin wrapper
   * over `execute_schedule_job`, the SAME function the `schedule_job` AI
   * tool calls. Shared create path (task item 5).
   *
   * 24-HOUR TIME: Matt's explicit override of the design sheet's 12-hour
   * rendering (`9:00 AM`) — `scheduledPanel.ts`'s formatters never emit
   * AM/PM.
   *
   * EDIT (#3134 C26): `openEditJobModal(row)` is a sibling to
   * `openNewScheduleModal(preset)` below, reusing the SAME form-state
   * variables and the SAME modal/submit machinery — no dialog refactor.
   * Offered on Active rows for `kind IN ('once', 'recurring')` only
   * (`heartbeat`/`reminder` carry enough special-case machinery that
   * editing them is unscoped, separate work), disabled while
   * `status === 'running'` (flat refuse, same shape as the backend's own
   * `WHERE status != 'running'` guard — never a wait-then-edit dance).
   * Saving calls `api.updateScheduledJob(editingJobId, ...)` instead of
   * `api.createScheduledJob(...)` — the one branch point in
   * `submitNewSchedule()`. A recurring job whose stored cron doesn't
   * match any of `buildCron()`'s 4 literal shapes
   * (`cronToFrequency(row.cron)` returns `null`) shows that cron as a
   * raw text field (`formRawCron`) in place of the frequency/time
   * controls — checked ONCE at `openEditJobModal` time, never on every
   * keystroke. `openNewScheduleModal` always resets `editingJobId` and
   * `formRawCron` to `null` so a fresh "New job" open can never show a
   * leftover raw-cron field from a prior Edit session (not a silent
   * third edit mode — same dialog, one control conditionally swapped).
   */
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import * as api from '$lib/api';
  import { openSessionInChat } from '$lib/services/openInChat';
  import { get } from 'svelte/store';
  import { projects, activeChatThreadId } from '$lib/stores/app';
  import { jobs as jobsStore, refreshJobs, chatNoRoom, NO_ROOM_MESSAGE } from '$lib/stores/jobs';
  import { registerDeskActions, unregisterDeskActions } from '$lib/stores/deskActions';
  import { showDeskNotice } from '$lib/stores/deskNotice';
  import { recordJobSessionEntry } from '$lib/services/jobSessionBack';
  import type { Session } from '$lib/types';
  import { matchesSearchQuery } from '$lib/utils/searchMatch';
  import SearchableSelect from './SearchableSelect.svelte';
  import DeskPage from './DeskPage.svelte';
  import {
    partitionScheduledJobs,
    sortActiveRows,
    sortDoneRows,
    visibleDoneRows,
    defaultOnceDateTime,
    editOnceFields,
    cronToFrequency,
    rowJobState,
    rowVisualState,
    waitsOnUser,
    hasOpenRequest,
    failureLine,
    isDueToStart,
    isQueued,
    canRunNow,
    formatNextRun,
    formatLastRun,
    openScheduledJobSession,
    scheduleWords,
    FREQUENCY_LABELS,
    type ScheduledJobRow,
  } from '$lib/scheduledPanel';

  /** A test-only zone for `defaultOnceDateTime` (the New job form's default
   *  date and time). The one real mount (`CanvasRenderer.svelte`'s bare
   *  `<ScheduledPanel />`) never passes it, so the app uses the local zone. A
   *  stored `run_at` never reads it (#1218). */
  interface Props {
    editDatetimeTz?: string;
  }
  let { editDatetimeTz }: Props = $props();

  // #957: the store keeps `loaded` true from the first good read, and
  // `loadFailed` is a flag, never text: the page owns both lines.
  const jobs = $derived($jobsStore.rows);
  const loaded = $derived($jobsStore.loaded);
  const loadFailed = $derived($jobsStore.loadFailed);
  let activeTab: 'active' | 'done' = $state('active');
  let confirmDeleteId: string | null = $state(null);
  let runNowInFlight: Set<string> = $state(new Set());
  // #808: job id to the next_run_at the list showed right after a successful
  // Run now. The row reads "Starting…" while it is still pending with that
  // same next_run_at; any other state or time clears it (see isStarting).
  // #820: and only while that time is already due (isDueToStart), so a
  // repeating job the tick claimed before the reload never sticks.
  let startingJobs: Map<string, string | null> = $state(new Map());

  function isStarting(row: ScheduledJobRow): boolean {
    return isDueToStart(row) && !hasOpenRequest(rowVisualState(row)) && startingJobs.has(row.id) && startingJobs.get(row.id) === row.next_run_at;
  }
  // C31 (#3128, UI half): a refused Run now (e.g. "Run now is disabled
  // while a run is already in flight") previously only reached
  // console.error — nothing in the DOM changed. Keyed by row id (not a
  // single scalar) since more than one row's Run now could be in flight
  // at once.
  let runNowError: Map<string, string> = $state(new Map());

  // #936: a Done-tab delete that failed. One line per row, cleared on the
  // next attempt. The in-flight set makes a second click on Yes do nothing.
  const DELETE_DONE_BUSY_LINE = "Work that came from this job is still running, so it can't be deleted yet.";
  const DELETE_DONE_FAILED_LINE = "Pane couldn't delete this job. Try again in a moment.";
  let deleteDoneInFlight: Set<string> = $state(new Set());
  let deleteDoneError: Map<string, string> = $state(new Map());

  // #941: a failed Pause, Resume, or Delete on the Active tab, and a failed
  // Clear done or Run now. The commands return a fixed code (`failed` or
  // `still_running`); every line below comes from the code and the action
  // only, never from the error's own text.
  const PAUSE_FAILED_LINE = "Pane couldn't pause this job. Try again in a moment.";
  const RESUME_FAILED_LINE = "Pane couldn't resume this job. Try again in a moment.";
  const DELETE_FAILED_LINE = "Pane couldn't delete this job. Try again in a moment.";
  const CLEAR_DONE_FAILED_LINE = "Pane couldn't clear the finished jobs. Try again in a moment.";
  const RUN_NOW_FAILED_LINE = "Pane couldn't start this job. Try again in a moment.";
  const DISMISS_FAILED_LINE = "Pane couldn't dismiss this job. Try again in a moment.";
  const STILL_RUNNING_LINE = 'This job is still running.';
  // One line per row for Pause, Resume, Delete, and Dismiss. The next attempt of any
  // row action clears it (see clearRowLines).
  let rowActionError: Map<string, string> = $state(new Map());
  let clearDoneError: string | null = $state(null);

  function actionLine(err: unknown, failedLine: string): string {
    return err === 'still_running' ? STILL_RUNNING_LINE : failedLine;
  }

  function setRowActionError(id: string, line: string) {
    rowActionError = new Map(rowActionError).set(id, line);
  }

  function clearRowLines(id: string) {
    if (rowActionError.has(id)) {
      const cleared = new Map(rowActionError);
      cleared.delete(id);
      rowActionError = cleared;
    }
    if (runNowError.has(id)) {
      const cleared = new Map(runNowError);
      cleared.delete(id);
      runNowError = cleared;
    }
  }
  // §36.3.7 carry-over (#3050 PR 9) — rows currently waiting on
  // `waitForRunningJobToStop` before their Pause/Delete action actually
  // applies. Separate from `runNowInFlight` (a different action, same
  // "disable + show it's working" shape).
  let stoppingInFlight: Set<string> = $state(new Set());
  // §3151 PR2/C24 — the Done tab's own "Show deleted" toggle (NOT
  // SessionsDrawer's unrelated hidden_at toggle). Default false: Done
  // shows completed+failed only, matching the tab name.
  let showDeleted = $state(false);
  let clearingDone = $state(false);
  // §3151 PR2/C24 — Delete on a Done card: hard delete, its own
  // confirm-id state (separate from the Active tab's `confirmDeleteId`
  // above — different command, different guard, never conflated).
  let confirmDeleteDoneId: string | null = $state(null);

  const formOnceDateTime = $derived(formOnceDate && formOnceTime ? `${formOnceDate}T${formOnceTime}` : '');

  let agentsList: { id: string; name: string }[] = $state([]);

  // #3171 PR 2 (C51/C57): the New job dialog's Project/Agent fields now
  // use the SAME generic SearchableSelect component the AI-tab model
  // pickers use (Matt's ruling — "it has to be the same component").
  // `formProjectItems`/`formAgentItems` are the full, unfiltered
  // {id, label} option lists — SearchableSelect does its own search
  // filtering internally via `filterItem` below; the root-projects-only
  // filter (C56) still runs here since it's unrelated to search.
  let formProjectItems = $derived([
    { id: 'workspace', label: 'Home' },
    ...$projects.filter(p => !p.parent_id).map(p => ({ id: p.id, label: p.name })),
  ]);
  let formAgentItems = $derived(agentsList.map(a => ({ id: a.id, label: a.name })));

  function formItemDisplayText(items: { id: string; label: string }[], id: string): string {
    return items.find(i => i.id === id)?.label ?? '';
  }
  // The "Home" sentinel row is always shown regardless of the typed
  // query — matches the pre-extraction behavior, where "Home" was a
  // hardcoded `<option>` outside the search-filtered `{#each}` entirely.
  function formProjectFilterItem(item: { id: string }, lowerSearch: string): boolean {
    const labelled = item as { id: string; label: string };
    return labelled.id === 'workspace' || matchesSearchQuery(labelled.label, lowerSearch);
  }
  function formAgentFilterItem(item: { id: string }, lowerSearch: string): boolean {
    const labelled = item as { id: string; label: string };
    return matchesSearchQuery(labelled.label, lowerSearch);
  }
  // Preserves the original list order (fixture/backend order, never
  // re-sorted) — the native `<select>`s this replaces never sorted
  // their `<option>`s either. Still used unchanged by the Agent field
  // (no pinned row, no ordering complaint for it).
  function formItemsUnsorted(items: { id: string }[]): { id: string }[] {
    return items;
  }

  // #3178 (C57, third attempt) — the Project field's own ordering fix.
  // Reed's audit: C56's pin ("Home always visible regardless of query",
  // delivered entirely by `formProjectFilterItem`'s unconditional
  // pass-through, untouched by this function) and "typed match first"
  // are two different requirements `formItemsUnsorted` above can't
  // satisfy together — pinning-without-reordering and relevance-
  // ordering are mutually exclusive once more than one item matches.
  // Keeps the pin (Home is never filtered OUT — that's `filterItem`'s
  // job, not this one) but drops "always first": when a query is
  // typed, an item whose label actually matches ranks ahead of Home
  // when Home itself doesn't match. Home participates like any other
  // item — a query that DOES match "home" leaves it wherever a stable
  // sort puts it among the other matches (first, since it's first in
  // the source array), preserving "type nothing or type 'home' to find
  // it" exactly as before.
  function formProjectSortItems(items: { id: string }[], lowerSearch: string): { id: string }[] {
    if (!lowerSearch) return items; // empty query: unaffected, Home stays first (unsorted order).
    return [...items].sort((a, b) => {
      const aMatches = matchesSearchQuery((a as { id: string; label: string }).label, lowerSearch);
      const bMatches = matchesSearchQuery((b as { id: string; label: string }).label, lowerSearch);
      if (aMatches === bMatches) return 0; // stable sort: original relative order preserved within each group.
      return aMatches ? -1 : 1;
    });
  }

  const active = $derived(sortActiveRows(partitionScheduledJobs(jobs).active));
  // §3151 PR2/C24: `doneAll` is the full Done-tab dataset (including
  // cancelled — archived rows never reach `jobs` at all, the backend
  // already excludes them); `done` is what's actually rendered, after
  // the "Show deleted" toggle's filter. "Clear done" archives `doneAll`
  // — the full dataset, not just what the toggle happens to be showing
  // (see `api.clearDoneJobs`'s own doc comment for the reasoning).
  const doneAll = $derived(sortDoneRows(partitionScheduledJobs(jobs).done));
  const done = $derived(visibleDoneRows(doneAll, showDeleted));

  // #939: the panel follows the open chat session. When it is a listed job's
  // own session, by any route (Open session, the receipt, the bell, Back),
  // switch to that job's tab once, bring its row into view, and play one light
  // highlight on it (#1217). It switches when the
  // open session changes or the row first appears in the list, never on a
  // refresh, so the other tab can still be clicked afterwards. A row the
  // tabs do not show (not listed, or a deleted job while "Show deleted" is
  // off) changes nothing.
  const openSessionId = $derived($activeChatThreadId);
  let followSeenSession: string | null = null;
  let followDone = false;
  $effect(() => {
    const sid = openSessionId;
    if (sid !== followSeenSession) {
      followSeenSession = sid;
      followDone = false;
    }
    if (followDone || !sid) return;
    const onActive = active.find((r) => r.session_id === sid);
    const row = onActive ?? done.find((r) => r.session_id === sid);
    if (!row) return;
    followDone = true;
    activeTab = onActive ? 'active' : 'done';
    arriveAt(row.id);
  });

  // #1217: the row the page has just moved to. The highlight is a CSS animation
  // and ends when the animation does; there is no timer.
  let pageEl: HTMLElement | undefined = $state();
  let arrivedJobId: string | null = $state(null);
  function arriveAt(id: string) {
    arrivedJobId = id;
    // The row may be on the tab that is only now being shown.
    void tick().then(() => {
      const rows = Array.from(pageEl?.querySelectorAll<HTMLElement>('[data-job-id]') ?? []);
      rows.find((el) => el.dataset.jobId === id)?.scrollIntoView?.({ block: 'nearest' });
    });
  }
  function onRowAnimationEnd(e: AnimationEvent, id: string) {
    if (e.target === e.currentTarget && arrivedJobId === id) arrivedJobId = null;
  }
  /** The user's own tab click. It drops a highlight still playing, so coming back does not play it again. */
  function showTab(tab: 'active' | 'done') {
    activeTab = tab;
    arrivedJobId = null;
  }
  const isOpenSession = (row: ScheduledJobRow) => !!openSessionId && row.session_id === openSessionId;

  /** §36.3.8 (Check-in's named heartbeat default, docs/spec/runtime.md:167). */
  const HEARTBEAT_DEFAULT_BRIEF =
    "Review this project's open tasks and recent notes. If anything needs doing or deciding, do it or tell me. If nothing does, reply 'Nothing needed.' and stop.";

  interface Preset {
    id: string;
    name: string;
    subtitle: string;
    brief: string;
    frequency: 'daily' | 'hourly' | 'weekly';
    time: string;
    kind?: 'heartbeat';
    /**
     * #477: required inline icon markup — one or more SVG shape
     * elements (no outer `<svg>` wrapper), viewBox `0 0 24 24`, matching
     * the left menu's icon family exactly: stroke-width 2, round
     * linecap/linejoin, no fill, single colour (see Sidebar.svelte's
     * `.nav-item svg` icons, e.g. the Trash/Home glyphs at
     * ~Sidebar.svelte:818-877). Rendered via `{@html preset.icon}` at
     * BOTH render sites that iterate PRESETS (the Jobs panel empty-state
     * tiles and the New job modal's "Start from" cards) — this field is
     * the single source of truth; neither site hardcodes a fallback
     * glyph of its own any more (both used to render an identical
     * placeholder dot, `<circle cx="12" cy="12" r="3"/>`, independently).
     * `{@html}` is safe here because the value is always one of our own
     * compile-time string literals below, never user input — same
     * pattern ShHeaderMenu.svelte's `typeGlyphMarkup()` already uses for
     * its column-type glyphs.
     *
     * Final icon per preset, chosen by Matt from the candidate
     * comparison image produced in pass 1 (see /tmp/477-icons-report.md
     * for the full candidate history): sun (Morning brief), clock
     * (Check in), clipboard-list (Weekly review), pencil (Custom).
     */
    icon: string;
  }

  const PRESETS: Preset[] = [
    {
      id: 'morning-brief',
      name: 'Morning brief',
      subtitle: "What's due, what changed, what's overdue.",
      brief:
        'Every morning, list what\u2019s due today and this week across my projects, flag anything overdue, and summarize what changed in my notes since yesterday. Keep it under 150 words and end with the one thing I should do first.',
      frequency: 'daily',
      time: '07:00',
      // Matt's pick: Feather "sun" (circle + 8 rays).
      icon: '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>',
    },
    {
      id: 'check-in',
      name: 'Check in',
      subtitle: 'A short status note every few hours.',
      brief: HEARTBEAT_DEFAULT_BRIEF,
      frequency: 'hourly',
      time: '09:00',
      kind: 'heartbeat',
      // Matt's pick: Feather "clock" (circle + hands).
      icon: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    },
    {
      id: 'weekly-review',
      name: 'Weekly review',
      subtitle: 'Done, slipped, and next week\u2019s plan.',
      brief: 'Review this week: what got done, what slipped, and sketch next week\u2019s plan. Keep it concise.',
      frequency: 'weekly',
      time: '09:00',
      // Matt's pick: Lucide "clipboard-list" (clipboard outline + 2
      // lines + 2 dots). NOT Feather's "check-square" — that path is
      // identical to the left menu's own "All Tasks" nav icon, which
      // Matt's ruling bars from reuse just like the bell/calendar.
      icon: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    },
    {
      id: 'custom',
      name: 'Custom',
      subtitle: 'Start with a blank brief.',
      brief: '',
      frequency: 'daily',
      time: '09:00',
      // Matt's pick: Lucide "pencil" (classic diagonal pencil).
      icon: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    },
  ];

  // #808: drop "Starting…" for any job that is no longer waiting on the same
  // run time (running, finished, rescheduled, or gone).
  $effect(() => {
    const rows = jobs;
    untrack(() => {
      if (startingJobs.size === 0) return;
      const kept = new Map<string, string | null>();
      for (const [id, at] of startingJobs) {
        const r = rows.find((j) => j.id === id);
        if (r && isDueToStart(r) && r.next_run_at === at) kept.set(id, at);
      }
      if (kept.size !== startingJobs.size) startingJobs = kept;
    });
  });

  // The band's "New job" button is this page's one action.
  const deskOwner = {};

  onMount(() => {
    registerDeskActions(deskOwner, {
      pageAction: { label: 'New job', kind: 'outline', run: () => openNewScheduleModal(null) },
    });
    api.getAgents().then((a) => { agentsList = a.map((x) => ({ id: x.id, name: x.name })); }).catch((e) => {
      console.error('[ScheduledPanel] getAgents failed:', e);
    });
  });

  onDestroy(() => unregisterDeskActions(deskOwner));

  async function openRow(row: ScheduledJobRow) {
    // #927: with no room for the chat, opening would change nothing the user can
    // see, so the Desk says why. The session still switches.
    if (get(chatNoRoom)) showDeskNotice(NO_ROOM_MESSAGE, 'jobs');
    try {
      await openScheduledJobSession(row, {
        switchSession: api.switchSession,
        // #904 (§42.12): the chat switches to the job's session; the Desk
        // stays. `SessionOpenDeps.openInChat`'s param type is the same
        // deliberately-narrow `{id, project_id}` shape `switchSession`'s own
        // dep type uses (test-mock convenience) — the real backend
        // `switch_session` command this always feeds from (`api.switchSession`,
        // typed `Promise<Session>` in api.ts) genuinely returns a full
        // `Session`, so this cast is honest at the one real call site,
        // not a widening of the test-facing interface.
        openInChat: (session) => openSessionInChat(session as Session),
        // #3151 PR1 Commit F: the Jobs card entry point for the one-deep
        // back button/Cmd+[ — see jobSessionBack.ts's own doc comment.
        getCurrentSessionId: () => get(activeChatThreadId),
        recordBackTarget: recordJobSessionEntry,
      });
    } catch (e) {
      console.error('[ScheduledPanel] openRow failed:', e);
    }
  }

  async function handleRunNow(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    if (row.status === 'running' || runNowInFlight.has(row.id) || isStarting(row)) return;
    runNowInFlight = new Set([...runNowInFlight, row.id]);
    // C31 (#3128, UI half): clear any stale error from a previous refusal
    // before retrying — a fresh attempt shouldn't still show the last one.
    clearRowLines(row.id);
    try {
      await api.runJobNow(row.id);
      await refreshJobs();
      const after = get(jobsStore).rows.find((j) => j.id === row.id);
      if (after && isDueToStart(after)) {
        startingJobs = new Map(startingJobs).set(row.id, after.next_run_at);
      }
    } catch (e) {
      console.error('[ScheduledPanel] runJobNow failed:', e);
      // #833: the click may have been on a stale row. Reload and decide from
      // the row's own status, not from the error text: a running job gets the
      // plain line the consent card uses; any other refusal gets one fixed
      // line (#941), never the command's own text.
      await refreshJobs();
      const stillRunning = get(jobsStore).rows.find((j) => j.id === row.id)?.status === 'running';
      const next = new Map(runNowError);
      next.set(row.id, stillRunning ? STILL_RUNNING_LINE : RUN_NOW_FAILED_LINE);
      runNowError = next;
    } finally {
      const next = new Set(runNowInFlight);
      next.delete(row.id);
      runNowInFlight = next;
    }
  }

  async function handlePauseResume(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    if (stoppingInFlight.has(row.id)) return;
    clearRowLines(row.id);
    try {
      if (row.status === 'running') {
        // §36.3.7 carry-over (#3050 PR 9, Matt's carry-over ruling): no
        // optimistic row flip. Wait for the job to actually leave
        // 'running' (API-runtime: cancel flag + poll; OC-runtime: poll
        // only, no checkpoint to flag) BEFORE applying Pause — never a
        // flat, unactionable refusal the way this used to be.
        stoppingInFlight = new Set([...stoppingInFlight, row.id]);
        try {
          await api.waitForRunningJobToStop(row.id);
          await api.pauseScheduledJob(row.id);
        } finally {
          const next = new Set(stoppingInFlight);
          next.delete(row.id);
          stoppingInFlight = next;
        }
      } else if (row.status === 'paused') {
        await api.resumeScheduledJob(row.id);
      } else {
        await api.pauseScheduledJob(row.id);
      }
      await refreshJobs();
    } catch (e) {
      console.error('[ScheduledPanel] pause/resume failed:', e);
      // #941: say so, from the code only. The reload corrects a stale row.
      setRowActionError(row.id, actionLine(e, row.status === 'paused' ? RESUME_FAILED_LINE : PAUSE_FAILED_LINE));
      await refreshJobs();
    }
  }

  // #1219: a second click while the first is on its way does nothing.
  let dismissInFlight: Set<string> = $state(new Set());

  /** Dismiss on a blocked or failed job: one click, no question. It closes the
   *  job's blocked requests and clears its failure, so a finished job moves to
   *  Done. */
  async function handleDismiss(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    if (dismissInFlight.has(row.id)) return;
    dismissInFlight = new Set([...dismissInFlight, row.id]);
    clearRowLines(row.id);
    try {
      await api.consentDismissBlocked(row.id);
    } catch (err) {
      console.error('[ScheduledPanel] consentDismissBlocked failed:', err);
      setRowActionError(row.id, DISMISS_FAILED_LINE);
    }
    await refreshJobs();
    const next = new Set(dismissInFlight);
    next.delete(row.id);
    dismissInFlight = next;
  }

  function requestDelete(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    if (stoppingInFlight.has(row.id)) return;
    // §36.3.7 carry-over (#3050 PR 9): a running row is no longer a flat
    // refusal — the confirm step is now offered for it too; confirmDelete
    // (below) does the wait-then-cancel sequence.
    confirmDeleteId = row.id;
  }

  function cancelDelete(e: MouseEvent) {
    e.stopPropagation();
    confirmDeleteId = null;
  }

  async function confirmDelete(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    clearRowLines(row.id);
    try {
      if (row.status === 'running') {
        // §36.3.7 carry-over (#3050 PR 9) — same wait-before-act shape as
        // Pause above: no optimistic row flip while still really running.
        stoppingInFlight = new Set([...stoppingInFlight, row.id]);
        try {
          await api.waitForRunningJobToStop(row.id);
          await api.deleteScheduledJob(row.id);
        } finally {
          const next = new Set(stoppingInFlight);
          next.delete(row.id);
          stoppingInFlight = next;
        }
      } else {
        await api.deleteScheduledJob(row.id);
      }
      confirmDeleteId = null;
      await refreshJobs();
    } catch (e) {
      console.error('[ScheduledPanel] deleteScheduledJob failed:', e);
      // #941: say so, from the code only. The reload corrects a stale row.
      setRowActionError(row.id, actionLine(e, DELETE_FAILED_LINE));
      confirmDeleteId = null;
      await refreshJobs();
    }
  }

  /** §3151 PR2/C24 — "Clear done": archives the full Done-tab dataset
   *  (shared `archive_terminal_jobs` mechanism, unconditional trigger —
   *  same backend function the tick's auto-archive sweep uses with the
   *  age-gated trigger instead). */
  async function handleClearDone() {
    if (clearingDone || doneAll.length === 0) return;
    clearingDone = true;
    clearDoneError = null;
    try {
      await api.clearDoneJobs();
      await refreshJobs();
    } catch (e) {
      console.error('[ScheduledPanel] clearDoneJobs failed:', e);
      // #941: one fixed line, from no part of the error's own text.
      clearDoneError = CLEAR_DONE_FAILED_LINE;
      await refreshJobs();
    } finally {
      clearingDone = false;
    }
  }

  /** §3151 PR2/C24 — Delete on a Done card: hard delete (job row +
   *  session), NOT the Active tab's soft-cancel `confirmDelete` above —
   *  deliberately separate state/functions so the two guards can never
   *  be conflated. */
  function requestDeleteDone(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    confirmDeleteDoneId = row.id;
  }

  function cancelDeleteDone(e: MouseEvent) {
    e.stopPropagation();
    confirmDeleteDoneId = null;
  }

  async function confirmDeleteDoneRow(e: MouseEvent, row: ScheduledJobRow) {
    e.stopPropagation();
    // #936: ignore a second click while this row's delete is still running.
    if (deleteDoneInFlight.has(row.id)) return;
    deleteDoneInFlight = new Set([...deleteDoneInFlight, row.id]);
    if (deleteDoneError.has(row.id)) {
      const cleared = new Map(deleteDoneError);
      cleared.delete(row.id);
      deleteDoneError = cleared;
    }
    try {
      await api.deleteArchivedJob(row.id);
      confirmDeleteDoneId = null;
      await refreshJobs();
    } catch (err) {
      console.error('[ScheduledPanel] deleteArchivedJob failed:', err);
      // The command returns the fixed code `busy` or `failed`. The line comes
      // from the code only; the error's own text never reaches the screen.
      const next = new Map(deleteDoneError);
      next.set(row.id, err === 'busy' ? DELETE_DONE_BUSY_LINE : DELETE_DONE_FAILED_LINE);
      deleteDoneError = next;
      confirmDeleteDoneId = null;
    } finally {
      const next = new Set(deleteDoneInFlight);
      next.delete(row.id);
      deleteDoneInFlight = next;
    }
  }

  function openNewScheduleModal(preset: Preset | null) {
    // #3134 C26: explicit reset, every open — a fresh "New job" must
    // never inherit `editingJobId`/`formRawCron` left over from a prior
    // Edit session (the "not a silent third edit mode" guarantee).
    editingJobId = null;
    formRawCron = null;
    selectedPresetId = preset?.id ?? null;
    formName = preset?.name ?? '';
    formBrief = preset?.brief ?? '';
    formFrequency = preset ? (preset.frequency === 'hourly' ? 'hourly' : preset.frequency) : 'daily';
    formTime = preset?.time ?? '09:00';
    // #822: never inherit the Once date/time from the last job edited.
    // #846: start from a real default (next full hour) so Create works untouched.
    ({ date: formOnceDate, time: formOnceTime } = defaultOnceDateTime(new Date(), editDatetimeTz));
    formProjectId = 'workspace';
    formAgentId = agentsList[0]?.id ?? '';
    formError = null;
    showModal = true;
  }

  /** #3134 C26 — the Edit action's own open function, a sibling to
   *  `openNewScheduleModal` above (same form-state variables, same
   *  modal). `kind = 'once'` pre-fills from `row.run_at` (the stable,
   *  user-authored value — `next_run_at` can drift via Run now without
   *  that being an edit the user made), or the next full hour when that
   *  has passed (#1219, `editOnceFields`). `kind = 'recurring'` checks
   *  `cronToFrequency` ONCE, here, to decide picker vs. raw field
   *  (Ruling 3) — never re-checked while the dialog stays open. */
  function openEditJobModal(row: ScheduledJobRow) {
    editingJobId = row.id;
    selectedPresetId = null;
    formName = row.title;
    formBrief = row.brief;
    formProjectId = row.project_id;
    formAgentId = row.agent_id;
    formError = null;
    if (row.kind === 'once') {
      formFrequency = 'once';
      ({ date: formOnceDate, time: formOnceTime } = editOnceFields(row, new Date(), editDatetimeTz));
      formRawCron = null;
      // #822: a once edit must not leave a stale recurring time behind.
      formTime = '09:00';
    } else {
      // #822: a recurring edit must not show the last once job's values.
      // #846: use the real default so switching it to Once saves untouched.
      ({ date: formOnceDate, time: formOnceTime } = defaultOnceDateTime(new Date(), editDatetimeTz));
      const parsed = row.cron ? cronToFrequency(row.cron) : null;
      if (parsed) {
        formFrequency = parsed.frequency;
        formTime = parsed.time;
        formRawCron = null;
      } else {
        // Ruling 3: not one of buildCron()'s 4 known shapes — show it
        // verbatim in the raw field instead of the picker.
        formRawCron = row.cron ?? '';
      }
    }
    showModal = true;
  }

  function closeModal() {
    showModal = false;
    formError = null;
  }

  function selectPreset(preset: Preset) {
    openNewScheduleModal(preset);
  }

  /** Builds a 5-field cron string from the simplified frequency picker —
   *  the "New schedule" form's "When" row is a deliberate subset of the
   *  design sheet's full picker (daily/weekdays/hourly/weekly only, no
   *  arbitrary custom cron entry) — flagged in the PR report as a scope
   *  simplification for 4d to review live. */
  function buildCron(): string {
    const [hh, mm] = formTime.split(':');
    switch (formFrequency) {
      case 'hourly':
        return `${mm} */4 * * *`;
      case 'weekdays':
        return `${mm} ${hh} * * 1-5`;
      case 'weekly':
        return `${mm} ${hh} * * 1`;
      case 'daily':
      default:
        return `${mm} ${hh} * * *`;
    }
  }

  async function submitNewSchedule() {
    formError = null;
    if (!formBrief.trim()) {
      formError = 'A brief is required.';
      return;
    }
    if (!formAgentId) {
      formError = 'Pick an agent.';
      return;
    }
    formSubmitting = true;
    try {
      // #3134 C26: the one branch point. Edit mode calls
      // `updateScheduledJob(editingJobId, ...)` — rewrites the SAME row.
      // `cron: formRawCron ?? buildCron()` is the fidelity guarantee
      // (Ruling 3): a non-expressible cron the user never touched is
      // passed through byte-for-byte, never re-derived through
      // `buildCron()`.
      if (editingJobId !== null) {
        if (formFrequency === 'once') {
          if (!formOnceDateTime) {
            formError = 'Pick a date and time.';
            formSubmitting = false;
            return;
          }
          await api.updateScheduledJob(editingJobId, {
            brief: formBrief,
            agent: formAgentId,
            projectId: formProjectId,
            title: formName || undefined,
            runAt: formOnceDateTime,
          });
        } else {
          await api.updateScheduledJob(editingJobId, {
            brief: formBrief,
            agent: formAgentId,
            projectId: formProjectId,
            title: formName || undefined,
            cron: formRawCron ?? buildCron(),
          });
        }
        closeModal();
        await refreshJobs();
        return;
      }

      const preset = PRESETS.find((p) => p.id === selectedPresetId);
      const kind = preset?.kind;
      if (formFrequency === 'once') {
        if (!formOnceDateTime) {
          formError = 'Pick a date and time.';
          formSubmitting = false;
          return;
        }
        await api.createScheduledJob({
          brief: formBrief,
          agent: formAgentId,
          projectId: formProjectId,
          title: formName || undefined,
          runAt: formOnceDateTime,
        });
      } else {
        await api.createScheduledJob({
          brief: formBrief,
          agent: formAgentId,
          projectId: formProjectId,
          title: formName || undefined,
          cron: buildCron(),
          kind,
        });
      }
      closeModal();
      await refreshJobs();
    } catch (e) {
      formError = e instanceof Error ? e.message : String(e);
    } finally {
      formSubmitting = false;
    }
  }
</script>

<div class="jobs-page" data-testid="scheduled-panel" bind:this={pageEl}>
  <DeskPage>
  <div class="jobs-block">
  {#if loadFailed}
    <!-- #957: one fixed line, never the rejection's text. With a list already
         showing it says the list may be out of date and sits above the tabs;
         the list below stays. -->
    <div class="sp-status sp-status--error sp-load-error" data-testid="jobs-load-error">
      <span>{loaded
        ? "Pane couldn't refresh your jobs. What you see may be out of date. Try again in a moment."
        : "Pane couldn't load your jobs. Try again in a moment."}</span>
      <button class="sp-load-retry" type="button" data-testid="jobs-load-retry" onclick={() => void refreshJobs()}>Try again</button>
    </div>
  {/if}
  {#if !loaded}
    {#if !loadFailed}
      <div class="sp-status">Loading…</div>
    {/if}
  {:else if jobs.length === 0}
    <div class="emp">
      <div class="art">
        <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      </div>
      <h4>No schedules yet</h4>
      <p>Give an agent a recurring job. Each schedule writes its runs into its own session.</p>
    </div>
    <div class="qs">
      {#each PRESETS as preset (preset.id)}
        <button class="q" type="button" onclick={() => selectPreset(preset)} data-testid="preset-card-{preset.id}">
          <span class="qi">
            <svg class="ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{@html preset.icon}</svg>
          </span>
          <span class="q-body">
            <b>{preset.name}</b>
            <span>{preset.subtitle}</span>
          </span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="sp-tabs">
      <span class:on={activeTab === 'active'} onclick={() => showTab('active')} role="tab" aria-selected={activeTab === 'active'} tabindex="0" onkeydown={() => {}}>
        Active<em>{active.length}</em>
      </span>
      <span class:on={activeTab === 'done'} onclick={() => showTab('done')} role="tab" aria-selected={activeTab === 'done'} tabindex="0" onkeydown={() => {}}>
        Done<em>{done.length}</em>
      </span>
    </div>
    {#if activeTab === 'done'}
      <!--
        §3151 PR2/C24 — Done tab's own header row: "Show deleted" toggle
        (reveals cancelled rows, NOT the SessionsDrawer's unrelated
        hidden_at toggle) and "Clear done" (archives the full Done-tab
        dataset — `doneAll`, unaffected by this very toggle).
      -->
      <div class="sp-done-hdr">
        <label class="sp-show-deleted">
          <input type="checkbox" data-testid="show-deleted-toggle" checked={showDeleted} onchange={(e) => (showDeleted = (e.target as HTMLInputElement).checked)} />
          Show deleted
        </label>
        <button
          class="sp-clear-done"
          type="button"
          data-testid="clear-done-btn"
          disabled={clearingDone || doneAll.length === 0}
          onclick={handleClearDone}
        >
          {clearingDone ? 'Clearing…' : 'Clear done'}
        </button>
      </div>
      {#if clearDoneError}
        <!-- #941: a failed Clear done says so, next to the button. -->
        <div class="sp-status sp-status--error row-err" data-testid="clear-done-error">{clearDoneError}</div>
      {/if}
    {/if}
    <div class="sp-list">
      {#if activeTab === 'active'}
        {#each active as row (row.id)}
          {#if row.waiting_on_you}
            {@render doneRow(row)}
          {:else}
          {@const state = rowVisualState(row)}
          {@const jobState = rowJobState(row)}
          {@const queued = isQueued(row)}
          {@const starting = !queued && isStarting(row)}
          {@const failed = state === 'failed' && !queued && !starting}
          <div
            class="sc"
            class:arrived={arrivedJobId === row.id}
            onanimationend={(e) => onRowAnimationEnd(e, row.id)}
            aria-current={isOpenSession(row) ? 'true' : undefined}
            class:k-run={jobState === 'running'}
            class:k-miss={jobState === 'missed'}
            class:k-fail={jobState === 'failed'}
            class:k-pause={jobState === 'paused'}
            class:k-needs={waitsOnUser(state)}
            onclick={() => openRow(row)}
            role="button"
            tabindex="0"
            onkeydown={(e) => { if (e.key === 'Enter') openRow(row); }}
            data-testid="scheduled-row"
            data-job-id={row.id}
          >
            <div class="sc-main">
              <div class="sc-top">
                <span class="sc-t">{row.title}</span>
              <span class="st" class:st-run={state === 'running'} class:st-miss={state === 'missed'} class:st-pause={state === 'paused'} class:st-needs={hasOpenRequest(state) || failed} class:st-on={state === 'active' && !starting && !queued} class:st-starting={starting} class:st-queued={queued}>
                {#if queued}Queued
                {:else if starting}Starting…
                {:else if state === 'running'}Running
                {:else if state === 'missed'}Missed {row.missed_count}
                {:else if failed}Failed
                {:else if state === 'paused'}Paused
                {:else if state === 'needs_ok'}<i class="g"></i>Needs your OK
                {:else if state === 'blocked'}<i class="g"></i>Blocked
                {:else}<i class="g"></i>Active{/if}
              </span>
              </div>
              {@render meta(row)}
            </div>
            <div class="sc-r">
              <div><span class="k">Next</span>{formatNextRun(row)}</div>
              <div><span class="k">Last</span>{formatLastRun(row)}</div>
            </div>
            <div class="sc-acts">
              <span class="acts">
                {#if canRunNow(row)}{@render runNow(row, starting)}{/if}
                {@render edit(row)}
                <button
                  class="ib"
                  class:off={stoppingInFlight.has(row.id)}
                  disabled={stoppingInFlight.has(row.id)}
                  title={stoppingInFlight.has(row.id) ? 'Stopping…' : row.status === 'paused' ? 'Resume' : row.status === 'running' ? 'Stop then pause' : 'Pause'}
                  type="button"
                  data-testid="pause-resume-btn"
                  onclick={(e) => handlePauseResume(e, row)}
                >
                  {#if row.status === 'paused'}
                    <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
                  {:else}
                    <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/></svg>
                  {/if}
                </button>
                {#if state === 'blocked' || failed}{@render dismiss(row)}{/if}
                {#if confirmDeleteId === row.id}
                  <button class="ib dng" disabled={stoppingInFlight.has(row.id)} title="Confirm delete" type="button" onclick={(e) => confirmDelete(e, row)}>Yes</button>
                  <button class="ib" disabled={stoppingInFlight.has(row.id)} title="Cancel" type="button" onclick={cancelDelete}>No</button>
                {:else}
                  <button
                    class="ib dng"
                    class:off={stoppingInFlight.has(row.id)}
                    disabled={stoppingInFlight.has(row.id)}
                    title={stoppingInFlight.has(row.id) ? 'Stopping…' : row.status === 'running' ? 'Stop then delete' : 'Delete'}
                    type="button"
                    data-testid="delete-btn"
                    onclick={(e) => requestDelete(e, row)}
                  >
                    <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                  </button>
                {/if}
              </span>
              {#if state === 'needs_ok'}
                {@render review(row)}
              {:else}
                <span class="lnk">Open session</span>
              {/if}
            </div>
            {#if queued}
              <!-- #834: the same quiet row note shape the Run now error
                   uses, in the normal text colour. -->
              <div class="sp-status row-err" data-testid="queued-note">Starts when another job finishes.</div>
            {/if}
            {#if state === 'blocked'}{@render blockedNote()}{/if}
            {#if failed}{@render failureNote(row)}{/if}
            {@render actionLines(row)}
          </div>
          {/if}
        {/each}
      {:else}
        {#each done as row (row.id)}
          {@render doneRow(row)}
        {/each}
      {/if}
    </div>
  {/if}
  </div>
  </DeskPage>
</div>

{#if showModal}
  <!-- #3175 C57: .modal nested inside .scrim (was a sibling) so .scrim's
       flex-centering actually centers it — mirrors Settings.svelte's
       .modal-overlay/.modal-content nesting. stopPropagation on .modal
       keeps click-inside from bubbling into .scrim's closeModal. -->
  <div class="scrim" role="button" tabindex="-1" aria-label="Close" onclick={closeModal} onkeydown={(e) => { if (e.key === 'Escape') closeModal(); }}>
  <!-- #470 Coverage PR 5 (schedule-a-job): #486's own survey never saw this
       dialog at all -- zero `role="dialog"`/`aria-modal` hits anywhere in this
       file before this line, confirmed by direct grep. Same convention as
       NewSessionSheet.svelte's own fix (#503): marks the visible .modal
       container itself, never the .scrim backdrop above -- `_frame.ts`'s
       dialog candidate is `[role="dialog"][aria-modal="true"]`, so without
       this the schedule-a-job journey's climb would fall back to a wider
       panel boundary than the dialog it's actually captioning. Confirmed by
       grep (this PR's own audit) that nothing in src/ reads role="dialog"/
       aria-modal behaviourally anywhere -- every existing hit is either a
       component's own marking or a test asserting that same attribute is
       present (e.g. NewProviderModal.test.ts), never a focus trap, Escape
       handler, or dismissal keyed off the attribute itself. Marking only --
       no other change to this element or its behaviour. -->
  <div class="modal" data-testid="new-schedule-modal" role="dialog" aria-modal="true" aria-label={editingJobId ? 'Edit job' : 'New job'} onclick={(e) => e.stopPropagation()}>
    <div class="md-h">
      <!-- C21 (#3128, Matt's widened ruling): PR 3's own in-source comment
           above flagged this header as "deliberately untouched — not
           named by the ruling" at the time. #3128 names it explicitly —
           the ruling now widens to cover it. -->
      <h3>{editingJobId ? 'Edit job' : 'New job'}</h3>
      <button class="ib" type="button" onclick={closeModal} aria-label="Close">
        <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </div>
    <div class="md-b">
      {#if !editingJobId}
        <div>
          <div class="eyb">Start from</div>
          <div class="presets">
            {#each PRESETS as preset (preset.id)}
              <button class="pc" class:on={selectedPresetId === preset.id} type="button" onclick={() => selectPreset(preset)} data-testid="modal-preset-{preset.id}">
                <span class="qi"><svg class="ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{@html preset.icon}</svg></span>
                <b>{preset.name}</b>
                <span>{preset.subtitle}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}
      <div>
        <div class="fl">Name</div>
        <input class="inp" type="text" bind:value={formName} placeholder="Job name" />
      </div>
      <div>
        <div class="fl">Brief<em>prefilled from the preset · edit anything</em></div>
        <textarea class="inp ta" bind:value={formBrief} rows="4"></textarea>
      </div>
      <div class="g2">
        <div>
          <div class="fl">Project</div>
          <!-- #3171 PR 2 (C51/C57): the SAME generic SearchableSelect the
               AI-tab model pickers are backed by (Matt's ruling — "it has
               to be the same component the model pickers use. One fix for
               all three."). `formProjectItems` already excludes folders
               (C56's `!p.parent_id` filter, preserved above); "Home"
               stays pinned regardless of the typed query via
               `formProjectFilterItem`. #3178 (C57, third attempt):
               `sortItems` is `formProjectSortItems`, NOT the plain
               `formItemsUnsorted` the Agent field below still uses — a
               typed match now ranks ahead of an unmatched-but-pinned
               Home instead of Home always sitting first/highlighted.
               #3178 (C57, rewrite, Matt's ruling): `inline` — this field
               lives inside the New job dialog's own scrollable content
               area, not a panel with "room [that has] never failed"
               (Matt, re: the AI-tab model pickers, which stay floating).
               Five passes of fixed-position math for this exact field
               (see SearchableSelect's own `inline` doc comment) are
               replaced, not patched again: the list now renders in flow
               and the dialog's own scroll reaches the last item. -->
          <SearchableSelect
            items={formProjectItems}
            selectedId={formProjectId}
            onSelect={(id) => { formProjectId = id; }}
            getDisplayText={(id) => formItemDisplayText(formProjectItems, id)}
            filterItem={formProjectFilterItem}
            sortItems={formProjectSortItems}
            placeholder="Search projects…"
            testId="project-search"
            inline
          >
            {#snippet renderItem(item)}
              {(item as { id: string; label: string }).label}
            {/snippet}
          </SearchableSelect>
        </div>
        <div>
          <div class="fl">
            Agent
            <!-- #3151 PR1 Commit G: editing a job can never change its
                 agent — the session is permanently bound to it
                 (§36.3.3). Project stays editable (its own sibling
                 field, above, has no such gate); only Agent locks. -->
            {#if editingJobId}<em>Change agent = new job</em>{/if}
          </div>
          <!-- #3171 PR 2 (C51/C57): same shared component as Project,
               above — `disabled` preserves the existing edit-mode lock.
               #3178 (C57, rewrite, Matt's ruling): `inline`, same reason
               as Project's own above it — this field is in the same
               dialog, same scrollable content area. -->
          <SearchableSelect
            items={formAgentItems}
            selectedId={formAgentId}
            onSelect={(id) => { formAgentId = id; }}
            getDisplayText={(id) => formItemDisplayText(formAgentItems, id)}
            filterItem={formAgentFilterItem}
            sortItems={formItemsUnsorted}
            placeholder="Pick an agent"
            testId="agent-search"
            disabled={editingJobId !== null}
            inline
          >
            {#snippet renderItem(item)}
              {(item as { id: string; label: string }).label}
            {/snippet}
          </SearchableSelect>
        </div>
      </div>
      <div>
        <div class="fl">When</div>
        {#if formRawCron !== null}
          <!-- #3134 C26 Ruling 3: a stored cron `cronToFrequency`
               couldn't classify into one of the picker's 4 known
               shapes — shown verbatim instead of the frequency/time
               controls, in the identical form position. Saving without
               touching this round-trips the cron byte-for-byte (never
               passed through `buildCron()`). -->
          <div class="when">
            <input class="inp" type="text" bind:value={formRawCron} data-testid="raw-cron-input" />
          </div>
        {:else}
          <div class="when">
            <select class="inp" bind:value={formFrequency} data-testid="frequency-select">
              {#each Object.entries(FREQUENCY_LABELS) as [value, label] (value)}
                <option {value}>{label}</option>
              {/each}
            </select>
            {#if formFrequency === 'once'}
              <input class="inp" type="date" bind:value={formOnceDate} />
              <input class="inp tm" type="time" bind:value={formOnceTime} />
            {:else}
              <span class="at">at</span>
              <input class="inp tm" type="time" bind:value={formTime} />
            {/if}
          </div>
        {/if}
      </div>
      {#if formError}
        <div class="sp-status sp-status--error">{formError}</div>
      {/if}
    </div>
    <div class="md-f">
      <!-- #3134 C26: "Runs go to a NEW session" is false for an edit —
           saving reuses the job's existing session/history, the whole
           point of Edit over cancel-and-recreate.

           #3171 PR 2 (C43): Reed's correction to the issue text — this
           footer ALREADY tracked `formName` live (a `$state` referenced
           directly in markup is reactive by construction, no snapshot/
           staleness bug to fix). The actual defect was the COPY: the old
           `formName || 'this job'` substitution put the literal filler
           word "this job" inside the quotes when the field was empty,
           reading as a false claim ("...called "this job"." — the
           session will NOT literally be named that; it's auto-titled
           from the brief/schedule). Fixed by restructuring the empty
           branch into its own sentence — no quotes, no fake name —
           instead of a filler-word substitution into one template
           string. Same restructuring applied to the Edit-mode "Saves
           to" line for consistency (its own empty branch is dead code
           today — `formName` is always pre-filled from the existing job
           when editing — but shouldn't be left as the one remaining
           instance of the old pattern). -->
      {#if editingJobId}
        {#if formName}
          <span class="sum">Saves to "{formName}"'s existing session.</span>
        {:else}
          <span class="sum">Saves to the job's existing session, named after it.</span>
        {/if}
      {:else if formName}
        <span class="sum">Runs go to a new session called "{formName}".</span>
      {:else}
        <span class="sum">Runs go to a new session, named after the job.</span>
      {/if}
      <button class="btn-g" type="button" onclick={closeModal}>Cancel</button>
      <button class="btn-p" type="button" disabled={formSubmitting} onclick={submitNewSchedule}>{editingJobId ? 'Save changes' : 'Create job'}</button>
    </div>
  </div>
  </div>
{/if}

{#snippet meta(row: ScheduledJobRow)}
  {@const words = scheduleWords(row)}
  <div class="sc-m">
    <span class="proj-name">{row.project}</span>
    <span class="dt">·</span>
    <span class="agent-name">{row.agent}</span>
    {#if words}
      <span class="dt">·</span>
      <span class="sched">{words}</span>
    {/if}
  </div>
{/snippet}

<!-- #927: a job waiting on the user offers "Review" where "Open session" was. It
     opens the job's chat, where the request's card is; it answers nothing itself. -->
{#snippet review(row: ScheduledJobRow)}
  <button
    class="review"
    type="button"
    onclick={(e) => { e.stopPropagation(); openRow(row); }}
    onkeydown={(e) => e.stopPropagation()}
  >Review</button>
{/snippet}

{#snippet runNow(row: ScheduledJobRow, starting = false)}
  {@const off = row.status === 'running' || runNowInFlight.has(row.id) || starting}
  <button class="ib" class:off title="Run now" type="button" disabled={off} onclick={(e) => handleRunNow(e, row)}>
    <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>
  </button>
{/snippet}

<!-- #3134 C26: Edit, for kind IN ('once','recurring') only (heartbeat/reminder are
     unscoped), flat-disabled while running (refuse, not a wait-then-edit dance:
     same shape as the backend's own guard, deliberately NOT the same code as the
     Delete button's wait-then-act path). -->
{#snippet edit(row: ScheduledJobRow)}
  {#if row.kind === 'once' || row.kind === 'recurring'}
    <button
      class="ib"
      class:off={row.status === 'running'}
      disabled={row.status === 'running'}
      title="Edit"
      type="button"
      data-testid="edit-btn"
      onclick={(e) => { e.stopPropagation(); openEditJobModal(row); }}
    >
      <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
    </button>
  {/if}
{/snippet}

<!-- #1219: on blocked and failed jobs only. A job that needs an OK has Not now on its card. -->
{#snippet dismiss(row: ScheduledJobRow)}
  <button
    class="dismiss"
    type="button"
    data-testid="dismiss-btn"
    disabled={dismissInFlight.has(row.id)}
    onclick={(e) => handleDismiss(e, row)}
    onkeydown={(e) => e.stopPropagation()}
  >Dismiss</button>
{/snippet}

{#snippet blockedNote()}
  <div class="sp-status row-err" data-testid="blocked-note">Background jobs can't use tools labelled Deletes. Open the session to see which tool and change its label.</div>
{/snippet}

<!-- #1219: why a failed row failed, from the backend's code, never its text. -->
{#snippet failureNote(row: ScheduledJobRow)}
  <div class="sp-status row-err" data-testid="failure-note">{failureLine(row.failure ?? '')}</div>
{/snippet}

<!-- #941, C31 (#3128): a failed Pause, Resume, Delete, Dismiss, or Run now says so
     on its row, in one of the fixed lines. -->
{#snippet actionLines(row: ScheduledJobRow)}
  {#if rowActionError.has(row.id)}
    <div class="sp-status sp-status--error row-err" data-testid="row-action-error" data-job-id={row.id}>{rowActionError.get(row.id)}</div>
  {/if}
  {#if runNowError.has(row.id)}
    <div class="sp-status sp-status--error row-err" data-testid="run-now-error" data-job-id={row.id}>{runNowError.get(row.id)}</div>
  {/if}
{/snippet}

<!--
  #939: a Done-style row (Completed, Failed, Stopped, Deleted, or the
  "Needs your OK", "Blocked", or amber "Failed" pill) with its Open session link and the one
  hard Delete. The Done tab draws every row with it, and so does the Active
  tab for a finished job waiting on the user (`waiting_on_you`). A waiting row
  also has Edit, and a blocked or failed one Run now and Dismiss (#1216, #1219); a job
  that needs an OK has no Run now, because it would only be refused again.
-->
{#snippet doneRow(row: ScheduledJobRow)}
          {@const doneState = rowVisualState(row)}
          {@const asks = waitsOnUser(doneState)}
          {@const failed = doneState === 'failed'}
          {@const clearable = row.waiting_on_you === true && (doneState === 'blocked' || failed)}
          <div class="sc done" class:arrived={arrivedJobId === row.id} onanimationend={(e) => onRowAnimationEnd(e, row.id)} aria-current={isOpenSession(row) ? 'true' : undefined} onclick={() => openRow(row)} role="button" tabindex="0" onkeydown={(e) => { if (e.key === 'Enter') openRow(row); }} data-testid="scheduled-row" data-job-id={row.id}>
            <div class="sc-main">
              <div class="sc-top">
                <span class="sc-t">{row.title}</span>
              <span class="st" class:st-needs={asks} class:st-done={row.status === 'done' && !asks} class:st-fail={(row.status === 'failed' || row.status === 'stopped') && !asks} class:st-del={row.status === 'cancelled' && !asks}>
                {#if doneState === 'needs_ok'}<i class="g"></i>Needs your OK
                {:else if doneState === 'blocked'}<i class="g"></i>Blocked
                {:else if row.status === 'done'}Completed
                {:else if row.status === 'failed'}Failed
                {:else if row.status === 'stopped'}Stopped
                {:else}Deleted{/if}
              </span>
              </div>
              {@render meta(row)}
            </div>
            <!--
              C11 (#3120 PR 2, Matt's ruling) is SUPERSEDED here, for Done
              cards only, by §3151 PR2/C24 (Matt's later ruling, #3151's
              own acceptance text: "delete removes the session"): a
              single Delete action is back, but it is NOT the deleted
              `kind='once' && (done||failed)` branch C11 removed — that
              one called `execute_cancel_job` (soft, status='cancelled').
              This one calls `api.deleteArchivedJob` (HARD delete: job
              row + its own session), offered on EVERY Done row
              regardless of `kind`, via `confirmDeleteDoneId`/
              `requestDeleteDone`/`confirmDeleteDoneRow` — deliberately
              separate state from the Active tab's own
              `confirmDeleteId`/`requestDelete`/`confirmDelete` so the
              two guards (soft-cancel vs. hard-delete) can never be
              conflated by sharing a variable.
            -->
            <div class="sc-r">
              <div><span class="k">Ended</span>{formatLastRun(row)}</div>
            </div>
            <div class="sc-acts">
              <span class="acts">
                {#if clearable}{@render runNow(row)}{/if}
                {#if row.waiting_on_you}{@render edit(row)}{/if}
                {#if clearable}{@render dismiss(row)}{/if}
                {#if confirmDeleteDoneId === row.id}
                  <button class="ib dng" title="Confirm delete" type="button" onclick={(e) => confirmDeleteDoneRow(e, row)}>Yes</button>
                  <button class="ib" title="Cancel" type="button" onclick={cancelDeleteDone}>No</button>
                {:else}
                  <button
                    class="ib dng"
                    title="Delete (removes job and session)"
                    type="button"
                    data-testid="delete-btn"
                    onclick={(e) => requestDeleteDone(e, row)}
                  >
                    <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                  </button>
                {/if}
              </span>
              {#if doneState === 'needs_ok'}
                {@render review(row)}
              {:else}
                <span class="lnk">Open session</span>
              {/if}
            </div>
            {#if clearable && !failed}{@render blockedNote()}{/if}
            {#if failed}{@render failureNote(row)}{/if}
            {@render actionLines(row)}
            {#if deleteDoneError.has(row.id)}
              <!-- #936: a failed delete says so, in one of two fixed lines. -->
              <div class="sp-status sp-status--error row-err" data-testid="delete-done-error" data-job-id={row.id}>{deleteDoneError.get(row.id)}</div>
            {/if}
          </div>
{/snippet}

<style>
  /* #927 (frame L), #1221: `DeskPage` sizes the column, which scrolls with the
     Desk's body. The New job window is outside this page, so its containing
     block stays the Desk frame, band and all. */
  .jobs-block {
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--jobs-gap-sm);
  }

  .sp-status {
    padding: var(--jobs-gap) 0;
    font-size: var(--jobs-font-meta);
    color: var(--fg-3);
  }
  .sp-status--error { color: var(--status-danger); }
  /* The page's state lines and its rows' own lines. The New job window keeps its size above. */
  .jobs-page .sp-status { font-size: var(--page-text-lead); }
  .jobs-page .row-err { font-size: var(--page-text-meta); }
  .sp-load-error { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .sp-load-retry {
    background: none;
    border: 1px solid currentColor;
    border-radius: 6px;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 2px 8px;
  }

  .sp-tabs {
    display: flex;
    gap: var(--jobs-row-gap);
    border-bottom: 1px solid var(--border-faint);
  }
  .sp-tabs span {
    display: inline-flex;
    align-items: center;
    gap: var(--jobs-gap-sm);
    min-height: var(--jobs-tab-height);
    font-size: var(--page-text-title);
    font-weight: 500;
    color: var(--fg-3);
    border-bottom: var(--jobs-tab-line) solid transparent;
    margin-bottom: -1px;
    cursor: pointer;
  }
  .sp-tabs span.on { color: var(--fg-1); border-bottom-color: var(--accent); }
  .sp-tabs em { font-style: normal; font-size: 11px; color: var(--fg-4); font-variant-numeric: tabular-nums; }

  /* §3151 PR2/C24 — Done tab's own header row (toggle + Clear done). */
  .sp-done-hdr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--jobs-gap);
    padding: var(--jobs-gap-sm) 0;
  }
  .sp-show-deleted {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--page-text-meta);
    color: var(--fg-3);
    cursor: pointer;
  }
  .sp-clear-done {
    font-size: var(--page-text-meta);
    color: var(--fg-3);
    background: var(--surface-2);
    border: 1px solid var(--border-faint);
    border-radius: 6px;
    padding: 4px 10px;
    cursor: pointer;
  }
  .sp-clear-done:hover:not(:disabled) { background: var(--surface-3); color: var(--fg-1); }
  .sp-clear-done:disabled { opacity: 0.5; cursor: default; }

  .sp-list {
    display: flex;
    flex-direction: column;
  }

  /* #927: every row is two tiers: name and status, then project, agent, and
     schedule; below them Next and Last, and the buttons. At the Desk's narrowest
     the buttons take a line of their own, on every row alike.
     The status stripes of §36.3.8 stay: teal running, amber missed and failed (#1219);
     paused rows dim. */
  .sc {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--jobs-row-gap);
    row-gap: var(--jobs-gap);
    /* #1242: no side padding, so a row's title starts on the column's edge. */
    padding: var(--jobs-row-pad-y) 0;
    border-bottom: 1px solid var(--border-faint);
    cursor: pointer;
  }
  .sc:hover { background: var(--surface-1); }
  /* The status stripe, in the page's side room, as on Trash. */
  .sc.k-run::before,
  .sc.k-miss::before,
  .sc.k-fail::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    right: calc(100% + var(--page-stripe-gap));
    width: var(--page-stripe);
  }
  .sc.k-run::before { background: var(--accent); }
  .sc.k-miss::before, .sc.k-fail::before { background: var(--status-warning); }
  .sc.k-pause { opacity: var(--jobs-paused-opacity); }
  /* #1217: the row the page has just moved to fades from a light tint to its
     own background, once. No fill or outline stays. */
  @media (prefers-reduced-motion: no-preference) {
    .sc.arrived { animation: jobs-row-arrive var(--jobs-row-arrive-time) ease-out; }
  }
  @keyframes jobs-row-arrive {
    from { background-color: var(--jobs-row-arrive); }
  }

  .sc-main {
    flex: 1 1 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--jobs-gap-sm);
  }
  .sc-top { display: flex; align-items: baseline; gap: var(--jobs-gap); }
  .sc-t {
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: var(--page-text-name);
    font-weight: 600;
    color: var(--fg-1);
  }

  .st {
    display: inline-flex;
    align-items: center;
    gap: var(--jobs-gap-sm);
    font-size: var(--jobs-font-pill);
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    padding: var(--jobs-pill-pad);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    color: var(--fg-3);
    white-space: nowrap;
    flex: none;
  }
  .st i.g { width: var(--jobs-dot); height: var(--jobs-dot); border-radius: 50%; display: inline-block; }
  .st-run { color: var(--accent); }
  .st-on i.g { background: var(--status-success); }
  .st-starting { color: var(--status-warning); }
  .st-queued { color: var(--status-warning); }
  .st-miss { color: var(--status-warning); }
  .st-needs { color: var(--status-warning); }
  .st-needs i.g { background: var(--status-warning); }
  .st-fail { color: var(--status-danger); }
  .st-done { color: var(--status-success); }
  .st-del { color: var(--fg-4); }

  .sc-m {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--jobs-gap-sm);
    font-size: var(--page-text-meta);
    color: var(--fg-3);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .sc-m .dt { color: var(--fg-4); }

  .acts {
    display: flex; gap: var(--jobs-gap-xs);
  }
  .acts .ib {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: transparent;
    border: 1px solid var(--border-faint);
    color: var(--fg-3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .acts .ib:hover { background: var(--surface-3); color: var(--fg-1); }
  .acts .ib.off { opacity: 0.35; cursor: default; }
  .acts .ib.dng:hover { color: var(--status-danger); }
  .acts .ib .ic { width: 12px; height: 12px; }

  .sc-r {
    display: flex;
    gap: var(--jobs-row-gap);
    flex: 1 1 var(--jobs-row-times-min);
    font-size: var(--page-text-meta);
    color: var(--fg-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sc-r .k {
    display: block;
    font-size: var(--jobs-font-pill);
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--fg-4);
    margin-bottom: var(--jobs-gap-xs);
  }
  /* As tall as Review, so a row with "Open session" is no shorter. */
  .sc-acts { display: flex; align-items: center; gap: var(--jobs-gap); flex: none; margin-left: auto; min-height: var(--desk-control-h); }
  .lnk { font-size: var(--page-text-meta); font-weight: 500; color: var(--accent); white-space: nowrap; }
  .review, .dismiss {
    height: var(--desk-control-h);
    padding: 0 var(--desk-btn-pad-x);
    border-radius: var(--radius-md);
    border: 1px solid var(--status-warning);
    background: transparent;
    color: var(--status-warning);
    font: inherit;
    font-size: var(--page-text-meta);
    font-weight: 500;
    cursor: pointer;
  }
  /* #1219: quieter than Review, and as tall as the icon buttons it sits between. */
  .dismiss { height: 24px; padding: 0 var(--jobs-gap); border-color: var(--border); color: var(--fg-2); }
  .dismiss:hover:not(:disabled) { background: var(--surface-3); color: var(--fg-1); }
  .dismiss:disabled { opacity: 0.5; cursor: default; }
  .row-err { flex-basis: 100%; padding: 0; }

  /* empty state + preset quick-cards */
  .emp { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 32px 18px 14px; flex-shrink: 0; }
  .emp .art {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: radial-gradient(circle at 50% 42%, rgba(0, 228, 228, 0.12), transparent 68%);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--fg-4);
    margin-bottom: 12px;
  }
  .emp .art .ic { width: 22px; height: 22px; }
  .emp h4 { margin: 0 0 6px; font-size: var(--page-text-lead); font-weight: 600; color: var(--fg-1); }
  .emp p { margin: 0; font-size: var(--page-text-meta); line-height: 1.5; color: var(--fg-3); max-width: 260px; }

  .qs { display: flex; flex-direction: column; gap: 8px; padding: 6px 0; overflow-y: auto; }
  .q {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--surface-1);
    border: 1px solid var(--border-faint);
    border-radius: 8px;
    padding: 11px 12px;
    cursor: pointer;
    text-align: left;
    width: 100%;
  }
  .q:hover { border-color: rgba(0, 228, 228, 0.4); background: var(--surface-2); }
  .q .qi {
    /* #477: was background var(--accent-soft)/color var(--accent) — a
       leftover from when this held only a decorative placeholder dot.
       Now it renders a real preset icon; Matt's ruling is "no colour",
       "the muted colour the tiles already use" — matching .pc .qi's
       unselected-state muted treatment below instead. */
    width: 30px;
    height: 30px;
    border-radius: 7px;
    background: var(--surface-3);
    color: var(--fg-3);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .q-body { display: flex; flex-direction: column; }
  .q b { font-size: var(--page-text-title); font-weight: 600; color: var(--fg-1); }
  .q span { font-size: var(--page-text-meta); color: var(--fg-3); margin-top: 1px; }

  /* modal */
  /* #3175 C57: flex-centering instead of transform: translate(-50%, -50%) —
     a transformed ancestor becomes the containing block for position:fixed
     descendants, which broke SearchableSelect's viewport-relative dropdown
     positioning for the Project/Agent pickers. Mirrors Settings.svelte's
     .modal-overlay/.modal-content pattern, which never had this problem. */
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--jobs-dialog-dim);
    z-index: var(--jobs-dialog-z);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--jobs-gap);
  }
  .modal {
    width: min(var(--jobs-dialog-width), 100%);
    max-height: 100%;
    min-width: 0;
    overflow-y: auto;
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--desk-frame-radius);
    box-shadow: var(--shadow-pop);
    display: flex;
    flex-direction: column;
  }
  .md-h, .md-b, .md-f { flex-shrink: 0; }
  .md-h {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 18px 20px 14px 24px;
    border-bottom: 1px solid var(--border-faint);
  }
  .md-h h3 { font-size: 16px; margin: 0; flex: 1; color: var(--fg-1); }
  .md-h .ib { background: transparent; border: none; color: var(--fg-3); cursor: pointer; }
  .md-h .ib .ic { width: var(--jobs-close-icon); height: var(--jobs-close-icon); }
  .md-b { padding: 18px 24px 6px; display: flex; flex-direction: column; gap: 16px; }
  .md-f {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 20px 16px 24px;
    border-top: 1px solid var(--border-faint);
    margin-top: 8px;
    flex-wrap: wrap;
  }
  .md-f .sum { flex: 1 1 var(--jobs-row-main-min); font-size: 12px; color: var(--fg-3); }

  .presets { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jobs-gap); margin-top: var(--jobs-gap); }
  .pc {
    background: var(--surface-2);
    border: 1px solid var(--border-faint);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 92px;
    cursor: pointer;
    text-align: left;
  }
  .pc .qi { width: 26px; height: 26px; border-radius: 7px; background: var(--surface-3); color: var(--fg-3); display: flex; align-items: center; justify-content: center; }
  .pc b { font-size: 13px; color: var(--fg-1); font-weight: 600; }
  .pc span { font-size: 11px; color: var(--fg-3); line-height: 1.4; }
  .pc.on { border-color: var(--accent); background: rgba(0, 228, 228, 0.06); box-shadow: 0 0 0 3px var(--accent-soft); }
  .pc.on .qi { background: var(--accent-soft); color: var(--accent); }

  .fl { font-size: 12.5px; font-weight: 500; color: var(--fg-1); margin-bottom: 6px; display: flex; align-items: baseline; gap: 8px; }
  .fl em { font-style: normal; font-weight: 400; font-size: 11.5px; color: var(--fg-4); }

  .inp {
    width: 100%;
    background: var(--surface-0, #0e0e12);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 12px;
    font-size: 13.5px;
    line-height: 1.4;
    color: var(--fg-1);
    font-family: inherit;
    box-sizing: border-box;
  }
  /* C12 (#3120 PR 3, dropdown height half): the 4 <select>s (Project,
     Agent, Frequency, Time) relied on the browser's own default
     line-height at 13.5px, which rendered noticeably cramped/short on
     some platforms. An explicit min-height (comfortably above the glyph
     box at this font-size/padding) fixes every <select> and <input> this
     class touches in one place; the textarea variant below keeps its own
     taller rows-driven height unaffected. */
  .inp:not(.ta) { min-height: 38px; }
  .inp.ta { line-height: 1.55; resize: vertical; }
  /* C12 (#3128): root cause of the still-cramped dropdowns — the 3
     <select class="inp">s (Project, Agent, Frequency) had no
     appearance: none, so WKWebView's native select chrome ignored
     min-height above for the select's own box. Every other styled
     <select> in this codebase already sets this before any
     padding/sizing (Settings.svelte's .select-input, Editor.svelte,
     ChatPanel.svelte) — §8a sibling-parity check (git log -S'appearance'
     on this file) confirmed this was a plain omission, never a
     deliberate removal. Same custom-arrow pattern as Settings.svelte's
     .select-input, sized for this panel's existing 9px/12px padding.
     #927: the arrow is SearchableSelect's chevron, as Project and Agent draw it. */
  select.inp {
    appearance: none;
    -webkit-appearance: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none'%3E%3Cpath d='M1 1L6 6L11 1' stroke='rgba(255,255,255,0.4)' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right var(--jobs-select-arrow-inset) center;
    padding-right: var(--jobs-select-pad-right);
    cursor: pointer;
  }
  .g2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .when { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .when .inp { width: auto; }
  .when select.inp { width: var(--jobs-frequency-width); max-width: 100%; }
  /* C29 (#3128, dark-calendar half): the Once picker's native
     date/time popups rendered in the browser's LIGHT theme by
     default, clashing with this panel's dark UI — §8a sibling-parity
     check (git log -S'color-scheme' on this file) confirmed this was a
     plain omission, same pattern as Editor.svelte's .pill-date-picker and
     TaskMetadataHeader.svelte's input[type="date"]. The "seconds"/time-
     field half of C29 is explicitly NOT this — see Matt's correction, a
     separate backend commit fixing parse_run_at_local. */
  .when input[type="date"],
  .when input[type="time"] {
    color-scheme: dark;
  }
  .at { font-size: 12.5px; color: var(--fg-3); }

  .btn-p {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 15px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--fg-on-accent);
    font-size: 13px;
    font-weight: 600;
    border: 0;
    white-space: nowrap;
    cursor: pointer;
  }
  .btn-p:disabled { opacity: 0.5; cursor: default; }
  .btn-g {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 14px;
    border-radius: 8px;
    background: transparent;
    color: var(--fg-3);
    font-size: 13px;
    font-weight: 500;
    border: 1px solid var(--border);
    white-space: nowrap;
    cursor: pointer;
  }
</style>
