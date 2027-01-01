// #1325, #1293: "Onboard with Ollama", published as /docs/onboard-ollama.
//
// Starts from a new install (`empty-app`, §25.13 rule 44). The stand-in AI
// listens on Ollama's own port, so setup finds it by itself.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const PREREQUISITE = `**Before you start:** Ollama installed and running, with a model pulled.`;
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
    name: 'choose-ollama',
    title: `Choose Ollama.`,
    caption: `Click “Start fresh,” then choose “Ollama.” Ollama needs no key.`,
    action: async (tauriPage) => {
      await startFresh(tauriPage, 'ollama');
      await tauriPage.waitForSelector('.ob-connected', 20000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[data-testid="connect-endpoint"]')).toBe('http://localhost:11434');
      expect((await tauriPage.textContent('.ob-connected'))?.trim()).toBe('Connected');
      expect(await tauriPage.isVisible('[data-testid="connect-endpoint"]')).toBe(true);
    },
  },
  {
    name: 'choose-a-model',
    title: `Choose a model.`,
    caption: `Pick a model. The model you choose here runs Guide, Pane’s help agent.`,
    action: async (tauriPage) => {
      await pickModel(tauriPage, 'llama3.2');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(MODEL)).toBe('llama3.2');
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
  name: 'onboard-ollama',
  title: 'Onboard with Ollama',
  docsSection: 'Getting started',
  prerequisite: PREREQUISITE,
  steps,
};

test('onboard-ollama', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
