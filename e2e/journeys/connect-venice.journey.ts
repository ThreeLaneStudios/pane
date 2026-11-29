// #470 Coverage PR 1 (Venice + Anthropic provider setup) — sibling to
// connect-anthropic.journey.ts (read that file's header first; this one
// doesn't repeat the shared reasoning about selectors, rule 5, or the
// spec-touch check — all of it applies identically here).
//
// The one real difference from connect-anthropic, traced directly against
// `NewProviderModal.svelte`'s `API_PROVIDER_META.venice`: Venice has
// `hasBaseUrl: false`, so its "Connect Venice" screen shows only the API
// Key field — no Base URL field at all (Anthropic's screen shows both).
// This journey's captions describe only what's actually on screen.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** have your Venice API key ready (venice.ai/settings/api).`;

const steps: JourneyStep[] = [
  {
    name: 'open-ai-settings',
    title: `Open Settings › AI.`,
    caption: `In Settings, open the AI tab. The “New Provider” button is how you connect any provider — Venice included.`,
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
    name: 'choose-venice',
    title: `Pick Venice.`,
    caption: `Click “New Provider,” then choose “Venice” from the list of providers you can connect.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('New Provider', { exact: true }).click();
      await tauriPage.getByText('Venice', { exact: true }).waitFor(10000);
      // #470 Coverage PR 1 fix pass 1 (Reed's diagnosis, PR #493): the
      // provider-row click belongs HERE, in the step actually named
      // "pick Venice" -- not in `enter-api-key` below, which only needs
      // to advance past step 1 once a provider is already chosen.
      await tauriPage.getByText('Venice', { exact: true }).click();
    },
    check: async (tauriPage) => {
      // TMP PROOF SABOTAGE (#470 cov1 bump-message proof, PR #495) -- deliberately
      // wrong text, never merged. Proves the Discord/PR-comment multi-failure line.
      expect(await tauriPage.getByText('Venice-DOES-NOT-EXIST-TMP-PROOF', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'enter-api-key',
    // §25.13 rule 5: this is the LAST step. It fills the key field and
    // stops — nothing after this clicks "Test" or "Add connection", so no
    // real network call ever happens.
    title: `Enter your API key.`,
    caption: `Click “Venice,” then paste your API key. Pane tests it before saving anything — nothing is connected until you click “Test” or “Add connection.”`,
    action: async (tauriPage) => {
      // #470 Coverage PR 1 fix pass 1 (Reed's diagnosis, PR #493): this
      // used to re-click the already-selected "Venice" row, which only
      // calls `selectProvider()` (state only -- NewProviderModal.svelte)
      // and never advances the modal. Advancing from step 1 to step 2 is
      // `handleContinue()`, bound to the "Continue" button -- that's the
      // click this step actually needs.
      await tauriPage.getByText('Continue', { exact: true }).click();
      await tauriPage.waitForSelector('[aria-label="API Key"]', 10000);
      // Placeholder-looking, not a real credential — this journey never
      // sends it anywhere.
      await tauriPage.fill('[aria-label="API Key"]', 'vn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[aria-label="API Key"]')).toBe(
        'vn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      );
      // Both buttons present and un-clicked -- proves the screen is the
      // setup screen rule 5 caps this journey at, not a result of one.
      expect(await tauriPage.getByText('Test', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Add connection', { exact: true }).isVisible()).toBe(true);
      // Venice has no Base URL field (API_PROVIDER_META.venice.hasBaseUrl
      // === false) -- confirms this screenshot is showing what Venice's
      // screen actually looks like, not a copy-paste of Anthropic's.
      expect(await tauriPage.getByText('Base URL', { exact: true }).isVisible()).toBe(false);
    },
  },
];

const journey: Journey = {
  name: 'connect-venice',
  title: 'Connect Venice',
  docsSection: 'Getting started',
  prerequisite: PREREQUISITE,
  steps,
};

test('connect-venice', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
