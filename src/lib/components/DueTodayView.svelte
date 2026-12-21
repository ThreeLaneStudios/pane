<script lang="ts">
  /**
   * DueTodayView.svelte: #923 (Part of #799), spec `docs/spec/home-views.md` §42.6.
   *
   * The Desk page the agent opens for "What is due today?". It lists every task and every
   * task-list item due on one day, from every project, and lets you tick them. The band
   * above it (DeskHeader) is empty on this page: the heading and the day are in the page.
   *
   * The composed block (§42.6): one centred column, at most `--due-block-max-width` wide,
   * with no card of its own, holding the heading, the day in words, the summary line, and
   * the groups. Two flex spacers place it: one third of the free space is above it (capped
   * by a token), it rises as it grows, and then the frame's body scrolls. CSS only.
   * The heading says "Due today" only when the day is today (`dueTitle`); the clock is
   * read when the day changes and at each read, never by a timer.
   *
   * It reads the day from `$canvasState.context.date` (YYYY-MM-DD, set by the agent's action;
   * never today by default, and it does not roll at midnight), asks `get_due_today_items`, and
   * draws Tasks, Task-list items, and Done. Done is A to Z across both kinds
   * (`dueTodayGroups.ts`). Ticking uses the same two commands the Due Today block uses, so it
   * is the same item done everywhere: a task through `update_note`, a task-list item through
   * `update_subtask`. A tick patches the row in place; a failed tick leaves the row as it was
   * and says so.
   *
   * Live: a `note`, `project`, or `category` event asks again (one query at a time; an event
   * during a load queues exactly one more; the latest result wins; an answer for another day
   * is dropped). The page's own tick does not ask again for its own event. `update_subtask`
   * emits no event, so a task-list item changed on another device shows on the next event or
   * when the page is opened again.
   *
   * No motion of its own (the frame's arrival is the page's), no scroll box of its own (the
   * frame's body scrolls), and every number is a `--due-*` token in `app.css`.
   */
  import { onMount, onDestroy, tick as svelteTick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { canvasState } from '$lib/stores/canvas';
  import { navigateTo } from '$lib/services/navigation';
  import { requestSubtaskHighlight, clearSubtaskHighlight } from '$lib/stores/pendingSubtaskHighlight';
  import { ENTITY_NOTE, ENTITY_PROJECT, ENTITY_CATEGORY, REASON_EDITED, subscribeDataChanged } from '$lib/refreshEvent';
  import { titleWhenCut } from '$lib/utils/titleWhenCut';
  import {
    groupDueRows,
    summaryLine,
    isDueDate,
    emptyDayLine,
    dueDatePill,
    dueDateLabel,
    dueTitle,
    type DueRow,
  } from '$lib/utils/dueTodayGroups';

  let date = $derived($canvasState.context.date);
  let dateOk = $derived(isDueDate(date));
  // The clock, taken when the day changes and at each read.
  let now = $state(new Date());
  let title = $derived(dueTitle(date ?? '', now));

  let rows: DueRow[] = $state([]);
  let loaded = $state(false);
  let loadError: string | null = $state(null);
  let notice: string | null = $state(null);
  // Row ids with a tick in flight. A row in here has its checkbox disabled and ignores another tick.
  let ticking: Record<string, true> = $state({});

  let groups = $derived(groupDueRows(rows));

  // ── Loading: one query at a time ─────────────────────────────────────────

  let queryInFlight = false;
  let queryQueued = false;
  // Successful ticks so far. A read that began before one has old rows.
  let ticksDone = 0;

  function messageOf(e: unknown): string {
    if (typeof e === 'string') return e;
    if (e && typeof (e as { message?: unknown }).message === 'string') return (e as { message: string }).message;
    return 'Could not read what is due.';
  }

  /**
   * Reads the rows for the day on the Desk. A call while a read is running queues one more
   * (however many arrive), so the last change is never missed and the reads never overlap.
   */
  async function load() {
    now = new Date();
    if (queryInFlight) {
      queryQueued = true;
      return;
    }
    queryInFlight = true;
    try {
      do {
        queryQueued = false;
        now = new Date();
        const forDate = date;
        const ticksAtStart = ticksDone;
        // A tick landed while this read ran: throw the answer away and read again.
        const overtaken = () => {
          if (ticksDone === ticksAtStart) return false;
          queryQueued = true;
          return true;
        };
        if (!isDueDate(forDate)) {
          rows = [];
          loadError = 'Due today needs a date.';
          loaded = true;
          continue;
        }
        try {
          const result = await invoke<DueRow[]>('get_due_today_items', { date: forDate });
          // The day changed while this ran: the answer is for another page. The change asked again.
          if (forDate !== date) continue;
          if (overtaken()) continue;
          rows = result;
          loadError = null;
        } catch (e) {
          console.error('[DUE-TODAY] Could not read what is due:', e);
          if (overtaken()) continue;
          if (forDate === date) loadError = messageOf(e);
        }
        if (forDate === date) loaded = true;
      } while (queryQueued);
    } finally {
      queryInFlight = false;
    }
  }

  // The day on the Desk changed (or it opened): read again.
  $effect(() => {
    void date;
    void load();
  });

  let unlisten: ReturnType<typeof subscribeDataChanged> | null = null;
  onMount(() => {
    unlisten = subscribeDataChanged((payload) => {
      const relevant =
        payload.entity_type === ENTITY_NOTE || payload.entity_type === ENTITY_PROJECT || payload.entity_type === ENTITY_CATEGORY;
      if (!relevant) return;
      // The echo of this page's own tick on a task: the row is already patched.
      if (payload.entity_type === ENTITY_NOTE && payload.reason === REASON_EDITED && ticking[payload.entity_id]) return;
      void load();
    });
  });
  onDestroy(() => {
    unlisten?.then((fn) => fn());
  });

  // ── Ticking ──────────────────────────────────────────────────────────────

  function focusBox(id: string) {
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-due-today] [data-item-id]')).find((r) => r.dataset.itemId === id);
    el?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
  }

  async function toggle(row: DueRow, event: Event) {
    // The box shows the row's state, never its own: a failed call must not leave it ticked.
    (event.currentTarget as HTMLInputElement).checked = row.done;
    if (ticking[row.id]) return;
    ticking[row.id] = true;
    notice = null;
    const done = !row.done;
    try {
      if (row.kind === 'task') {
        await invoke('update_note', { request: { note_id: row.id, status: done ? 'done' : 'todo' } });
      } else {
        await invoke('update_subtask', { id: row.id, done, text: null, due_date: null, sort_order: null });
      }
      ticksDone++;
      rows = rows.map((r) => (r.id === row.id ? { ...r, done } : r));
    } catch (e) {
      console.error('[DUE-TODAY] Could not update the item:', row.id, e);
      notice = 'Could not update that item.';
    } finally {
      delete ticking[row.id];
      // The row moved to another group (a new element), so the focus goes to the same item's box.
      await svelteTick();
      focusBox(row.id);
    }
  }

  // ── Opening a title: the Due Today block's own hand-off ──────────────────

  function open(row: DueRow) {
    notice = null;
    if (row.kind === 'subtask') requestSubtaskHighlight(row.note_id, row.id);
    navigateTo({ view: 'note_editor', noteId: row.note_id }).catch((e) => {
      console.error('[DUE-TODAY] Could not open the note:', row.note_id, e);
      if (row.kind === 'subtask') clearSubtaskHighlight();
      notice = 'Could not open that note.';
    });
  }
