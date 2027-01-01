// #1325, #1293: "Getting Started: What to Do First", published as
// /docs/getting-started.
//
// Starts from a new install (`empty-app`, §25.13 rule 44), on Ollama so no key
// is on screen. The stand-in AI answers lesson 2's "Try it" sentence with two
// tool calls (`_mock_ollama_reply.mjs`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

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
const MODEL_ID = 'llama3.2';
const PREREQUISITE = `**Before you start:** Ollama installed and running, with a model pulled.`;
const COMPOSER = 'textarea.message-input';
// Lesson 2's own "Try it" sentence.
const ASK = 'Create a project called Test, with a note called First note.';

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
    name: 'connect-a-model',
    title: `Connect a model.`,
    caption: `Click “Start fresh,” choose “Ollama,” then pick a model. Ollama needs no key. The model you choose here runs Guide, Pane’s help agent.`,
    action: async (tauriPage) => {
      await startFresh(tauriPage, 'ollama');
      await pickModel(tauriPage, MODEL_ID);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(PROVIDER)).toBe('ollama');
      expect((await tauriPage.textContent('.ob-connected'))?.trim()).toBe('Connected');
      expect(await tauriPage.inputValue(MODEL)).toBe(MODEL_ID);
      expect(await tauriPage.evaluate<boolean>(OPEN_DISABLED)).toBe(false);
      expect(await tauriPage.getByText('Open Pane', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-pane',
    title: `Open Pane.`,
    caption: `Click “Open Pane.” You land in the lessons.`,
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
  {
    name: 'next-lesson',
    title: `Move to the next lesson.`,
    caption: `Click “Next” to move on.`,
    action: async (tauriPage) => {
      await tauriPage.click(`${LESSON_BAR} .lesson-bar__next`);
      await tauriPage.waitForFunction(`document.querySelector('${LESSON_BAR}')?.textContent.includes('Lesson 2 of')`, 20000);
      await tauriPage.getByText('No projects yet', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent(LESSON_BAR)).toContain('Lesson 2 of');
      expect(await tauriPage.getByText('No projects yet', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'try-it',
    title: `Try it.`,
    caption: `Type the lesson’s “Try it” sentence and send it. Guide can make projects and notes when you ask.`,
    action: async (tauriPage) => {
      await tauriPage.fill(COMPOSER, ASK);
      await tauriPage.click('[aria-label="Send message"]');
      await tauriPage.waitForSelector('.tool-calls-toggle', 20000);
      await tauriPage.waitForSelector('[data-testid="note-title-input"]', 10000);
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent('.tool-calls-toggle'))?.trim()).toBe('Tools used (2)');
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe('First note');
      expect(await tauriPage.textContent('[data-testid="desk-band"]')).toContain('Test');
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'all-lessons',
    title: `See all the lessons.`,
    caption: `Click “All lessons” to see the list.`,
    fork: [
      { journey: 'memory-system', label: 'Memory System' },
      { journey: 'smart-features', label: 'Smart Features' },
      { journey: 'templates', label: 'Templates' },
      { journey: 'folders', label: 'Folders' },
    ],
    action: async (tauriPage) => {
      await tauriPage.getByText('All lessons', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="help-lesson"]', 10000);
    },
    check: async (tauriPage) => {
      const rows = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('[data-testid="help-lesson"]')).map((el) => el.textContent)`,
      );
      expect(rows[0]).toContain('Done');
      expect(rows[1]).toContain('You are here');
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'getting-started',
  title: 'Getting Started: What to Do First',
  docsSection: 'Getting started',
  prerequisite: PREREQUISITE,
  steps,
};

test('getting-started', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
