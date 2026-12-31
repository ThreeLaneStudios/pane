// #1411: "Connections", published as /docs/connections.
//
// `Team Tracker` is an invented service. The runner starts a stand-in for it
// (`mock-mcp.mjs`), which a debug build in test mode reaches at the reserved
// address used here (§41.3). Pane's own code adds it, checks the key, reads its
// tools, calls them, and refuses the background job's call. The stand-in AI only
// picks which tool to ask for (`_mock_ollama_reply.mjs`). The seed is one weekly
// job (`connection-job-seeded`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;
const COMPOSER = 'textarea.message-input';
const NAME = 'Team Tracker';
const ADDRESS = 'https://mcp.example.com/mcp';
// Made up: the one key the stand-in service accepts.
const KEY = 'demo-key-not-a-real-key';
const ASK = 'What is open in Team Tracker?';
const JOB = 'Ask about the venue';
const DETAIL = '[data-testid="connection-detail"]';
const TOOLS = '[data-testid="tools-list"]';
const CARD = '[data-testid="consent-card"]';
const ACTIVITY = '[data-testid="activity-list"]';

async function openConnections(tauriPage: TauriPage): Promise<void> {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.evaluate(
    `Array.from(document.querySelectorAll('.seg-btn')).find((el) => el.textContent.trim() === 'Connections').click()`,
  );
}

