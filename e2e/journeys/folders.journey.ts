// #1409: "Folders", published as /docs/folders.
//
// The folder tab and card menus are opened by right-click (`_context_menu.ts`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';

function tabNames(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('[role="tablist"] [role="tab"] .folder-tab-name')).map((el) => el.textContent.trim())`,
  );
}

function cardTitles(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.pane-card .card-title')).map((el) => el.textContent.trim()).sort()`,
  );
}

const steps: JourneyStep[] = [
  {
    name: 'open-the-board',
    title: `Open a project.`,
    caption: `From Home, open the left menu and click your project. The tabs across the top are its folders. Use one folder for each stream of work. The columns are Cabinet, To Do, In Progress, Review, and Done; scroll sideways to see them all. The Cabinet holds notes that are not tasks.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText('App Launch', { exact: true }).waitFor(10000);
      await tauriPage.getByText('App Launch', { exact: true }).click();
      await tauriPage.waitForSelector('[role="tab"][title="Marketing"]', 10000);
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="folder-tabs"]')).toBe(true);
      expect((await tabNames(tauriPage)).sort()).toEqual(['All cards', 'Development', 'General', 'Marketing']);
      for (const status of ['cabinet', 'todo', 'in_progress', 'review', 'done']) {
        expect(await tauriPage.isVisible(`.kanban-column[data-status="${status}"]`)).toBe(true);
      }
    },
  },
  {
    name: 'open-a-folder',
    title: `Open a folder.`,
    caption: `Click a folder’s tab to see only what is in it. “All cards” shows everything again.`,
    action: async (tauriPage) => {
      await tauriPage.click('[role="tab"][title="Marketing"]');
      await tauriPage.waitForSelector('[role="tab"][title="Marketing"][aria-selected="true"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[role="tab"][title="Marketing"][aria-selected="true"]')).toBe(true);
      expect(await tauriPage.isVisible('[data-testid="kanban-board"]')).toBe(true);
      expect(await cardTitles(tauriPage)).toEqual([
        'Check the pricing page',
        'Plan the demo video',
        'Write the launch post',
      ]);
    },
  },
  {
    name: 'add-a-folder',
    title: `Add a folder.`,
    caption: `Click the “+” after the last tab and name your folder.`,
    action: async (tauriPage) => {
      await tauriPage.click('[aria-label="New folder"]');
      await tauriPage.waitForSelector('.prompt-input', 10000);
      await tauriPage.fill('.prompt-input', 'Design');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.prompt-modal')).toBe(true);
      expect(await tauriPage.inputValue('.prompt-input')).toBe('Design');
    },
  },
  {
    name: 'right-click-a-folder',
    title: `Right-click a folder.`,
    caption: `Click “Create,” then right-click a folder’s tab to rename or delete it. Your project’s default folder cannot be deleted.`,
    action: async (tauriPage) => {
      await tauriPage.click('.prompt-modal .action-btn');
      await tauriPage.waitForSelector('[role="tab"][title="Design"]', 10000);
      await openContextMenu(tauriPage, '[role="tab"][title="Design"]');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[aria-label="Folder actions"]')).toBe(true);
      const items = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('[aria-label="Folder actions"] [role="menuitem"]')).map((el) => el.textContent.trim())`,
      );
      expect(items).toEqual(['Edit Name', 'Delete Folder']);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'rename-the-folder',
    title: `Rename it.`,
    caption: `Choose “Edit Name,” type the new name, and click “Rename.”`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Edit Name', { exact: true }).click();
      await tauriPage.waitForSelector('.prompt-input', 10000);
      await tauriPage.fill('.prompt-input', 'Brand');
      await tauriPage.click('.prompt-modal .action-btn');
      await tauriPage.waitForSelector('[role="tab"][title="Brand"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[role="tab"][title="Brand"]')).toBe(true);
      expect(await tauriPage.isVisible('.prompt-modal')).toBe(false);
      expect(await tabNames(tauriPage)).not.toContain('Design');
    },
  },
  {
    name: 'move-a-card',
    title: `Move a card.`,
    caption: `Right-click a card and choose “Move to...” to send it to another folder, or to another project.`,
    action: async (tauriPage) => {
      await tauriPage.click('[role="tab"][data-all-cards]');
      await tauriPage.getByText('Check the pricing page', { exact: true }).waitFor(10000);
      await openContextMenu(tauriPage, '.pane-card .card-title', 'Check the pricing page');
      await tauriPage.getByText('Move to...', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="card-menu-move-list"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="card-menu-move-list"]')).toBe(true);
      const list = await tauriPage.textContent('[data-testid="card-menu-move-list"]');
      expect(list).toContain('Development');
      expect(list).toContain('Brand');
      expect(list).toContain('Client Work');
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'move-from-the-note',
    title: `Or move it from inside the note.`,
    caption: `Open a note and click the folder name at the top, then pick another folder in the same project.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Check the pricing page', { exact: true }).click();
      await tauriPage.waitForSelector('.folder-pill', 10000);
      await tauriPage.click('.folder-pill');
      await tauriPage.waitForSelector('.folder-picker-dropdown', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.folder-picker-dropdown')).toBe(true);
      expect(await tauriPage.isVisible('.folder-pill')).toBe(true);
      const offered = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('.folder-picker-dropdown .folder-picker-name')).map((el) => el.textContent.trim()).sort()`,
      );
      expect(offered).toEqual(['Brand', 'Development', 'General', 'Marketing']);
    },
  },
];

const journey: Journey = {
  name: 'folders',
  title: 'Folders',
  docsSection: 'Using Pane',
  steps,
};

test('folders', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
