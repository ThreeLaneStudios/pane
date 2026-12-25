// #470 PR 4 — the seventh journey, "generate-an-image" (Reed's batch
// scope, `2026-11-29-scope-470-coverage-batch.md`, § "PR 4 —
// `generate-an-image`"). Captions, titles and structure deliberately
// match `create-an-agent.journey.ts`'s voice (§25.13 rule 3) — read that
// file first if you haven't; this one doesn't re-explain the convention.
//
// This journey was stopped on 2026-11-29: `generate_image`'s HTTP calls
// hardcoded their endpoints with no override reachable from a compiled
// app, so nothing could point them at a mock, and faking the attachment
// was explicitly forbidden. #515 shipped the fix (`ai::provider::
// resolve_test_base_url`, the `PANE_TEST_<PROVIDER>_BASE_URL` family) —
// this journey is the first one to actually use it for a provider other
// than the pre-existing Ollama case, and the first journey in this repo
// to drive a REAL (mocked) conversational tool-call turn at all. Every
// other journey here stops before sending a chat message; this one is
// the reason the mock had to be "materially bigger than mock-ollama.mjs"
// (Matt's own framing) — see e2e/journeys/mock-openrouter.mjs's header
// comment for the full contract it serves (chat-completions SSE with a
// tool call, the image-generation POST, and the Settings model list).
//
// Three prerequisites this PR's own scope doc named, all satisfied
// before this file was written (not by this file):
//   1. The mock (above).
//   2. A third seeded agent, "Lumen" (runtime_type='openrouter',
//      connected via the real `ai_configure_and_save` command) —
//      `seed_journey_fixture.rs`'s own "Step 2c" comment has the full
//      mechanism and why it's deliberately non-fatal (a CI-Linux-only
//      keychain dependency nothing else in this fixture has ever
//      needed). Scout/Juno (both 'ollama') are untouched; this journey
//      is the only one that depends on Lumen.
//   3. The one `data-testid`/`testId` pair this PR adds to
//      Settings.svelte (`image-gen-provider-select`,
//      `image-gen-model-search-input`) — the Image generation section
//      had NO test hook at all before this PR. `Settings.svelte` matches
//      `scripts/check-spec-first.sh`'s `CORE_BEHAVIORAL_PATTERN`, so this
//      needed a real spec touch (docs/spec/runtime.md §39.2's new
//      "test-instrumentation" status marker), not `spec-skip:` — see
//      that file for the exact marker and why.
//
// #486 re-check (per this PR's own brief): the chat surface where the
// generated image actually renders (`ChatPanel.svelte`'s
// `.message-attachments img.attachment-image`, inside `.messages-area` —
// a plain direct child of `.chat-panel`, one of `_frame.ts`'s three
// recognized panel-root slots) is not a dialog at all — no backdrop, no
// `role="dialog"` anywhere near it. Nothing to mark. The step that
// touches it ('ask-for-an-image') was traced against the real DOM
// structure before being written, not assumed.
//
// PR 547 fix pass: the original two steps here ('ask-for-an-image' +
// 'image-appears-in-chat') are merged into this one. Diagnosed cause
// (PR #547 comment 7292455448, accepted, not re-derived here): the old
// step 7's wait wasn't a wait on the reply at all -- it waited for the
// text "friendly orange cat astronaut", which exists ONLY in the user's
// own message, rendered optimistically and synchronously before any
// network call. That resolved instantly, so the mock's whole tool-call
// round trip (zero artificial delay, by design -- see mock-openrouter.mjs's
// own header) always finished inside the screenshot-stability window
// before the "next" step ever ran, making steps 7 and 8 the same frame.
// The fix is not a slower mock (the brief is explicit: the page must not
// depend on timing) -- it's waiting on the REAL finished-turn signal in
// the first place: the image element existing at all. `ChatPanel.svelte`
// has no DOM state where `.message-attachments img.attachment-image`
// exists before the tool call's result has actually landed, so this is a
// real state wait, not a timing one.
//
// Entry point traced against `Settings.svelte`'s "AI" tab (§39.2's own
// "IMAGE GENERATION" section, reached the same way every other AI-tab
// journey already reaches it) and `NewSessionSheet.svelte` (captain
// picker — same component `captain-and-crew.journey.ts` already drives,
// reused unchanged here; Lumen is picked as CAPTAIN, not crew, because
// the chat message in this journey has to actually dispatch through
// OpenRouter).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect OpenRouter or Venice in Settings › AI.`;

