// #1411: "Smart Features and Semantic Search", published as
// /docs/smart-features.
//
// Starts with Ollama connected and Smart Features unset. The stand-in AI is
// reached at `localhost`, where it also lists a smaller chat model and an
// embedding model (`ollama-local-endpoint`); it answers the classifier YES for
// the one question asked here, and returns vectors for indexing.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;
const COMPOSER = 'textarea.message-input';
const QUESTION = 'Is Tokyo in Japan?';
const SMALL = 'llama3.2:1b';
const LARGE = 'llama3.2';
const EMBED = 'nomic-embed-text';
const SMART = '.section:has([data-testid="smart-features-status-dot"])';
const SEMANTIC = '.section[data-walk="semantic"]';

/** The Semantic Search card carries no test id, so it is marked by its title. */
async function markSemantic(tauriPage: TauriPage): Promise<void> {
  await tauriPage.evaluate(
    `Array.from(document.querySelectorAll('.section-title')).find((el) => el.textContent.trim() === 'SEMANTIC SEARCH').closest('.section').setAttribute('data-walk', 'semantic')`,
  );
}

/** Marks the model picker of the row labelled `label` inside `section`. */
async function markPicker(tauriPage: TauriPage, section: string, label: string, name: string): Promise<string> {
  await tauriPage.evaluate(
    `Array.from(document.querySelectorAll('${section} .form-row')).find((row) => row.querySelector('.form-row-label')?.textContent.trim() === '${label}').querySelector('input').setAttribute('data-walk', '${name}')`,
  );
  return `input[data-walk="${name}"]`;
}

async function pickModel(tauriPage: TauriPage, input: string, model: string): Promise<void> {
  await tauriPage.focus(input);
  await tauriPage.waitForSelector(`[data-testid="model-option-${model}"]`, 10000);
  await tauriPage.dispatchEvent(`[data-testid="model-option-${model}"]`, 'mousedown');
}

