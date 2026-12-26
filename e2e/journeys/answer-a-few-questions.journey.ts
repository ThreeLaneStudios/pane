// #470 Coverage PR 1 — the ninth journey, "answer a few questions."
// Reed's scope audit (issue #470 comment, `docs/audits/
// 2026-12-01-scope-470-agent-setup.md`): the second of the two
// agent-setup paths that fork off `create-an-agent.journey.ts`'s own
// `'agent-created'` screen ("From here you can upload documents, answer
// a few questions to shape it, or start chatting right away."). PR 2
// ("upload documents") is the other fork, landing separately, after
// this PR merges.
//
// Captions/titles follow `create-an-agent.journey.ts`'s own voice
// (§25.13 rule 3) — read that file first if you haven't.
//
// Per §25.13 rule 13 ("journeys do not depend on each other"), this
// journey reaches the fork point the same way `create-an-agent.journey.ts`
// does — its own first five steps (open Settings, name the agent, choose a
// provider, choose a model, see the confirmation screen) are
// deliberately repeated here rather than shared/imported, the same way
// `generate-an-image.journey.ts` repeats its own path to Settings
// instead of reusing another journey's steps. Same seeded agent name,
// "Research Agent" — the audit confirms both paths seed/create the SAME
// live agent create-an-agent.journey.ts already creates (Ollama,
// `llama3.2`), so there is nothing journey-specific to vary here.
//
// The five interview answers below and the mock's synthesized Memory/Soul
// reply (`mock-ollama.mjs`'s `MOCK_CHAT_REPLY`) are written around ONE
// subject — battery recycling and critical-mineral recovery — chosen to
// suit a "Research Agent" and reused verbatim by PR 2's upload-documents
// journey (same reply, read there as the result of an uploaded document
// on the same subject instead of these five answers). Every wait below
// is on real, distinguishing content (a question's own heading, or a
// phrase that appears ONLY in the synthesized Memory/Soul text, never in
// the raw interview answers) — never on timing (§25.13 rule 8).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

// Verbatim labels from `AgentCreateOverlay.svelte`'s `INTERVIEW_QUESTIONS`
// — used both to wait for the right question screen and to assert it in
// each step's `check`, so a future wording change there would fail this
// journey loudly instead of silently drifting.
const Q_SPECIALIZATION = 'What should this agent specialize in?';
const Q_TONE = 'What tone should it use?';
const Q_TOPICS = 'What topics or domains should it know about?';
const Q_AUDIENCE = 'Who will mainly be using it?';
const Q_USECASE = 'Describe a typical task for this agent.';

// One subject, suiting the Research Agent (see this file's header
// comment) — written for believability, not read by the mock, which
// always returns the same static reply regardless of what's posted.
const ANSWER_SPECIALIZATION =
  'Battery recycling and the recovery of critical minerals — lithium-ion chemistry, and the supply chains for cobalt, lithium, and nickel.';
const ANSWER_TONE = 'Calm and precise. Say plainly when the evidence is thin instead of smoothing it over.';
const ANSWER_TOPICS =
  'EV battery end-of-life regulation, circular-economy policy, and the economics of recycling processes.';
const ANSWER_AUDIENCE = 'A sustainability-focused product team that needs clear findings, not raw technical papers.';
const ANSWER_USECASE = "Read a new paper or regulatory filing and flag what's changed since the last one.";

// Phrases that exist ONLY in `mock-ollama.mjs`'s synthesized
// `MOCK_CHAT_REPLY` — never in the five raw answers above, which is what
// makes waiting for them a real-content wait rather than one that could
// spuriously resolve against the pre-synthesis fallback text
// (`memoryContent = answers` / `soulContent = preset`, both set
// synchronously before the mock's reply lands).
const MEMORY_MARKER = 'so nothing important gets missed between briefings';
const SOUL_MARKER = 'matches the pace of whoever’s asking';