// §39.1's `id` has no slash and no vendor-name substring (never
// "anthropic/claude-…"/"openai/gpt-…"/"google/gemini-…" — those trip
// `scripts/ci-guards/run-guards.sh`'s G3 production-model-literal guard
// if they ever land in `src-tauri/src/`; this string only ever appears in
// this test file and the mock it's paired with). Matches
// `mock-openrouter.mjs`'s own `IMAGE_MODEL_ID`/`IMAGE_MODEL_NAME`
// constants exactly — kept here as named constants, not re-typed at each
// use, so the two files can never silently drift apart.
const IMAGE_MODEL_TESTID = '[data-testid="model-option-illustrated-scenes-v1"]';
const IMAGE_MODEL_NAME = 'Illustrated Scenes';
// Fix pass 1 (first real CI run, PR #547): Settings.svelte's own
// `igSearchableModels` derivation folds the picker's price into the row's
// `name` field before it ever reaches SearchableModelSelect
// (`${m.name} ($${m.price_usd.toFixed(2)}/image)`) -- there is no bare-name
// display state in the real app once a price is present at all, confirmed
// by a real CI failure (received "Illustrated Scenes ($0.00/image)",
// expected the bare name this constant alone used to assert). Matches
// mock-openrouter.mjs's own IMAGE_MODEL_PRICE_USD exactly (0.04, formatted
// the same `toFixed(2)` way Settings.svelte itself formats it) so the two
// files can't silently drift apart on this either.
const IMAGE_MODEL_PRICE_USD = 0.04;
const IMAGE_MODEL_DISPLAY_NAME = `${IMAGE_MODEL_NAME} ($${IMAGE_MODEL_PRICE_USD.toFixed(2)}/image)`;

const USER_MESSAGE =
  'Generate an image of a friendly orange cat astronaut floating among the stars, then show it to me.';

