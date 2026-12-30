// #1410: "Home Chat", published as /docs/home-chat.
//
// The stand-in AI answers this walkthrough's one request with two tool calls
// (`_mock_ollama_reply.mjs`), so the project and the task are made by the app's
// own tools. No other seed data is asked for.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;
const SIDEBAR = '[data-testid="sidebar"]';
const COMPOSER = 'textarea.message-input';
const ASK = 'Create a project called Garden Plan, and add a task due today to order seeds.';
const FACT = 'The garden beds get planted in April.';
const SHEET = '[data-testid="ns-sheet"]';

const steps: JourneyStep[] = [
  {
    name: 'ask-from-home',
    title: `Ask from Home.`,
    caption: `Click “Home” and type what you want in the chat. Home is where your AI can create projects. A project’s chat changes things only in its own project.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.waitForSelector(COMPOSER, 10000);
      await tauriPage.fill(COMPOSER, ASK);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(COMPOSER)).toBe(ASK);
      // Nothing sent yet: the chat holds no message of ours.
      expect(await tauriPage.evaluate<number>(`document.querySelectorAll('.message.user').length`)).toBe(0);
      // The whole window, so Home is in the picture.
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'it-does-the-work',
    title: `It does the work.`,
    caption: `Send it. The reply arrives under your message, with a “Tools used” line and the model that answered below it. What your AI made opens on the right.`,
    action: async (tauriPage) => {
      await tauriPage.click('[aria-label="Send message"]');
      await tauriPage.waitForSelector('.tool-calls-toggle', 20000);
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent('.tool-calls-toggle'))?.trim()).toBe('Tools used (2)');
      expect(await tauriPage.textContent('.message.assistant .message-content')).toContain('I made the Garden Plan project');
      expect((await tauriPage.textContent('.message.assistant .model-label'))?.trim()).not.toBe('');
      expect(await tauriPage.inputValue('[data-testid="note-title-input"]')).toBe('Order seeds');
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'see-the-tools',
    title: `See the tools.`,
    caption: `Click “Tools used” to see each one and what it did.`,
    action: async (tauriPage) => {
      await tauriPage.click('.tool-calls-toggle');
      await tauriPage.waitForSelector('.tool-calls-section.expanded .tool-call-item', 10000);
    },
    check: async (tauriPage) => {
      const names = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('.tool-calls-section.expanded .tool-call-name')).map((el) => el.textContent.trim().split('(')[0])`,
      );
      expect(names).toEqual(['create_project', 'create_note']);
      // Both ran: neither result is an error.
      const results = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('.tool-calls-section.expanded .tool-call-result')).map((el) => el.textContent.trim())`,
      );
      expect(results.map((r) => r.includes("Created"))).toEqual([true, true]);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'find-what-it-made',
    title: `Find what it made.`,
    caption: `Open the left menu and click the new project. A project your AI makes is added to your favorites, so it is already listed there.`,
    fork: [{ journey: 'projects', label: 'Projects' }],
    action: async (tauriPage) => {
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText('Garden Plan', { exact: true }).waitFor(10000);
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.project-item .project-label')).find((el) => el.textContent.trim() === 'Garden Plan').click()`,
      );
      await tauriPage.waitForSelector('.kanban-column[data-status="todo"] .pane-card', 10000);
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
    },
    check: async (tauriPage) => {
      expect(
        await tauriPage.evaluate<string[]>(
          `Array.from(document.querySelectorAll('.kanban-column[data-status="todo"] .card-title')).map((el) => el.textContent.trim())`,
        ),
      ).toEqual(['Order seeds']);
      expect(await tauriPage.textContent('[data-testid="desk-band"]')).toContain('Garden Plan');
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'save-to-memory',
    title: `Save something to memory.`,
    caption: `Back on Home, click the disk icon under a reply. Write the fact you want remembered and pick its category. Click “Save” to keep it.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.waitForSelector('.message.assistant .save-memory-btn', 10000);
      await tauriPage.click('.message.assistant .save-memory-btn');
      await tauriPage.waitForSelector('.save-memory-input', 10000);
      await tauriPage.fill('.save-memory-input', FACT);
      await tauriPage.selectOption('.save-memory-select', 'goal');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.save-memory-modal')).toBe(true);
      expect(await tauriPage.inputValue('.save-memory-input')).toBe(FACT);
      expect(await tauriPage.inputValue('.save-memory-select')).toBe('goal');
    },
  },
  {
    name: 'start-another-session',
    title: `Start another session.`,
    caption: `Click “New session” above the chat and give it a name. Keep one session for each kind of work, so each has its own context.`,
    fork: [{ journey: 'captain-and-crew', label: 'Captain and crew' }],
    action: async (tauriPage) => {
      await tauriPage.click('.save-memory-close');
      await tauriPage.click('[data-testid="ss-new-line"]');
      await tauriPage.waitForSelector(SHEET, 10000);
      await tauriPage.fill('[data-testid="ns-name"]', 'Launch marketing');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(SHEET)).toBe(true);
      expect(await tauriPage.inputValue('[data-testid="ns-name"]')).toBe('Launch marketing');
      // The whole window, so "New session" and "Home" are not cropped.
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'switch-between-sessions',
    title: `Switch between sessions.`,
    caption: `Click “Start session,” then click the session name above the chat to see your sessions and switch between them.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="ns-start-btn"]');
      await tauriPage.waitForFunction(
        `!document.querySelector('${SHEET}') && document.querySelector('[data-testid="ss-trigger"]')?.textContent.includes('Launch marketing')`,
        10000,
      );
      await tauriPage.click('[data-testid="ss-trigger"]');
      await tauriPage.waitForSelector('[data-testid="ss-panel"] .ss-row', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="ss-panel"]')).toBe(true);
      const rows = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('[data-testid="ss-panel"] .ss-row')).map((el) => el.textContent.trim())`,
      );
      expect(rows.length).toBe(2);
      expect(rows.some((r) => r.includes('Launch marketing'))).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'home-chat',
  title: 'Home Chat',
  docsSection: 'Using Pane',
  prerequisite: PREREQUISITE,
  steps,
};

test('home-chat', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