const steps: JourneyStep[] = [
  {
    name: 'open-agents-settings',
    title: `Open Settings › Agents.`,
    caption: `In Settings, open the Agents tab and click “+ New agent.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('Agents', { exact: true }).click();
    },
    check: async (tauriPage) => {
      await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'name-your-agent',
    title: `Name your agent.`,
    caption: `Type a name, such as “Research Agent.” You can rename it any time.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('+ New agent', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);
      await tauriPage.fill('[data-testid="agent-create-name-input"]', 'Research Agent');
    },
    check: async (tauriPage) => {
      await tauriPage.waitForSelector('[data-testid="agent-create-cta"]', 10000);
      expect(await tauriPage.inputValue('[data-testid="agent-create-name-input"]')).toBe('Research Agent');
    },
  },
  {
    name: 'choose-provider',
    title: `Choose a provider.`,
    caption: `Pick which connected provider this agent runs on. You can’t change it later, so choose the one you want this agent to live on.`,
    action: async (tauriPage) => {
      await tauriPage.focus('[data-testid="agent-create-provider-input"]');
      await tauriPage.waitForSelector('[data-testid="provider-option-ollama"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="provider-option-ollama"]')).toBe(true);
    },
  },
  {
    name: 'choose-model',
    title: `Choose a model.`,
    caption: `Search for a model and click it in the list, then click “Create Research Agent.” You can change the model later in the agent’s settings.`,
    action: async (tauriPage) => {
      await tauriPage.dispatchEvent('[data-testid="provider-option-ollama"]', 'mousedown');
      await tauriPage.focus('[data-testid="agent-create-model-search-input"]');
      await tauriPage.waitForSelector('[data-testid="model-option-llama3.2"]', 10000);
      await tauriPage.dispatchEvent('[data-testid="model-option-llama3.2"]', 'mousedown');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[data-testid="agent-create-model-search-input"]')).toContain('llama3.2');
    },
  },
  {
    name: 'agent-created',
    title: `Your agent is ready.`,
    caption: `Pane confirms the agent is created. From here you can upload documents, answer a few questions to shape it, or start chatting right away.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="agent-create-cta"]');
      await tauriPage.waitForSelector('[data-testid="agent-create-seed-skip"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="agent-create-seed-skip"]')).toBe(true);
      expect(await tauriPage.getByText('Research Agent is created and ready', { exact: false }).isVisible()).toBe(true);
    },
  },
  {
    name: 'answer-specialization',
    title: `Answer a few questions.`,
    caption: `Click “Answer a Few Questions.” Pane asks five quick questions, one at a time — start with what the agent should specialize in.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Answer a Few Questions', { exact: true }).click();
      await tauriPage.getByText(Q_SPECIALIZATION, { exact: true }).waitFor(10000);
      await tauriPage.fill('.agent-interview-answer', ANSWER_SPECIALIZATION);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(Q_SPECIALIZATION, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.inputValue('.agent-interview-answer')).toBe(ANSWER_SPECIALIZATION);
    },
  },
  {
    name: 'answer-tone',
    title: `Describe its tone.`,
    caption: `Click “Next,” then say how it should sound when it talks to you.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next →', { exact: true }).click();
      await tauriPage.getByText(Q_TONE, { exact: true }).waitFor(10000);
      await tauriPage.fill('.agent-interview-answer', ANSWER_TONE);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(Q_TONE, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.inputValue('.agent-interview-answer')).toBe(ANSWER_TONE);
    },
  },
  {
    name: 'answer-topics',
    title: `Name its topics.`,
    caption: `Click “Next,” then list the topics or domains it should know about.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next →', { exact: true }).click();
      await tauriPage.getByText(Q_TOPICS, { exact: true }).waitFor(10000);
      await tauriPage.fill('.agent-interview-answer', ANSWER_TOPICS);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(Q_TOPICS, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.inputValue('.agent-interview-answer')).toBe(ANSWER_TOPICS);
    },
  },
  {
    name: 'answer-audience',
    title: `Say who it’s for.`,
    caption: `Click “Next,” then say who will mainly be using it.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next →', { exact: true }).click();
      await tauriPage.getByText(Q_AUDIENCE, { exact: true }).waitFor(10000);
      await tauriPage.fill('.agent-interview-answer', ANSWER_AUDIENCE);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(Q_AUDIENCE, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.inputValue('.agent-interview-answer')).toBe(ANSWER_AUDIENCE);
    },
  },
  {
    name: 'answer-usecase',
    title: `Describe a typical task.`,
    caption: `Click “Next,” then describe a typical task for this agent — the last question.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next →', { exact: true }).click();
      await tauriPage.getByText(Q_USECASE, { exact: true }).waitFor(10000);
      await tauriPage.fill('.agent-interview-answer', ANSWER_USECASE);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(Q_USECASE, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.inputValue('.agent-interview-answer')).toBe(ANSWER_USECASE);
      expect(await tauriPage.getByText('Done — create agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'review-the-memory',
    title: `Review its Memory.`,
    caption: `Click “Done — create agent.” Pane turns your five answers into a Memory document — the facts it will keep in mind.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Done — create agent', { exact: true }).click();
      // Real-content wait, not timing: this phrase exists only in the
      // mock's synthesized reply (see this file's header comment), so it
      // cannot resolve against the pre-synthesis fallback text.
      await tauriPage.getByText(MEMORY_MARKER, { exact: false }).waitFor(30000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(MEMORY_MARKER, { exact: false }).isVisible()).toBe(true);
      // `.step-label`'s own exact text (WorkshopReview.svelte) -- proves
      // this is the Memory sub-step specifically, not merely "a review
      // screen is open."
      expect(await tauriPage.getByText('Memory -- 1 of 2', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Next: Soul →', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'review-the-soul',
    title: `Review its Soul.`,
    caption: `Click “Next: Soul.” This document shapes how the agent communicates with you.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next: Soul →', { exact: true }).click();
      await tauriPage.getByText(SOUL_MARKER, { exact: false }).waitFor(30000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(SOUL_MARKER, { exact: false }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Soul -- 2 of 2', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Finish →', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'finish',
    title: `Finish.`,
    caption: `Click “Finish.” Pane saves both documents, closes the review, and your agent is ready to use.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Finish →', { exact: true }).click();
      // Finishing closes the review overlay and returns to the Agents
      // tab it was opened from (`handleReviewFinish()` -> `onClose()`,
      // `Settings.svelte`'s `{#if showAgentCreate}` -- the overlay
      // UNMOUNTS entirely, it doesn't merely hide). "agents-captain-
      // crew-helper"/"+ New agent" are a false signal for THIS wait --
      // Settings' Agents tab never left, so both were already
      // `isVisible()`-true the whole time the overlay sat on top of them
      // (the plugin's `is_visible` is occlusion-blind, confirmed by
      // `_frame.ts`'s own header comment). The real signal is the
      // overlay's own dialog leaving the DOM, which `waitForFunction`
      // (a content check, not a timer) can observe directly.
      await tauriPage.waitForFunction(
        `!document.querySelector('[aria-label="Review agent seed"]')`,
        10000,
      );
    },
    check: async (tauriPage) => {
      // Structural absence, not occlusion -- `count` reports real DOM
      // matches regardless of visibility, so this proves the overlay
      // component actually unmounted, not merely that something is
      // drawn on top of it.
      expect(await tauriPage.count('[aria-label="Review agent seed"]')).toBe(0);
      expect(await tauriPage.isVisible('[data-testid="agents-captain-crew-helper"]')).toBe(true);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Research Agent', { exact: false }).isVisible()).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'answer-a-few-questions',
  title: 'Answer a few questions',
  // Same section create-an-agent.journey.ts/generate-an-image.journey.ts
  // already publish under — this is an AI/Memory feature, not a new
  // section (Reed's scope audit: "the natural default").
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('answer-a-few-questions', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