</script>

<div class="due" data-due-today data-testid="due-today-view">
  <div class="due__space due__space--top" aria-hidden="true"></div>
  <div class="due__block" data-testid="due-today-block">
    <div class="due__head">
      <h2 class="due__page-title" data-testid="due-today-title">{title}</h2>
      <p class="due__date">{dueDateLabel(date)}</p>
    </div>

    <p class="due__summary" data-testid="due-today-summary" role="status" aria-live="polite">{loaded && !loadError ? summaryLine(rows) : ''}</p>

    {#if notice}
      <p class="due__notice" data-testid="due-today-notice" role="alert">{notice}</p>
    {/if}

    {#if loadError}
      <p class="due__state due__state--error" data-testid="due-today-error" role="alert">{loadError}</p>
    {:else if !loaded}
      <p class="due__state" data-testid="due-today-loading">Loading...</p>
    {:else if rows.length === 0 && dateOk}
      <p class="due__state" data-testid="due-today-empty">{emptyDayLine(date as string)}</p>
    {:else}
      {#each groups as g (g.key)}
        <section class="due__group" data-group={g.key}>
          <h3 class="due__heading" id="due-today-{g.key}">{g.heading} <span class="due__count">{g.rows.length}</span></h3>
          <ul class="due__list" aria-labelledby="due-today-{g.key}">
            {#each g.rows as r (r.id)}
              <li class="due__row" data-item-id={r.id} data-kind={r.kind}>
                <input
                  class="due__check"
                  type="checkbox"
                  checked={r.done}
                  disabled={!!ticking[r.id]}
                  aria-label={r.done ? `Mark "${r.title}" not done` : `Mark "${r.title}" done`}
                  onchange={(e) => toggle(r, e)}
                />
                <span class="due__main">
                  <button type="button" class="due__title" class:due__title--done={r.done} use:titleWhenCut={r.title} onclick={() => open(r)}>{r.title}</button>
                  {#if r.kind === 'subtask' && r.parent_note_title}
                    <span class="due__note" use:titleWhenCut={r.parent_note_title}>{r.parent_note_title}</span>
                  {/if}
                </span>
                <span class="due__project">
                  <span
                    class="due__dot"
                    class:due__dot--none={!r.category_color}
                    style:background-color={r.category_color ?? undefined}
                    aria-hidden="true"
                  ></span>
                  <span class="due__project-name" use:titleWhenCut={r.project_name ?? 'No project'}>{r.project_name ?? 'No project'}</span>
                </span>
                <span class="due__pill">{dueDatePill(date as string)}</span>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    {/if}
  </div>
  <div class="due__space due__space--bottom" aria-hidden="true"></div>
</div>

<style>
  .due {
    min-width: 0;
    min-height: 100%;
    display: flex;
    flex-direction: column;
    color: var(--fg-1);
    font-family: var(--font-sans);
  }

  /* The free space: a third above the block (capped), the rest below. Both close as it grows. */
  .due__space--top {
    flex: var(--due-block-top-grow) 1 0;
    max-height: var(--due-block-top-max);
  }

  .due__space--bottom {
    flex: var(--due-block-bottom-grow) 1 0;
  }

  .due__block {
    box-sizing: border-box;
    flex: none;
    width: 100%;
    max-width: var(--due-block-max-width);
    min-width: 0;
    margin-inline: auto;
    padding: var(--due-pad-y) var(--due-pad-x);
    display: flex;
    flex-direction: column;
    gap: var(--due-group-gap);
  }

  .due__page-title {
    margin: 0;
    font-size: var(--due-font-heading);
    font-weight: 600;
    line-height: var(--due-line-height);
    color: var(--fg-1);
  }

  .due__date {
    margin: 0;
    font-size: var(--due-font-date);
    line-height: var(--due-line-height);
    color: var(--fg-3);
  }

  .due__summary {
    margin: 0;
    font-size: var(--due-font-summary);
    line-height: var(--due-line-height);
    color: var(--fg-2);
  }

  /* An empty summary (while loading) keeps its line so nothing moves when the count arrives. */
  .due__summary:empty::before {
    content: '\00a0';
  }

  .due__notice,
  .due__state {
    margin: 0;
    font-size: var(--due-font-summary);
    line-height: var(--due-line-height);
    color: var(--fg-2);
  }

  .due__notice,
  .due__state--error {
    color: var(--status-danger);
  }

  .due__group {
    min-width: 0;
  }

  .due__heading {
    margin: 0 0 var(--due-head-gap);
    display: flex;
    align-items: baseline;
    gap: var(--due-head-gap);
    font-size: var(--due-font-meta);
    font-weight: 600;
    line-height: var(--due-line-height);
    color: var(--fg-2);
  }

  .due__count {
    font-weight: 400;
    color: var(--fg-3);
  }

  .due__list {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .due__row {
    display: flex;
    align-items: center;
    gap: var(--due-gap);
    min-width: 0;
    padding: var(--due-row-pad-y) 0;
    border-bottom: 1px solid var(--border-faint);
  }

  .due__check {
    flex: none;
    width: var(--due-check-size);
    height: var(--due-check-size);
    margin: 0;
    accent-color: var(--accent);
    cursor: pointer;
  }

  .due__check:disabled {
    cursor: default;
  }

  .due__main {
    flex: 1 1 var(--due-title-min-width);
    min-width: var(--due-title-min-width);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .due__title {
    display: block;
    max-width: 100%;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
    background: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
    font: inherit;
    font-size: var(--due-font-title);
    line-height: var(--due-line-height);
    color: var(--fg-1);
    cursor: pointer;
  }

  .due__title:hover {
    color: var(--accent);
  }

  .due__title--done {
    color: var(--fg-3);
    text-decoration: line-through;
  }

  .due__note {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--due-font-meta);
    line-height: var(--due-line-height);
    color: var(--fg-3);
  }

  .due__project {
    flex: 0 1 var(--due-project-max-width);
    min-width: var(--due-project-min-width);
    display: flex;
    align-items: center;
    gap: var(--due-dot-gap);
    font-size: var(--due-font-meta);
    line-height: var(--due-line-height);
    color: var(--fg-2);
  }

  .due__project-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .due__dot {
    flex: none;
    width: var(--due-dot-size);
    height: var(--due-dot-size);
    border-radius: 50%;
  }

  /* No category color: the grey of the band's own no-category dot. */
  .due__dot--none {
    background: var(--fg-4);
  }

  .due__pill {
    flex: none;
    padding: var(--due-pill-pad-y) var(--due-pill-pad-x);
    border: 1px solid var(--border);
    border-radius: var(--due-pill-radius);
    font-size: var(--due-font-meta);
    line-height: var(--due-line-height);
    color: var(--fg-2);
    white-space: nowrap;
  }
</style>