const steps: JourneyStep[] = [
  {
    name: 'choose-the-provider',
    title: `Choose a provider for Smart Features.`,
    caption: `In “Settings,” open “AI.” Under “Smart Features,” pick OpenRouter, Anthropic, Venice, or Ollama. For Ollama, check the endpoint and click “Save & Test Connection.” Read the note about small models.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.seg-btn')).find((el) => el.textContent.trim() === 'AI').click()`,
      );
      await tauriPage.waitForSelector(`${SMART} select.select-input`, 10000);
      await tauriPage.selectOption(`${SMART} select.select-input`, 'ollama');
      await tauriPage.fill(`${SMART} input[placeholder="http://localhost:11434"]`, 'http://localhost:11434');
      await tauriPage.click(`${SMART} button.btn-primary`);
      await tauriPage.waitForSelector('[data-testid="smart-features-status-dot"].green', 20000);
      await tauriPage.waitForSelector(`${SMART} input[placeholder^="Search models"]`, 10000);
      // The dot turns green before the result line is drawn.
      await tauriPage.waitForFunction(
        `document.querySelector('${SMART}').innerText.includes('Connected to Ollama')`,
        20000,
      );
      // Smart Features is below the provider cards.
      await tauriPage.evaluate(`document.querySelector('${SMART}').scrollIntoView({ block: 'start' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(`${SMART} select.select-input`)).toBe('ollama');
      const shown = await tauriPage.evaluate<string>(`document.querySelector('${SMART}').innerText`);
      expect(shown).toContain('Connected to Ollama');
      expect(shown).toContain('Models under 14B parameters');
      expect(await tauriPage.isVisible(`${SMART} select.select-input`)).toBe(true);
    },
  },
  {
    name: 'pick-the-models',
    title: `Pick the models.`,
    caption: `“Smart Routing Model” answers simple messages, “Extraction Model” picks facts out of your chats, and “Rerank Model” can re-order what your agents’ searches find once you turn reranking on (the last step).`,
    action: async (tauriPage) => {
      const routing = await markPicker(tauriPage, SMART, 'Smart Routing Model', 'routing');
      await pickModel(tauriPage, routing, SMALL);
      const extraction = await markPicker(tauriPage, SMART, 'Extraction Model', 'extraction');
      await pickModel(tauriPage, extraction, LARGE);
      const rerank = await markPicker(tauriPage, SMART, 'Rerank Model', 'rerank');
      await pickModel(tauriPage, rerank, SMALL);
      await tauriPage.evaluate(`document.querySelector('${SMART}').scrollIntoView({ block: 'start' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('input[data-walk="routing"]')).toContain(SMALL);
      expect(await tauriPage.inputValue('input[data-walk="extraction"]')).toContain(LARGE);
      expect(await tauriPage.inputValue('input[data-walk="rerank"]')).toContain(SMALL);
      expect(await tauriPage.isVisible('input[data-walk="rerank"]')).toBe(true);
    },
  },
  {
    name: 'ask-something-simple',
    title: `Ask something simple.`,
    caption: `On “Home,” a short question that needs no tools can go to the smaller model. The name under the reply shows which model answered. Longer asks, tool requests, and long chats use your agent’s model.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.waitForSelector(COMPOSER, 10000);
      await tauriPage.fill(COMPOSER, QUESTION);
      await tauriPage.click('[aria-label="Send message"]');
      await tauriPage.waitForSelector('.message.assistant .model-label', 30000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('.message.assistant:last-of-type .message-content')).toContain('capital of Japan');
      expect((await tauriPage.textContent('.message.assistant:last-of-type .model-label'))?.trim()).toBe(SMALL);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'turn-on-semantic-search',
    title: `Turn on semantic search.`,
    caption: `Back in “Settings” under “AI,” scroll further down, turn on “Enable semantic search,” then pick a provider and an embedding model. Your agents’ searches can then match by meaning. The app’s own search box matches words.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.seg-btn')).find((el) => el.textContent.trim() === 'AI').click()`,
      );
      await tauriPage.waitForFunction(
        `Array.from(document.querySelectorAll('.section-title')).some((el) => el.textContent.trim() === 'SEMANTIC SEARCH')`,
        10000,
      );
      await markSemantic(tauriPage);
      await tauriPage.click(`${SEMANTIC} input[type="checkbox"]`);
      await tauriPage.waitForSelector(`${SEMANTIC} select.select-input`, 10000);
      await tauriPage.selectOption(`${SEMANTIC} select.select-input`, 'ollama');
      await tauriPage.waitForSelector(`${SEMANTIC} input[placeholder^="Search models"]`, 10000);
      const embedding = await markPicker(tauriPage, SEMANTIC, 'Embedding model', 'embedding');
      await pickModel(tauriPage, embedding, EMBED);
      await tauriPage.evaluate(`document.querySelector('${SEMANTIC}').scrollIntoView({ block: 'start' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(`${SEMANTIC} select.select-input`)).toBe('ollama');
      expect(await tauriPage.inputValue('input[data-walk="embedding"]')).toContain(EMBED);
      expect(await tauriPage.textContent(SEMANTIC)).toContain('Off — not indexed');
      expect(await tauriPage.isVisible(SEMANTIC)).toBe(true);
    },
  },
  {
    name: 'index-your-work',
    title: `Index your notes.`,
    caption: `Click “Save & Test.” Pane indexes your notes, facts, and chats, and shows “Ready” with how many of each.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Save & Test', { exact: true }).click();
      await tauriPage.waitForFunction(
        `/chats indexed/.test(document.querySelector('${SEMANTIC}').textContent)`,
        30000,
      );
      await tauriPage.evaluate(`document.querySelector('${SEMANTIC}').scrollIntoView({ block: 'start' })`);
    },
    check: async (tauriPage) => {
      const text = (await tauriPage.textContent(SEMANTIC)) ?? '';
      expect(text).toContain('Ready');
      const counts = text.match(/(\d+) notes · (\d+) facts · (\d+) chats indexed/);
      expect(counts).not.toBeNull();
      for (const count of counts!.slice(1)) expect(Number(count)).toBeGreaterThan(0);
      expect(await tauriPage.isVisible(SEMANTIC)).toBe(true);
    },
  },
  {
    name: 'tune-recall',
    title: `Tune what gets recalled.`,
    caption: `In “Memories,” turn on “AI-powered reranking” to re-order your agents’ search results with the Rerank Model. The sliders set how much recent memories count when a search asks about time, and how much facts outrank chats.`,
    fork: [{ journey: 'memory-system', label: 'Memory System' }],
    action: async (tauriPage) => {
      await tauriPage.getByText('Memories', { exact: true }).click();
      await tauriPage.waitForSelector('.toggle', 10000);
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.form-row')).find((row) => row.querySelector('.form-row-label')?.textContent.trim() === 'AI-powered reranking').querySelector('.toggle').setAttribute('data-walk', 'reranking')`,
      );
      await tauriPage.click('.toggle[data-walk="reranking"]');
      await tauriPage.waitForSelector('.toggle[data-walk="reranking"].on', 10000);
      // The search settings, from their title down.
      await tauriPage.evaluate(
        `document.querySelector('.toggle[data-walk="reranking"]').closest('.section').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.toggle[data-walk="reranking"].on')).toBe(true);
      expect(
        await tauriPage.evaluate<string>(`document.querySelector('.toggle[data-walk="reranking"]').closest('.section').innerText`),
      ).toContain(`Rerank model: ${SMALL}`);
      expect(await tauriPage.isVisible('.slider')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'smart-features',
  title: 'Smart Features and Semantic Search',
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('smart-features', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
