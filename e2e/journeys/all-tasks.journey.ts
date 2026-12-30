// #1410: "All Tasks", published as /docs/all-tasks.
//
// The card menu is opened by right-click (`_context_menu.ts`). No column is
// opened or closed, so no stored screen state is left behind.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const TITLE = '[data-testid="note-title-input"]';
const FILTER = 'select.filter-select';

function cards(tauriPage: TauriPage): Promise<[string | null, string][]> {
  return tauriPage.evaluate<[string | null, string][]>(
    `Array.from(document.querySelectorAll('.all-tasks-view .pane-card')).map((el) => [el.closest('.kanban-column').getAttribute('data-status'), el.querySelector('.card-title').textContent.trim()])`,
  );
}

const steps: JourneyStep[] = [
  {
    name: 'open-all-tasks',
    title: `Open All Tasks.`,
    caption: `Click “All Tasks” in the left menu. It shows your To Do, In Progress, Review, and Done tasks in one place. Once you have a favorite project, only favorite projects’ tasks show. Scroll sideways for more columns. “Done” starts collapsed.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('All Tasks').click();
      await tauriPage.waitForSelector('.all-tasks-view .pane-card', 10000);
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent('.task-count'))?.trim()).toBe('6 tasks');
      const shown = (await cards(tauriPage)).map(([, title]) => title);
      // Cards from two projects.
      expect(shown).toContain('Build the signup form');
      expect(shown).toContain('Send the proposal');
      expect(await tauriPage.isVisible('.all-tasks-view .kanban-column[data-status="done"].collapsed')).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'filter-by-priority',
    title: `Filter by priority.`,
    caption: `Pick a priority at the top to see only those tasks.`,
    action: async (tauriPage) => {
      await tauriPage.selectOption(FILTER, 'high');
      await tauriPage.waitForFunction(`document.querySelector('.task-count').textContent.trim() === '2 tasks'`, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(FILTER)).toBe('high');
      expect((await tauriPage.textContent('.task-count'))?.trim()).toBe('2 tasks');
      expect(await cards(tauriPage)).toEqual([
        ['todo', 'Send the proposal'],
        ['in_progress', 'Update the client site'],
      ]);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'open-a-task',
    title: `Open a task.`,
    caption: `Click a card to open its note. The back arrow returns you to All Tasks with your filter as you left it.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Send the proposal', { exact: true }).click();
      await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === 'Send the proposal'`, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Send the proposal');
      expect(await tauriPage.isVisible('[data-testid="desk-band-back"]')).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'right-click-a-card',
    title: `Right-click a card.`,
    caption: `Right-click a card to move it to another project or folder, or to delete it. Deleted tasks go to Trash.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="desk-band-back"]');
      await tauriPage.waitForSelector('.all-tasks-view .pane-card', 10000);
      await openContextMenu(tauriPage, '.all-tasks-view .kanban-column[data-status="todo"] .pane-card');
    },
    check: async (tauriPage) => {
      // Back kept the filter. Read in the page: the open menu's overlay covers it.
      expect(await tauriPage.evaluate<string>(`document.querySelector('${FILTER}').value`)).toBe('high');
      expect(await tauriPage.isVisible('.context-menu')).toBe(true);
      expect(
        await tauriPage.evaluate<string[]>(
          `Array.from(document.querySelectorAll('.context-menu .context-item')).map((el) => el.textContent.trim())`,
        ),
      ).toEqual(['Move to...', 'Delete']);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'all-tasks',
  title: 'All Tasks',
  docsSection: 'Using Pane',
  steps,
};

test('all-tasks', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