/** The trimmed text of every match, in page order. */
function texts(tauriPage: TauriPage, selector: string): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).map((el) => el.textContent.trim())`,
  );
}

const steps: JourneyStep[] = [
  {
    name: 'open-connections',
    title: `Open Connections.`,
    caption: `In “Settings,” open “Connections.” A connection lets your agents use another service’s tools. Only you can add, change, or remove one.`,
    action: async (tauriPage) => {
      await openConnections(tauriPage);
      await tauriPage.waitForSelector('[data-testid="connections-empty-state"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('[data-testid="connections-panel"] .description')).toContain(
        'Only you can add, change, or remove a connection.',
      );
      expect(await tauriPage.isVisible('[data-testid="add-connection-btn-empty"]')).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="connections-panel"] .description')).toBe(true);
    },
  },
  {
    name: 'add-a-connection',
    title: `Add a connection.`,
    caption: `Click “Add connection.” Type a name and the service’s MCP address, which must start with https. Then click “Continue.”`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="add-connection-btn-empty"]');
      await tauriPage.waitForSelector('[data-testid="add-connection-dialog"]', 10000);
      await tauriPage.fill('[data-testid="add-connection-name-input"]', NAME);
      await tauriPage.fill('[data-testid="add-connection-address-input"]', ADDRESS);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[data-testid="add-connection-name-input"]')).toBe(NAME);
      expect(await tauriPage.inputValue('[data-testid="add-connection-address-input"]')).toBe(ADDRESS);
      expect(await tauriPage.isVisible('[data-testid="add-connection-dialog"]')).toBe(true);
    },
  },
  {
    name: 'give-it-a-key',
    title: `Give it a key.`,
    caption: `If the service needs a key, paste it and click “Save and test.” Pane saves it to your system keychain. If the service uses sign-in instead, Pane shows a “Sign in with your browser” button.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="add-connection-continue-btn"]');
      await tauriPage.waitForSelector('[data-testid="add-connection-key-dialog"]', 15000);
      await tauriPage.fill('[data-testid="add-connection-key-input"]', KEY);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('[data-testid="add-connection-key-dialog"] .dialog-title')).toBe(`${NAME} needs a key`);
      expect((await tauriPage.inputValue('[data-testid="add-connection-key-input"]')).length).toBe(KEY.length);
      // Masked: the key itself is never in the picture.
      expect(await tauriPage.getAttribute('[data-testid="add-connection-key-input"]', 'type')).toBe('password');
      expect(await tauriPage.isVisible('[data-testid="add-connection-key-dialog"]')).toBe(true);
    },
  },
  {
    name: 'connected',
    title: `See what it can do.`,
    caption: `Pane tests the key and finds the service’s tools. Reads only look, Acts create or change things, and Deletes remove or overwrite things. All are on, and any agent in any session can use them.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="add-connection-save-btn"]');
      await tauriPage.waitForSelector('[data-testid="add-connection-done-dialog"]', 20000);
    },
    check: async (tauriPage) => {
      const done = '[data-testid="add-connection-done-dialog"]';
      expect(await tauriPage.textContent(`${done} .success-notice`)).toBe('The key worked. Pane found 6 tools.');
      expect(await texts(tauriPage, `${done} .stat-card`)).toEqual(['3Reads', '2Acts', '1Deletes']);
      expect(await tauriPage.isVisible(done)).toBe(true);
    },
  },
  {
    name: 'choose-the-tools',
    title: `Choose the tools.`,
    caption: `Click “Review tools.” Change a tool’s label, or turn off a tool you don’t want agents to use. “Disconnect,” at the top of the page, removes the connection and its key.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="add-connection-review-tools-btn"]');
      await tauriPage.waitForSelector(TOOLS, 10000);
      await tauriPage.click(`${TOOLS} [aria-label^="Allow agents to use Delete task"]`);
      await tauriPage.waitForSelector(`${TOOLS} [aria-label^="Allow agents to use Delete task"][aria-checked="false"]`, 10000);
      // The tools are below the connection's own switches.
      await tauriPage.evaluate(
        `document.querySelector('${DETAIL} .section-header').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      const rows = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('${TOOLS} .tool-row')).map((row) => [row.querySelector('.tool-raw').textContent.trim(), row.querySelector('select').value, row.querySelector('[role="switch"]').getAttribute('aria-checked')].join(' '))`,
      );
      expect(rows.sort()).toEqual([
        'add_comment acts true',
        'create_task acts true',
        'delete_task deletes false',
        'get_task reads true',
        'list_tasks reads true',
        'search_comments reads true',
      ]);
      expect(await tauriPage.isVisible(TOOLS)).toBe(true);
    },
  },
  {
    name: 'ask-in-chat',
    title: `Ask in chat.`,
    caption: `Ask for what you need. Click “Tools used” under the reply to see which tool ran. In chat, Pane doesn’t ask you before a tool runs.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.waitForSelector(COMPOSER, 10000);
      await tauriPage.fill(COMPOSER, ASK);
      await tauriPage.click('[aria-label="Send message"]');
      await tauriPage.waitForSelector('.tool-calls-toggle', 20000);
      await tauriPage.click('.tool-calls-toggle');
      await tauriPage.waitForSelector('.tool-calls-section.expanded .tool-call-item', 10000);
    },
    check: async (tauriPage) => {
      // Said only when the service's own answer reached the model.
      expect(await tauriPage.textContent('.message.assistant:last-of-type .message-content')).toContain('Book the venue');
      const [used, ...more] = await texts(tauriPage, '.tool-calls-section.expanded .tool-call-item');
      expect(more).toEqual([]);
      expect(used).toContain('✅ connection_tool_call(team-tracker__list_tasks)');
      expect(await tauriPage.isVisible('.tool-calls-section.expanded')).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'background-jobs-ask',
    title: `Background jobs ask before they act.`,
    caption: `In “Jobs,” click “Run now,” then “Review.” A job that needs an Acts tool asks in its own session. “Allow” lets all background jobs use Acts tools there, and “Not now” keeps them blocked. Jobs can never use Deletes tools.`,
    fork: [{ journey: 'schedule-a-job', label: 'Schedule a job' }],
    action: async (tauriPage) => {
      await tauriPage.click('.nav-item[title="Jobs"]');
      await tauriPage.waitForSelector('[data-testid="scheduled-row"]', 10000);
      await tauriPage.click('[data-testid="scheduled-row"] [title="Run now"]');
      await tauriPage.waitForSelector('[data-testid="scheduled-row"] .review', 30000);
      await tauriPage.click('[data-testid="scheduled-row"] .review');
      await tauriPage.waitForSelector(CARD, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('[data-testid="consent-card-title"]')).toBe(`${JOB} needs your OK`);
      expect(await tauriPage.textContent('[data-testid="consent-card-body"]')).toContain('add_comment');
      expect(await texts(tauriPage, `${CARD} .cc-btn`)).toEqual([`Allow for ${NAME}`, 'Not now']);
      expect(await tauriPage.isVisible(CARD)).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'see-recent-activity',
    title: `See recent activity.`,
    caption: `Back in “Connections,” open the connection and scroll to “Recent activity.” It shows the latest 50 calls: the tool, the agent, and whether it worked, but never what was sent or returned.`,
    action: async (tauriPage) => {
      await openConnections(tauriPage);
      await tauriPage.waitForSelector('[data-testid="connection-row"]', 10000);
      await tauriPage.click('[data-testid="connection-row"]');
      await tauriPage.waitForSelector(ACTIVITY, 10000);
      // Recent activity is below the tools.
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('${DETAIL} .section-header')).pop().scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      const rows = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('${ACTIVITY} .activity-row')).map((row) => [row.querySelector('.tool-raw').textContent.trim(), row.querySelector('.activity-agent').textContent.trim().split(' ')[0], row.querySelector('.pill').textContent.trim()].join(' '))`,
      );
      expect(rows).toEqual(['add_comment Scout Refused', 'list_tasks Scout OK']);
      expect(await tauriPage.isVisible(ACTIVITY)).toBe(true);
      expect(await tauriPage.isVisible(DETAIL)).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'connections',
  title: 'Connections',
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('connections', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
