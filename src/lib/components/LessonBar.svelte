<script lang="ts">
  /**
   * #1304 (Part of #1182), spec `docs/spec/onboarding.md` §6.8: the lesson bar above the message
   * box in the tour's session. Next and Skip are tour commands, never an AI call, and All lessons
   * opens the lesson list on the Desk and leaves the session as it is. Next also opens the new
   * lesson's screen on the Desk (#1330). ChatSidebar keeps
   * this mounted and it decides when to draw, so a call in flight and its error outlive a move to
   * another session.
   */
  import * as api from '$lib/api';
  import { helpTour, refreshHelpTour } from '$lib/stores/helpTour';
  import { navigateTo } from '$lib/services/navigation';
  import { lessonDeskError, openLessonDesk } from '$lib/services/showLesson';

  interface Props {
    /** The open chat session. */
    sessionId: string | null;
    /** The AI is answering or reconnecting there: a lesson must not land in the middle of a reply. */
    replying: boolean;
    /** The lesson Next saved, for the chat to show. */
    onLesson: (lesson: api.HelpTourMessage) => void;
  }

  let { sessionId, replying, onLesson }: Props = $props();

  let tour = $derived.by(() => {
    const t = $helpTour.tour;
    return t?.status === 'active' && t.session_id === sessionId ? t : null;
  });
  let isLast = $derived(tour !== null && tour.lessons.at(-1)?.number === tour.lesson_number);

  let inFlight = $state(false);
  let actionError: string | null = $state(null);
  let error = $derived(actionError ?? $lessonDeskError ?? $helpTour.error);
  /** Finish ends the tour, and with it the bar: a lesson list that would not open is still said. */
  let endedError = $derived(!tour && $helpTour.tour?.session_id === sessionId ? $lessonDeskError : null);

  async function run(command: string, call: () => Promise<void>) {
    if (inFlight) return;
    inFlight = true;
    actionError = null;
    lessonDeskError.set(null);
    try {
      await call();
    } catch (e) {
      console.error(`[HELP-TOUR] ${command} failed:`, e);
      actionError = e instanceof Error ? e.message : String(e);
    } finally {
      await refreshHelpTour();
      inFlight = false;
    }
  }

  async function openLessons() {
    actionError = null;
    lessonDeskError.set(null);
    try {
      await navigateTo({ view: 'getting_started' });
    } catch (e) {
      console.error('[HELP-TOUR] All lessons failed:', e);
      actionError = e instanceof Error ? e.message : String(e);
    }
  }

  function next(lessonId: string) {
    void run('help_tour_next', async () => {
      const lesson = await api.helpTourNext(lessonId);
      if (lesson) onLesson(lesson);
      // A lesson was sent, or Finish ended the tour. Otherwise nothing moved, and the Desk stays.
      const after = await api.helpTourState();
      if (after && after.status === (lesson ? 'active' : 'done')) await openLessonDesk(after);
    });
  }

  function skip() {
    void run('help_tour_skip', async () => {
      await api.helpTourSkip();
    });
  }
</script>

{#if tour}
  <div class="lesson-bar" data-testid="lesson-bar">
    <div class="lesson-bar__row">
      <span class="lesson-bar__count">Lesson {tour.lesson_number} of {tour.lesson_count}</span>
      <button type="button" class="desk-btn lesson-bar__quiet" onclick={openLessons}>All lessons</button>
      {#if !isLast}
        <button type="button" class="desk-btn lesson-bar__quiet" disabled={inFlight} onclick={skip}>Skip</button>
      {/if}
      <button type="button" class="desk-btn btn--primary lesson-bar__next" disabled={inFlight || replying} onclick={() => next(tour!.lesson_id)}>
        {isLast ? 'Finish' : 'Next'}
        {#if !isLast}<span aria-hidden="true">→</span>{/if}
      </button>
    </div>
    {#if error}
      <div class="lesson-bar__error" role="alert">{error}</div>
    {/if}
  </div>
{:else if endedError}
  <div class="lesson-bar" data-testid="lesson-bar">
    <div class="lesson-bar__error" role="alert">{endedError}</div>
  </div>
{/if}

<style>
  .lesson-bar {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0 var(--chat-pad-x);
    padding: 7px 8px 7px 14px;
    border: 1px solid var(--accent-light-border);
    border-radius: var(--radius-lg);
    background: rgba(0, 228, 228, 0.05);
  }
  .lesson-bar__row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .lesson-bar__count {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--fg-1);
  }
  .lesson-bar__quiet {
    background: transparent;
    color: var(--fg-2);
  }
  .lesson-bar__quiet:hover:not(:disabled) {
    color: var(--fg-1);
  }
  .lesson-bar__error {
    font-size: 12px;
    color: var(--status-danger);
    overflow-wrap: anywhere;
  }
</style>
