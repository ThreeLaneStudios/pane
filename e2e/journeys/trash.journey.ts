// #1410: "Trash", published as /docs/trash.
//
// Nothing is deleted for good: the last step stops at the question.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';
const MORE = '[aria-label="More actions"]';

/** Opens `title` from the App Launch board and opens its note menu. */
async function openNoteMenu(tauriPage: TauriPage, title: string): Promise<void> {
  await tauriPage.hover(SIDEBAR);
  await tauriPage.getByText('App Launch', { exact: true }).waitFor(10000);
  await tauriPage.getByText('App Launch', { exact: true }).click();
  await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
  await tauriPage.getByText(title, { exact: true }).waitFor(10000);
  await tauriPage.getByText(title, { exact: true }).click();
  await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === ${JSON.stringify(title)}`, 10000);
  await tauriPage.click(MORE);
  await tauriPage.waitForSelector('.tpl-menu', 10000);
}

async function trashFromMenuAndOpenTrash(tauriPage: TauriPage): Promise<void> {
  await tauriPage.getByText('Move to trash', { exact: true }).click();
  await tauriPage.waitForFunction(`!document.querySelector('${TITLE}')`, 10000);
  await tauriPage.getByTitle('Trash').click();
  await tauriPage.waitForSelector('.trash-item', 10000);
}

function trashed(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.trash-item .item-title')).map((el) => el.textContent.trim())`,
  );
}

const steps: JourneyStep[] = [
  {
    name: 'delete-a-note',
    title: `Delete a note.`,
    caption: `Open the note menu (⋯) and choose “Move to trash.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await openNoteMenu(tauriPage, 'Ideal customer');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Ideal customer');
      expect(await tauriPage.isVisible('.tpl-menu')).toBe(true);
      expect(await tauriPage.getByText('Move to trash', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'open-trash',
    title: `Open Trash.`,
    caption: `Click “Trash” in the left menu. The deleted note is listed there.`,
    action: trashFromMenuAndOpenTrash,
    check: async (tauriPage) => {
      expect(await trashed(tauriPage)).toEqual(['Ideal customer']);
      expect(await tauriPage.isVisible('.restore-btn')).toBe(true);
      expect(await tauriPage.isVisible('.delete-btn')).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'restore-it',
    title: `Restore it.`,
    caption: `Click “Restore” and the note goes back where it was.`,
    action: async (tauriPage) => {
      await tauriPage.click('.restore-btn');
      await tauriPage.getByText('Trash is empty', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Trash is empty', { exact: true }).isVisible()).toBe(true);
      expect(await trashed(tauriPage)).toEqual([]);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'delete-for-good',
    title: `Delete for good.`,
    caption: `“Delete Permanently” asks first, and it cannot be undone. The note’s file goes to your computer’s trash. “Empty Trash” at the top does this for everything listed.`,
    action: async (tauriPage) => {
      await openNoteMenu(tauriPage, 'Project overview');
      await trashFromMenuAndOpenTrash(tauriPage);
      await tauriPage.click('.delete-btn');
      await tauriPage.getByText('Delete Permanently?', { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Delete Permanently?', { exact: true }).isVisible()).toBe(true);
      expect(await trashed(tauriPage)).toEqual(['Project overview']);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'trash',
  title: 'Trash',
  docsSection: 'Using Pane',
  steps,
};

test('trash', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
