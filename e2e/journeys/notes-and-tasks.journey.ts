// #1410: "Notes and Tasks", published as /docs/notes-and-tasks.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { attachFilesViaDrop } from './_file_attach';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';
const STATUS_PILL = '.metadata-pills-inline .pill-wrapper:nth-of-type(2) .pill';
const MORE = '[aria-label="More actions"]';
const BOARD = '[data-testid="desk-band-board"]';
const FILE = 'launch-notes.txt';

async function openCard(tauriPage: TauriPage, title: string): Promise<void> {
  await tauriPage.getByText(title, { exact: true }).waitFor(10000);
  await tauriPage.getByText(title, { exact: true }).click();
  await tauriPage.waitForFunction(
    `document.querySelector('${TITLE}')?.value === ${JSON.stringify(title)}`,
    10000,
  );
}

/** A week from the day of the run, local time, as the date field writes it. */
function nextWeek(): string {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const steps: JourneyStep[] = [
  {
    name: 'create-a-note',
    title: `Create a note.`,
    caption: `Open your project from the left menu and click “New Note” at the top. Give it a title. A new note starts in the Cabinet. Your AI can make notes too.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText('App Launch', { exact: true }).waitFor(10000);
      await tauriPage.getByText('App Launch', { exact: true }).click();
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.waitForSelector('[data-testid="kanban-board"]', 10000);
      await tauriPage.click('[data-testid="desk-band-new-note"]');
      await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === 'Untitled'`, 10000);
      await tauriPage.fill(TITLE, 'Launch checklist');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Launch checklist');
      expect((await tauriPage.textContent(STATUS_PILL))?.trim()).toBe('Cabinet');
      expect(await tauriPage.isVisible('.ProseMirror')).toBe(true);
    },
  },
  {
    name: 'make-it-a-task',
    title: `Make it a task.`,
    caption: `A task is a note with a status. Click “Cabinet” at the top and pick a status, such as “To Do.”`,
    action: async (tauriPage) => {
      await tauriPage.click(STATUS_PILL);
      await tauriPage.waitForSelector('.pill-dropdown', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.pill-dropdown')).toBe(true);
      expect(
        await tauriPage.evaluate<string[]>(
          `Array.from(document.querySelectorAll('.pill-dropdown-option')).map((el) => el.textContent.trim())`,
        ),
      ).toEqual(['Cabinet', 'To Do', 'In Progress', 'Review', 'Done']);
    },
  },
  {
    name: 'give-it-a-due-date',
    title: `Give it a due date.`,
    caption: `Click “No due date” and pick a day.`,
    action: async (tauriPage) => {
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.pill-dropdown-option')).find((el) => el.textContent.trim() === 'To Do').click()`,
      );
      await tauriPage.waitForFunction(`document.querySelector('${STATUS_PILL}')?.textContent.trim() === 'To Do'`, 10000);
      await tauriPage.click('.pill.due');
      await tauriPage.waitForSelector('.pill-date-picker', 10000);
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent(STATUS_PILL))?.trim()).toBe('To Do');
      expect(await tauriPage.isVisible('.pill-date-picker')).toBe(true);
    },
  },
  {
    name: 'it-is-a-card',
    title: `It is a card.`,
    caption: `Click the board button at the top. Your task is a card in “To Do” with its date. Drag a card to another column to change its status.`,
    action: async (tauriPage) => {
      await tauriPage.fill('.pill-date-picker', nextWeek());
      await tauriPage.waitForFunction(`document.querySelector('.pill.due')?.textContent.trim() !== 'No due date'`, 10000);
      await tauriPage.click(BOARD);
      await tauriPage.waitForSelector('.kanban-column[data-status="todo"] .pill-due', 10000);
    },
    check: async (tauriPage) => {
      const cards = await tauriPage.evaluate<[string, boolean][]>(
        `Array.from(document.querySelectorAll('.kanban-column[data-status="todo"] .pane-card')).map((el) => [el.querySelector('.card-title').textContent.trim(), !!el.querySelector('.pill-due')])`,
      );
      expect(cards).toContainEqual(['Launch checklist', true]);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'add-more-to-a-note',
    title: `Add more to a note.`,
    caption: `Open the card again, then the note menu (⋯). Add a checklist, the tasks due today, a code block, or a file. A wide window shows these on the toolbar.`,
    fork: [
      { journey: 'templates', label: 'Templates' },
      { journey: 'notifications', label: 'Notifications' },
    ],
    action: async (tauriPage) => {
      await openCard(tauriPage, 'Launch checklist');
      await tauriPage.click(MORE);
      await tauriPage.waitForSelector('.tpl-menu', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.tpl-menu')).toBe(true);
      for (const item of ['Checklist', 'Due today', 'Code block', 'Attach file']) {
        expect(await tauriPage.getByText(item, { exact: true }).isVisible()).toBe(true);
      }
    },
  },
  {
    name: 'attach-a-file',
    title: `Attach a file.`,
    caption: `Choose “Attach file” (up to 1 GB), or drag a file onto the note (up to 50 MB). It shows as a card. An audio file set to “Player” keeps playing while you move around.`,
    action: async (tauriPage) => {
      await tauriPage.click(MORE);
      // "Attach file" opens the system's file picker, which a script cannot use,
      // so the file is dropped on the note, the app's other way in.
      await attachFilesViaDrop(tauriPage, `document.querySelector('.ProseMirror')`, [
        { name: FILE, content: 'Press list and launch day timing.\n' },
      ]);
      await tauriPage.waitForFunction(
        `document.querySelector('.ProseMirror').textContent.includes('${FILE}') && !document.querySelector('.ProseMirror').textContent.includes('Uploading')`,
        10000,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent('.ProseMirror')).toContain(FILE);
      expect(await tauriPage.isVisible('.ProseMirror')).toBe(true);
    },
  },
  {
    name: 'earlier-versions',
    title: `Go back to an earlier version.`,
    caption: `In the note menu (⋯), choose “Version history” and click a version to see it. “Restore” brings it back. Pane saves a version as you write, at most one a minute, and keeps the last 50.`,
    action: async (tauriPage) => {
      await tauriPage.click(BOARD);
      await openCard(tauriPage, 'Launch strategy');
      // One real edit, then leave and come back so that the save has finished.
      await tauriPage.click('[title="Heading 2"]');
      await tauriPage.waitForSelector('.ProseMirror h2', 10000);
      await tauriPage.click(BOARD);
      await openCard(tauriPage, 'Launch strategy');
      await tauriPage.click(MORE);
      await tauriPage.getByText('Version history', { exact: true }).click();
      await tauriPage.waitForSelector('.vh-item', 10000);
      await tauriPage.click('.vh-item');
      await tauriPage.waitForSelector('.vh-preview-content', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.vh-panel')).toBe(true);
      // The seeded note has no heading, so this is the version with the edit.
      const preview = await tauriPage.textContent('.vh-preview-content');
      expect(preview).toContain('Start with a waitlist');
      expect(preview).toContain('## ');
      expect(await tauriPage.isVisible('.vh-restore-btn')).toBe(true);
    },
  },
  {
    name: 'find-any-note',
    title: `Find any note.`,
    caption: `Press ⌘⇧F (Ctrl+Shift+F on Linux) and type a word from a title or a note. Click a result to open it.`,
    fork: [{ journey: 'pinned-notes', label: 'Pinned notes' }],
    action: async (tauriPage) => {
      await tauriPage.click('.vh-close');
      // The driver's key press sends no modifier keys, so the event a keyboard
      // sends is made here: with Shift held, the letter is `F`.
      await tauriPage.evaluate(
        `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`,
      );
      await tauriPage.waitForSelector('.quick-switcher-modal .search-input', 10000);
      await tauriPage.fill('.search-input', 'waitlist');
      await tauriPage.waitForFunction(`document.querySelectorAll('.quick-switcher-modal .result-item').length === 1`, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('.search-input')).toBe('waitlist');
      expect(
        await tauriPage.evaluate<string[]>(
          `Array.from(document.querySelectorAll('.quick-switcher-modal .result-title')).map((el) => el.textContent.trim())`,
        ),
      ).toEqual(['Launch strategy']);
      expect(await tauriPage.isVisible('.quick-switcher-modal .modal-content')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'notes-and-tasks',
  title: 'Notes and Tasks',
  docsSection: 'Using Pane',
  steps,
};

test('notes-and-tasks', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
