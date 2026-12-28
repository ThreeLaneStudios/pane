<script lang="ts">
  /**
   * GettingStarted.svelte: #1303 (Part of #1182), spec `docs/spec/onboarding.md` §6.8.
   *
   * The Desk page that lists the Pane Help lessons and how far the tour is. The title and every
   * word of a lesson come from the state (`stores/helpTour.ts`); the title and "Lesson N of M"
   * are in the Desk's header band, which the page hands them through `deskActions`. A done row and
   * the current one are buttons that scroll the chat to the lesson; the current one also opens the
   * lesson's screen (#1330). One `DeskPage` column, so its sizes are the `--page-*` tokens, and no ground of
   * its own.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { HelpTourLesson } from '$lib/api';
  import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
  import { registerDeskActions, unregisterDeskActions } from '$lib/stores/deskActions';
  import { openLessonDesk, showLesson } from '$lib/services/showLesson';
  import DeskPage from './DeskPage.svelte';

  let tour = $derived($helpTour.tour);
  let error = $derived($helpTour.error);
  let lessons = $derived(tour?.lessons ?? []);
  let doneCount = $derived(lessons.filter((lesson) => lesson.done).length);
  let title = $derived(tour?.list_title);
  let note = $derived.by(() => {
    if (!tour || error) return undefined;
    if (tour.status !== 'done') return `Lesson ${tour.lesson_number} of ${tour.lesson_count}`;
    // An agent that cannot follow every lesson has a shorter list: then no count is named.
    return lessons.length < tour.lesson_count ? 'All lessons done' : `All ${tour.lesson_count} lessons done`;
  });

  let openError = $state<string | null>(null);
  async function show(lesson: HelpTourLesson) {
    if (!tour) return;
    const read = tour;
    openError = null;
    try {
      await showLesson(read, lesson.id);
      // "You are here" also brings the lesson's screen back. A finished row leaves the list.
      if (lesson.current) await openLessonDesk(read);
    } catch (e) {
      console.error('[HELP-TOUR] Could not show the lesson:', e);
      openError = e instanceof Error ? e.message : String(e);
    }
  }

  const deskOwner = {};
  registerDeskActions(deskOwner, {
    get pageTitle() {
      return title;
    },
    get pageNote() {
      return note;
    },
  });

  onMount(() => {
    void refreshHelpTour();
  });
  onDestroy(() => unregisterDeskActions(deskOwner));
</script>

<div class="gs">
  <DeskPage>
    {#if error}
      <p class="gs__state" data-testid="help-error" role="alert">{error}</p>
    {:else if tour}
      <div
        class="gs__progress"
        data-testid="help-progress"
        role="progressbar"
        aria-label="{doneCount} of {lessons.length} lessons done"
        aria-valuemin="0"
        aria-valuemax={lessons.length}
        aria-valuenow={doneCount}
      >
        <div class="gs__progress-fill" style:width="{lessons.length ? (doneCount / lessons.length) * 100 : 0}%"></div>
      </div>
      {#if openError}
        <p class="gs__state gs__state--open" data-testid="help-open-error" role="alert">{openError}</p>
      {/if}
      <ol class="gs__list" data-testid="help-lessons">
        {#each lessons as lesson (lesson.id)}
          <li
            class="gs__row"
            class:gs__row--current={lesson.current}
            class:gs__row--done={lesson.done}
            data-testid="help-lesson"
            value={lesson.number}
            aria-current={lesson.current ? 'step' : undefined}
          >
            {#if tour.session_id && (lesson.done || lesson.current)}
              <button
                type="button"
                class="gs__open"
                aria-label="Show lesson {lesson.number}, {lesson.title}, {lesson.done ? 'Done' : 'You are here'}"
                onclick={() => show(lesson)}
              ></button>
            {/if}
            <span class="gs__mark" data-testid="help-lesson-mark" aria-hidden="true">
              {#if lesson.done}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12l5 5 9-10"/>
                </svg>
              {:else}
                {lesson.number}
              {/if}
            </span>
            <span class="gs__text">
              <span class="gs__head">
                <span class="gs__title">{lesson.title}</span>
                {#if lesson.done}
                  <span class="gs__status">Done</span>
                {:else if lesson.current}
                  <span class="gs__status gs__status--current">You are here</span>
                {/if}
              </span>
              <span class="gs__subtitle">{lesson.subtitle}</span>
            </span>
          </li>
        {/each}
      </ol>
    {:else if $helpTour.loaded}
      <p class="gs__state" data-testid="help-empty">No lessons to show.</p>
    {/if}
  </DeskPage>
</div>

<style>
  .gs__progress {
    height: 4px;
    margin-bottom: var(--page-gap);
    border-radius: var(--radius-pill);
    background: var(--overlay-hover);
    overflow: hidden;
  }

  .gs__progress-fill {
    height: 100%;
    background: var(--accent);
  }

  .gs__list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .gs__row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: var(--page-row-pad-y);
    border: 1px solid var(--border-faint);
    border-radius: var(--radius-md);
  }

  /* The button lies over its whole row. */
  .gs__row {
    position: relative;
  }

  .gs__open {
    position: absolute;
    inset: 0;
    padding: 0;
    border: none;
    border-radius: inherit;
    background: none;
    cursor: pointer;
  }

  .gs__open:hover {
    background: var(--overlay-hover);
  }

  .gs__open:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .gs__row--current {
    border-color: var(--accent-light-border);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }

  .gs__mark {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: var(--radius-pill);
    background: var(--overlay-hover);
    color: var(--fg-2);
    font-size: var(--page-text-meta);
    font-weight: 650;
  }

  .gs__row--current .gs__mark,
  .gs__row--done .gs__mark {
    background: var(--accent);
    color: var(--fg-on-accent);
  }

  .gs__text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .gs__head {
    display: flex;
    align-items: baseline;
    gap: 0.5em;
  }

  .gs__title {
    flex: 1;
    min-width: 0;
    color: var(--fg-1);
    font-size: var(--page-text-title);
    font-weight: 600;
  }

  .gs__subtitle {
    color: var(--fg-2);
    font-size: var(--page-text-meta);
  }

  .gs__status {
    flex: none;
    color: var(--fg-2);
    font-size: var(--page-text-meta);
  }

  .gs__status--current {
    color: var(--accent);
    font-weight: 650;
  }

  .gs__state--open {
    margin-bottom: var(--page-gap);
  }

  .gs__state {
    margin: 0;
    color: var(--fg-2);
    font-size: var(--page-text-lead);
    overflow-wrap: anywhere;
  }
</style>