const steps: JourneyStep[] = [
  {
    name: 'open-image-generation',
    title: `Open Image generation.`,
    caption: `In Settings, open the AI tab and scroll to Image generation.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('AI', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="image-gen-provider-select"]', 10000);
      // Plain scroll nudge, not a paint/timing poll (§25.13 rule 8) — the
      // section sits below Semantic Search/Web Search on the AI tab's own
      // scrollable page; this is the same one-shot `evaluate()` technique
      // `captain-and-crew.journey.ts`'s own double-click step already
      // uses for something the higher-level API can't do directly.
      await tauriPage.evaluate(
        `document.querySelector('[data-testid="image-gen-provider-select"]')?.scrollIntoView({block:'center'})`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('IMAGE GENERATION', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="image-gen-provider-select"]')).toBe(true);
    },
  },
  {
    name: 'pick-a-provider',
    title: `Pick a provider.`,
    caption: `Choose the connected provider you want to generate images through — here, OpenRouter.`,
    action: async (tauriPage) => {
      await tauriPage.selectOption('[data-testid="image-gen-provider-select"]', 'openrouter');
      await tauriPage.waitForSelector('[data-testid="image-gen-model-search-input"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="image-gen-model-search-input"]')).toBe(true);
    },
  },
  {
    name: 'choose-an-image-model',
    title: `Choose an image model.`,
    // Round 3 style, same as create-an-agent.journey.ts's own
    // 'choose-model' step: deliberately stops BEFORE the click — selecting
    // an item here closes the dropdown synchronously, so there is no app
    // state where a model is "selected" AND the list is still open.
    caption: `Search for an image model, then click it in the list.`,
    action: async (tauriPage) => {
      await tauriPage.focus('[data-testid="image-gen-model-search-input"]');
      await tauriPage.waitForSelector(IMAGE_MODEL_TESTID, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(IMAGE_MODEL_TESTID)).toBe(true);
    },
  },
  {
    name: 'image-model-set',
    title: `Your image model is set.`,
    caption: `Click the model. Pane saves your pick right away — no save button needed.`,
    action: async (tauriPage) => {
      // SearchableSelect.svelte's row button only listens for
      // `onmousedown` (same reason create-an-agent.journey.ts's own
      // 'name-your-agent' step dispatches this instead of a plain click).
      await tauriPage.dispatchEvent(IMAGE_MODEL_TESTID, 'mousedown');
      // Closed-state input value becomes the selected model's own name
      // (`getDisplayText(selectedId)`, SearchableSelect.svelte) — waiting
      // for that, rather than a fixed delay, is the real signal the pick
      // landed.
      await tauriPage.waitForSelector('[data-testid="image-gen-model-search-input"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[data-testid="image-gen-model-search-input"]')).toBe(IMAGE_MODEL_DISPLAY_NAME);
    },
  },
  {
    name: 'start-a-session-with-lumen',
    title: `Start a session with Lumen.`,
    caption: `Back on Home, click “+ New session” at the top of the chat. Choose Lumen as captain — the agent connected to OpenRouter.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      // The session switcher sits in the chat's band (#905); its "+ New session"
      // opens the same captain/crew sheet.
      await tauriPage.click('[data-testid="ss-new-line"]');
      await tauriPage.waitForSelector('[data-testid="ns-sheet"]', 10000);
      // Lumen (seeded this PR, runtime_type='openrouter') is the only
      // agent in the captain list's SECOND provider group
      // (`groupAgentsByProvider`'s "first-seen" order: Scout/Juno are both
      // 'ollama' -> that group renders first; Lumen's 'OpenRouter' group
      // renders second and, with only Lumen in it, is exactly one row) —
      // a plain, scoped CSS selector, not `getByText('Lumen', …)`, for
      // the same reason `captain-and-crew.journey.ts`'s own crew pick
      // avoids `getByText` on an agent name (the #503/#485 ambiguity
      // this repo already hit once).
      await tauriPage.click('.ns-aglist .ns-ag:last-of-type');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(true);
      expect(await tauriPage.textContent('[data-testid="ns-footer-text"]')).toBe('Home · Lumen · works alone');
      expect(await tauriPage.isVisible('[data-testid="ns-start-btn"]')).toBe(true);
    },
  },
  {
    name: 'session-with-lumen-started',
    title: `Your session is ready.`,
    caption: `Click “Start session.” Pane opens a new chat with Lumen.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="ns-start-btn"]');
      await tauriPage.getByPlaceholder('Message your agents…').waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="ns-sheet"]')).toBe(false);
      expect(await tauriPage.getByPlaceholder('Message your agents…').isVisible()).toBe(true);
    },
  },
  {
    name: 'ask-for-an-image',
    title: `Ask for an image.`,
    caption: `Type what you want, then send it. Lumen calls the generate_image tool behind the scenes and the image appears right in the conversation — the real, end-to-end result, not a placeholder.`,
    action: async (tauriPage) => {
      await tauriPage.fill('textarea.message-input', USER_MESSAGE);
      await tauriPage.getByTitle('Send message').click();
      // The real finished-turn signal (see this file's header comment for
      // why the old split's wait on the user's own echoed text was wrong):
      // `ChatPanel.svelte` never has `.message-attachments
      // img.attachment-image` in the DOM until the tool call's result has
      // actually landed, so waiting for it to exist waits on the real
      // network round trip, not on a fixed delay. The runner's own
      // `isVisible`/image-loaded generalization (§25.13, the general
      // "image loaded" check) is what the `check` below relies on to
      // prove the image didn't just exist in the DOM but actually decoded
      // — nothing in this action waits on naturalWidth itself, by design
      // (§25.13 rule 8: a step's action drives state, its check proves
      // it, never the other way round).
      await tauriPage.waitForSelector('.message-attachments img.attachment-image', 30000);
      await tauriPage.getByText("Here's your cat astronaut", { exact: false }).waitFor(30000);
    },
    check: async (tauriPage) => {
      // `isVisible` on an `<img>` here is held to the runner's general
      // "actually loaded" standard (naturalWidth > 0), not merely
      // present-and-unhidden — see `_image.ts`. This journey opts into
      // nothing to get that; it's the same `isVisible` call every other
      // step in this repo already makes.
      expect(await tauriPage.isVisible('.message-attachments img.attachment-image')).toBe(true);
      expect(
        await tauriPage.getByText("Here's your cat astronaut", { exact: false }).isVisible(),
      ).toBe(true);
      expect(await tauriPage.inputValue('textarea.message-input')).toBe('');
    },
  },
];

const journey: Journey = {
  name: 'generate-an-image',
  title: 'Generate an image',
  // Same group create-an-agent.journey.ts/captain-and-crew.journey.ts
  // already publish under — this is an AI feature, not a new section.
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('generate-an-image', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
