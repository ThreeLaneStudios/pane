// #470 Coverage PR 1 (Venice + Anthropic provider setup) — the second and
// third journeys ever written, after create-an-agent.journey.ts. Captions,
// titles and structure deliberately match that file's voice (§25.13 rule
// 3: a short hand-written title per step plus one or two plain sentences,
// curly quotes) — read that file first if you haven't; this one doesn't
// re-explain the convention.
//
// Entry point traced against src/lib/components/Settings.svelte (the "AI"
// segmented-control tab), ProviderConnectionsPanel.svelte (the "New
// Provider" button) and NewProviderModal.svelte (the two-step flow itself).
// None of the three is touched by this PR — every element below already
// resolves through existing, already-shipped markup (plain text, or the
// real `aria-label="API Key"` NewProviderModal.svelte already carries).
//
// §25.13 rule 5 ("paid providers are captured up to the setup screens
// only — a journey never needs a real key"): confirmed directly against
// NewProviderModal.svelte's own `runApiProviderValidator()` — the only two
// call sites that ever invoke `validate_anthropic_key` are `handleTest()`
// and `handleAddConnection()`, both gated behind the "Test"/"Add
// connection" buttons. This journey's last step fills the API Key field
// and stops there; it clicks neither button, so no real network call is
// ever made and no mock endpoint is needed.
//
// No `data-testid` is added anywhere by this PR, and neither
// NewProviderModal.svelte nor ProviderConnectionsPanel.svelte matches
// `scripts/check-spec-first.sh`'s `CORE_BEHAVIORAL_PATTERN` (that pattern
// is anchored to `Onboarding.svelte$`/`Settings.svelte$` specifically, and
// this journey's one Settings.svelte touch is a plain tab click on text
// that already exists) — confirmed by direct read of both files, not
// assumed. No spec touch.
//
// One correction to the scope doc's own §2, found by reading the plugin's
// actual source (`@srsholmes/tauri-playwright` dist/index.js) rather than
// taking "`getByLabel` is instrumented" on trust: `TauriPage.getByLabel`
// only resolves a real `<label>` element (via its `for` attribute or by
// wrapping an input) — it does NOT match an `aria-label` attribute on the
// input itself, which is what `NewProviderModal.svelte`'s "API Key" field
// actually carries (`aria-label="API Key"`, no `<label>` anywhere nearby).
// `getByLabel('API Key')` would silently resolve to `null` here. This
// journey uses the plain CSS attribute selector `[aria-label="API Key"]`
// instead — the same `fill`/`waitForSelector`/`inputValue` primitives
// `create-an-agent.journey.ts` already uses throughout, and still fully
// instrumented by `_frame.ts`'s recording wrapper (which records any
// selector string passed to those methods, not just `getBy*` locators).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** have your Anthropic API key ready (console.anthropic.com).`;

const steps: JourneyStep[] = [
  {
    name: 'open-ai-settings',
    title: `Open Settings › AI.`,
    caption: `In Settings, open the AI tab. The “New Provider” button is how you connect any provider — Anthropic included.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('AI', { exact: true }).click();
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Provider connections', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('New Provider', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'choose-anthropic',
    title: `Pick Anthropic.`,
    caption: `Click “New Provider,” then choose “Anthropic” from the list of providers you can connect.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('New Provider', { exact: true }).click();
      await tauriPage.getByText('Anthropic', { exact: true }).waitFor(10000);
      // #470 Coverage PR 1 fix pass 1 (Reed's diagnosis, PR #493): the
      // provider-row click belongs HERE, in the step actually named
      // "pick Anthropic" -- not in `enter-api-key` below, which only
      // needs to advance past step 1 once a provider is already chosen.
      await tauriPage.getByText('Anthropic', { exact: true }).click();
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Anthropic', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'enter-api-key',
    // §25.13 rule 5: this is the LAST step. It fills the key field and
    // stops — nothing after this clicks "Test" or "Add connection", so no
    // real network call ever happens.
    title: `Enter your API key.`,
    caption: `Click “Anthropic,” then paste your API key. Pane tests it before saving anything — nothing is connected until you click “Test” or “Add connection.”`,
    action: async (tauriPage) => {
      // #470 Coverage PR 1 fix pass 1 (Reed's diagnosis, PR #493): this
      // used to re-click the already-selected "Anthropic" row, which only
      // calls `selectProvider()` (state only -- NewProviderModal.svelte)
      // and never advances the modal. Advancing from step 1 to step 2 is
      // `handleContinue()`, bound to the "Continue" button -- that's the
      // click this step actually needs.
      await tauriPage.getByText('Continue', { exact: true }).click();
      await tauriPage.waitForSelector('[aria-label="API Key"]', 10000);
      // Placeholder-looking, not a real credential — this journey never
      // sends it anywhere (see this file's header comment).
      await tauriPage.fill('[aria-label="API Key"]', 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    },
    check: async (tauriPage) => {
      // TMP PROOF SABOTAGE (#470 cov1 journey-isolation proof) --
      // deliberately wrong expected value, never merged. The action
      // above already clicked Continue and filled the real field, so
      // this fails AFTER the New Provider modal is genuinely open on
      // Step 2 with the key filled in -- the same "failed with a dialog
      // left open" shape PR #493's original bug produced -- proving the
      // next journey (connect-venice) is unaffected by it.
      expect(await tauriPage.inputValue('[aria-label="API Key"]')).toBe(
        'TMP-PROOF-SABOTAGE-wrong-value-DOES-NOT-MATCH',
      );
      // Both buttons present and un-clicked -- proves the screen is the
      // setup screen rule 5 caps this journey at, not a result of one.
      expect(await tauriPage.getByText('Test', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Add connection', { exact: true }).isVisible()).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'connect-anthropic',
  title: 'Connect Anthropic',
  // Each journey now declares which docs-sidebar section it publishes
  // under (§470 Coverage PR 1 — see journeys.yml's generalized nav-sync
  // step, not a per-journey hardcoded rename). 'Getting started' is the
  // same group the site's existing "Onboard with OpenRouter"/"Onboard
  // with Ollama"/"Onboard with OpenClaw" pages already live in.
  docsSection: 'Getting started',
  prerequisite: PREREQUISITE,
  steps,
};

test('connect-anthropic', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
