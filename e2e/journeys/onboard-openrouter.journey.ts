// #1325, #1293: "Onboard with OpenRouter", published as
// /docs/onboard-openrouter.
//
// Starts from a new install (`empty-app`, §25.13 rule 44). The key is made up:
// the stand-in OpenRouter accepts it (`_mock_openrouter_reply.mjs`). No chat
// message is sent here, because that stand-in answers chat with an image call.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const PREREQUISITE = `**Before you start:** an OpenRouter account with credit, and an API key from openrouter.ai/keys.`;
const PROVIDER = '[data-testid="connect-provider"]';
const MODEL = '[data-testid="connect-model"]';
const LESSON_BAR = '[data-testid="lesson-bar"]';
const OPEN_DISABLED = `Array.from(document.querySelectorAll('button')).find((el) => el.textContent.trim() === 'Open Pane').disabled`;

async function startFresh(tauriPage: TauriPage, provider: string): Promise<void> {
  await tauriPage.getByText('Start fresh', { exact: true }).click();
  await tauriPage.waitForSelector(PROVIDER, 10000);
  await tauriPage.selectOption(PROVIDER, provider);
}

/** The model list opens on focus, and a row is picked on mouse down. */
async function pickModel(tauriPage: TauriPage, model: string): Promise<void> {
  await tauriPage.waitForSelector(`input${MODEL}:not([disabled])`, 20000);
  await tauriPage.click(MODEL);
  await tauriPage.dispatchEvent(MODEL, 'focus');
  await tauriPage.waitForSelector(`[data-testid="model-option-${model}"]`, 10000);
  await tauriPage.dispatchEvent(`[data-testid="model-option-${model}"]`, 'mousedown');
}
const KEY = '[data-testid="connect-key"]';
const EXAMPLE_KEY = 'sk-or-v1-example';

const steps: JourneyStep[] = [
  {
    name: 'welcome',
    title: `Start at Welcome.`,
    caption: `Setup begins with “Start fresh.”`,
    action: async (tauriPage) => {
      await tauriPage.waitForSelector('.ob-column h1', 20000);
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent('.ob-column h1'))?.trim()).toBe('Welcome to Pane');
      expect(await tauriPage.getByText('Start fresh', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'paste-your-key',
    title: `Paste your key.`,
    caption: `Click “Start fresh,” choose “OpenRouter,” then paste your API key. Pane checks a key as soon as it is pasted.`,
    action: async (tauriPage) => {
      await startFresh(tauriPage, 'openrouter');
      // A real paste checks at once; a filled field is checked when it loses
      // focus, so it is focused first, as it is when a reader pastes.
      await tauriPage.focus(KEY);
      await tauriPage.fill(KEY, EXAMPLE_KEY);
      await tauriPage.blur(KEY);
      await tauriPage.waitForSelector('.ob-connected', 20000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(PROVIDER)).toBe('openrouter');
      expect((await tauriPage.textContent('.ob-connected'))?.trim()).toBe('Connected');
      // Saved, so the field is emptied and shows dots.
      expect(await tauriPage.inputValue(KEY)).toBe('');
      expect(await tauriPage.isVisible(KEY)).toBe(true);
    },
  },
  {
    name: 'choose-a-model',
    title: `Choose a model.`,
    caption: `Pick a model. The model you choose here runs Guide, Pane’s help agent.`,
    action: async (tauriPage) => {
      await pickModel(tauriPage, 'example/assistant-large');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(MODEL)).toBe('Assistant Large');
      expect(await tauriPage.evaluate<boolean>(OPEN_DISABLED)).toBe(false);
      expect(await tauriPage.getByText('Open Pane', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-pane',
    title: `Open Pane.`,
    caption: `Click “Open Pane.” You land in the lessons.`,
    fork: [
      { journey: 'getting-started', label: 'Getting Started' },
      { journey: 'smart-features', label: 'Smart Features' },
    ],
    action: async (tauriPage) => {
      await tauriPage.getByText('Open Pane', { exact: true }).click();
      await tauriPage.waitForFunction(`document.querySelector('${LESSON_BAR}')?.textContent.includes('Lesson 1 of')`, 30000);
      await tauriPage.waitForSelector('[data-testid="help-lesson"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent(LESSON_BAR)).toContain('Lesson 1 of');
      // The whole window: the chat, the lesson bar, and the lesson list.
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'onboard-openrouter',
  title: 'Onboard with OpenRouter',
  docsSection: 'Getting started',
  prerequisite: PREREQUISITE,
  steps,
};

test('onboard-openrouter', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
