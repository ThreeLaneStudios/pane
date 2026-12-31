// #1411: "Memory System", published as /docs/memory-system.
//
// Starts from a project with a few facts (`memory-facts-seeded`) and an
// Extraction Model set (`ollama-extraction-on`). The stand-in AI answers the
// one sentence sent here, and the extraction request it sets off
// (`_mock_ollama_reply.mjs`), so the fact is picked out and filed by the app's
// own worker and router.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI, and pick an Extraction Model under Smart Features there.`;
const SIDEBAR = '[data-testid="sidebar"]';
const COMPOSER = 'textarea.message-input';
const PROJECT = 'Weekly Newsletter';
const SAY = 'We decided the newsletter goes out every Friday.';
const FACT = 'The newsletter goes out every Friday.';
const OWN_FACT = 'Issues are sent before nine in the morning.';
const TOAST_BUTTON = 'button[title="Dismiss and remove this memory"]';
const NEW_ROW = '.fact-row:first-child';

function factTexts(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.fact-text')).map((el) => el.textContent.trim())`,
  );
}

const steps: JourneyStep[] = [
  {
    name: 'say-something-worth-keeping',
    title: `Say something worth remembering.`,
    caption: `Open a project and tell its chat something that matters. Pane picks the fact out of the conversation, and a “Remembered” note appears for a few seconds.`,
    action: async (tauriPage) => {
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText(PROJECT, { exact: true }).waitFor(10000);
      await tauriPage.getByText(PROJECT, { exact: true }).click();
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.waitForSelector('[data-testid="kanban-board"]', 10000);
      await tauriPage.waitForSelector(COMPOSER, 10000);
      // The project's chat opens with the agent's greeting; speak after it.
      await tauriPage.waitForSelector('.message.assistant', 30000);
      await tauriPage.fill(COMPOSER, SAY);
      await tauriPage.click('[aria-label="Send message"]');
      await tauriPage.waitForSelector(TOAST_BUTTON, 30000);
    },
    check: async (tauriPage) => {
      expect(
        await tauriPage.evaluate<string>(`document.querySelector('${TOAST_BUTTON}').parentElement.innerText`),
      ).toContain(`Remembered: ${FACT}`);
      expect(await tauriPage.textContent('.message.user .message-content')).toContain(SAY);
      expect(await tauriPage.isVisible(TOAST_BUTTON)).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'see-what-was-kept',
    title: `See what was kept.`,
    caption: `Open “Settings,” then “Memories.” Every fact is listed here. Search them, or filter by category.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('Memories', { exact: true }).click();
      await tauriPage.waitForSelector('.fact-row', 10000);
      // The list is below the search quality settings.
      await tauriPage.evaluate(
        `document.querySelector('.fact-filters').closest('.section').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      const facts = await factTexts(tauriPage);
      expect(facts[0]).toBe(FACT);
      expect(facts).toHaveLength(5);
      expect(await tauriPage.isVisible('.fact-filters')).toBe(true);
      expect(await tauriPage.isVisible(NEW_ROW)).toBe(true);
    },
  },
  {
    name: 'edit-or-delete-a-fact',
    title: `Edit or delete a fact.`,
    caption: `Click the pencil to change a fact, then “Save.” The × beside it deletes the fact, after asking.`,
    action: async (tauriPage) => {
      await tauriPage.click(`${NEW_ROW} button[title="Edit"]`);
      await tauriPage.waitForSelector('.fact-edit-textarea', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('.fact-edit-textarea')).toBe(FACT);
      expect(await tauriPage.isVisible('.fact-edit-actions')).toBe(true);
    },
  },
  {
    name: 'the-daily-log',
    title: `Read the daily log.`,
    caption: `Click “Daily Logs” and open today’s entry. Pane notes there each fact it saves from your chats, with the time.`,
    action: async (tauriPage) => {
      await tauriPage.click('.fact-edit-actions button:nth-of-type(2)');
      await tauriPage.getByText('Daily Logs', { exact: true }).click();
      await tauriPage.waitForSelector('.log-card', 10000);
      await tauriPage.click('.log-card');
      await tauriPage.waitForSelector('.log-viewer-content', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('.log-viewer-content')).toContain(FACT);
      expect(await tauriPage.isVisible('.log-viewer-content')).toBe(true);
    },
  },
  {
    name: 'project-memory',
    title: `Find project memory.`,
    caption: `Right-click a project and choose “Project Settings.” Its “Memory” card holds the goals, facts, and decisions Pane kept about that project.`,
    action: async (tauriPage) => {
      await tauriPage.hover(SIDEBAR);
      await tauriPage.waitForSelector('.project-name-link', 10000);
      await openContextMenu(tauriPage, '.project-item', PROJECT);
      await tauriPage.getByText('Project Settings', { exact: true }).click();
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.waitForSelector('.memory-content', 10000);
      // The Memory card is the last one on the page.
      await tauriPage.evaluate(
        `document.querySelector('.memory-content').closest('.card').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('.memory-content')).toContain(FACT);
      expect(await tauriPage.isVisible('.memory-content')).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'save-one-yourself',
    title: `Save one yourself.`,
    caption: `Click the disk icon under a reply. Write the fact as you want it kept, pick its category, and click “Save.”`,
    fork: [{ journey: 'smart-features', label: 'Smart features and semantic search' }],
    action: async (tauriPage) => {
      // The disk under the latest reply; the greeting above it has one too.
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.message.assistant')).pop().querySelector('.save-memory-btn').setAttribute('data-walk', 'save')`,
      );
      await tauriPage.click('.save-memory-btn[data-walk="save"]');
      await tauriPage.waitForSelector('.save-memory-input', 10000);
      await tauriPage.fill('.save-memory-input', OWN_FACT);
      await tauriPage.selectOption('.save-memory-select', 'preference');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('.save-memory-modal')).toContain('Noted. The newsletter goes out every Friday.');
      expect(await tauriPage.isVisible('.save-memory-modal')).toBe(true);
      expect(await tauriPage.inputValue('.save-memory-input')).toBe(OWN_FACT);
      expect(await tauriPage.inputValue('.save-memory-select')).toBe('preference');
      // No note is open behind the window.
      expect(await tauriPage.isVisible('[data-testid="note-title-input"]')).toBe(false);
    },
  },
];

const journey: Journey = {
  name: 'memory-system',
  title: 'Memory System',
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('memory-system', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
