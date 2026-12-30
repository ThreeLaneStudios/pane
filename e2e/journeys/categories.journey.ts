// #1409: "Categories", published as /docs/categories.
//
// The left menu is opened by pointing at it, which is not remembered, and the
// last step opens every group again, so no stored screen state is left behind.
// The project menus are opened by right-click (`_context_menu.ts`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';

/** The group headers as the left menu draws them, with their open state. */
function groups(tauriPage: TauriPage): Promise<[string, string | null][]> {
  return tauriPage.evaluate<[string, string | null][]>(
    `Array.from(document.querySelectorAll('.ps-cat')).map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-expanded')])`,
  );
}

function projectNames(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.project-item .project-label')).map((el) => el.textContent.trim())`,
  );
}

async function addCategory(tauriPage: TauriPage, name: string, color: string): Promise<void> {
  await tauriPage.fill('input[type="color"]', color);
  await tauriPage.fill('[placeholder="Category name"]', name);
  await tauriPage.click('.form-row-right:has([placeholder="Category name"]) button');
  await tauriPage.getByText(name, { exact: true }).waitFor(10000);
}

const steps: JourneyStep[] = [
  {
    name: 'add-categories',
    title: `Add categories.`,
    caption: `Open Settings. On the General tab, under Categories, type a name, pick a color, and click “Add.” Here we add “Work” and “Personal.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.waitForSelector('[placeholder="Category name"]', 10000);
      await addCategory(tauriPage, 'Work', '#00e4e4');
      await addCategory(tauriPage, 'Personal', '#ff8c00');
      // Keep the data folder path above the list out of the picture.
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.section-title')).find((el) => el.textContent.trim() === 'CATEGORIES').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Work', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Personal', { exact: true }).isVisible()).toBe(true);
      const colors = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('.cat-row .cat-dot')).map((el) => el.style.background)`,
      );
      expect(new Set(colors).size).toBe(2);
      // Every group starts open: nothing is stored as collapsed.
      expect(
        await tauriPage.evaluate<string[]>(
          `Object.keys(localStorage).filter((k) => k.startsWith('sidebar-cat-collapsed:'))`,
        ),
      ).toEqual([]);
    },
  },
  {
    name: 'right-click-a-project',
    title: `Right-click a project.`,
    caption: `Go to Home and point at the left menu to open it. It lists your favorite projects. Right-click one and choose “Set Category.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.waitForSelector('.project-name-link', 10000);
      await openContextMenu(tauriPage, '.project-item', 'App Launch');
      await tauriPage.getByText('Set Category', { exact: true }).click();
      await tauriPage.waitForSelector('.context-menu .category-option', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.context-menu')).toBe(true);
      const offered = await tauriPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('.context-menu .category-option')).map((el) => el.textContent.trim())`,
      );
      expect(offered).toEqual(['Personal', 'Work']);
      // The whole window, so the project beside its menu is in the picture.
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'pick-a-category',
    title: `Pick a category.`,
    caption: `Click “Work.” The project moves under it. Once a project has a category, the rest are listed under “Uncategorized.”`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Work', { exact: true }).click();
      await tauriPage.waitForSelector('.ps-cat[aria-label="Work"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(SIDEBAR)).toBe(true);
      expect(await tauriPage.isVisible('.ps-cat[aria-label="Uncategorized"]')).toBe(true);
      expect(await groups(tauriPage)).toEqual([
        ['Work', 'true'],
        ['Uncategorized', 'true'],
      ]);
    },
  },
  {
    name: 'use-project-settings',
    title: `Or set it in Project Settings.`,
    caption: `Right-click another project and choose “Project Settings.” Pick from the “Category” list, then click “Save All Changes.”`,
    action: async (tauriPage) => {
      await openContextMenu(tauriPage, '.project-item', 'Home Renovation');
      await tauriPage.getByText('Project Settings', { exact: true }).click();
      await tauriPage.waitForSelector('.category-select-wrapper select', 10000);
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.selectOption('.category-select-wrapper select', 'Personal');
      await tauriPage.getByText('Save All Changes', { exact: true }).click();
      await tauriPage.getByText('✓ Saved', { exact: true }).waitFor(10000);
      // Saving scrolls the page; bring the Category field and its label back.
      await tauriPage.evaluate(
        `document.querySelector('.category-select-wrapper').scrollIntoView({ block: 'center' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.category-select-wrapper select')).toBe(true);
      expect(await tauriPage.inputValue('.category-select-wrapper select')).toBe('Personal');
      // Enabled while the change is unsaved, so this fails if Save did nothing.
      expect(await tauriPage.isDisabled('.sticky-save .btn-ghost')).toBe(true);
    },
  },
  {
    name: 'a-tidy-menu',
    title: `A tidy menu.`,
    caption: `Back on Home, your projects sit in groups: one for each category, then “Uncategorized.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.waitForSelector('.ps-cat[aria-label="Personal"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(SIDEBAR)).toBe(true);
      expect(await tauriPage.isVisible('.ps-cat[aria-label="Personal"]')).toBe(true);
      expect(await groups(tauriPage)).toEqual([
        ['Personal', 'true'],
        ['Work', 'true'],
        ['Uncategorized', 'true'],
      ]);
      expect((await projectNames(tauriPage)).length).toBe(4);
    },
  },
  {
    name: 'collapse-the-groups',
    title: `Collapse what you don’t need.`,
    caption: `Click a category name to fold its projects away.`,
    action: async (tauriPage) => {
      await tauriPage.click('.ps-cat[aria-label="Personal"]');
      await tauriPage.click('.ps-cat[aria-label="Work"]');
      await tauriPage.click('.ps-cat[aria-label="Uncategorized"]');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(SIDEBAR)).toBe(true);
      expect(await groups(tauriPage)).toEqual([
        ['Personal', 'false'],
        ['Work', 'false'],
        ['Uncategorized', 'false'],
      ]);
      expect(await projectNames(tauriPage)).toEqual([]);
    },
  },
  {
    name: 'open-them-again',
    title: `Open them again.`,
    caption: `Click the name again to show the projects.`,
    action: async (tauriPage) => {
      await tauriPage.click('.ps-cat[aria-label="Personal"]');
      await tauriPage.click('.ps-cat[aria-label="Work"]');
      await tauriPage.click('.ps-cat[aria-label="Uncategorized"]');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(SIDEBAR)).toBe(true);
      expect((await groups(tauriPage)).map(([, open]) => open)).toEqual(['true', 'true', 'true']);
      expect((await projectNames(tauriPage)).length).toBe(4);
    },
  },
];

const journey: Journey = {
  name: 'categories',
  title: 'Categories',
  docsSection: 'Using Pane',
  steps,
};

test('categories', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
