// #1409: "Projects", published as /docs/projects.
//
// The project menu is opened by right-click (`_context_menu.ts`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;
const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';
const STATUS_PILL = '.metadata-pills-inline .pill-wrapper:nth-of-type(2) .pill';
const BRIEF = 'A new website for our studio. Keep the writing short and plain.';
const NAME_FIELD = '[placeholder="Enter project name..."]';

const steps: JourneyStep[] = [
  {
    name: 'create-a-project',
    title: `Create a project.`,
    caption: `Open “All Projects” and click “New Project.” Name it, choose the agent for its first session, and check “Add to favorites” so it shows in the left menu.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('All Projects').click();
      await tauriPage.getByText('New Project', { exact: true }).click();
      await tauriPage.waitForSelector(NAME_FIELD, 10000);
      await tauriPage.fill(NAME_FIELD, 'Website Redesign');
      await tauriPage.waitForSelector('.apr-pick--sel', 10000);
      await tauriPage.click('.toggle-checkbox');
      // The form scrolls; keep the name at the top so it and the tick are both in view.
      await tauriPage.evaluate(
        `document.querySelector('${NAME_FIELD}').parentElement.scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(NAME_FIELD)).toBe('Website Redesign');
      expect(await tauriPage.evaluate<boolean>(`document.querySelector('.toggle-checkbox').checked`)).toBe(true);
      expect(await tauriPage.isVisible('.toggle-checkbox')).toBe(true);
    },
  },
  {
    name: 'the-board',
    title: `Meet the board.`,
    caption: `Click “Create Project.” The board has five columns: Cabinet, To Do, In Progress, Review, and Done. Scroll sideways to see them all. Cabinet holds notes that are not tasks.`,
    fork: [{ journey: 'folders', label: 'Folders' }],
    action: async (tauriPage) => {
      await tauriPage.getByText('Create Project', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="kanban-board"]', 10000);
    },
    check: async (tauriPage) => {
      for (const status of ['cabinet', 'todo', 'in_progress', 'review', 'done']) {
        expect(await tauriPage.isVisible(`.kanban-column[data-status="${status}"]`)).toBe(true);
      }
    },
  },
  {
    name: 'a-card-is-a-note',
    title: `A card is a note.`,
    caption: `Click “New Note” (the “+” at the top). A task is a note with a status and a due date. Your AI can create, edit, and move them too. Cards also take images and files.`,
    fork: [{ journey: 'templates', label: 'Templates' }],
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="desk-band-new-note"]');
      await tauriPage.waitForSelector(TITLE, 10000);
      await tauriPage.fill(TITLE, 'Plan the homepage');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Plan the homepage');
      expect(await tauriPage.isVisible(STATUS_PILL)).toBe(true);
      expect(await tauriPage.isVisible('.pill.due')).toBe(true);
    },
  },
  {
    name: 'change-its-status',
    title: `Change its status.`,
    caption: `Click the status at the top and pick where the card belongs.`,
    action: async (tauriPage) => {
      await tauriPage.click(STATUS_PILL);
      await tauriPage.waitForSelector('.pill-dropdown', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.pill-dropdown')).toBe(true);
      expect(
        await tauriPage.evaluate<number>(`document.querySelectorAll('.pill-dropdown-option').length`),
      ).toBe(5);
    },
  },
  {
    name: 'another-session',
    title: `Start another session.`,
    caption: `Click “New session” (the “+” above the chat). Each session starts with a fresh context, so you can keep one for each kind of work.`,
    action: async (tauriPage) => {
      await tauriPage.click(STATUS_PILL);
      await tauriPage.click('[data-testid="ss-new-line"]');
      await tauriPage.waitForSelector('[role="dialog"][aria-label="New session"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[role="dialog"][aria-label="New session"]')).toBe(true);
    },
  },
  {
    name: 'right-click-the-project',
    title: `Right-click the project.`,
    caption: `Open the left menu, right-click your project, and choose “Project Settings.”`,
    action: async (tauriPage) => {
      await tauriPage.click('[role="dialog"][aria-label="New session"] .ns-close');
      await tauriPage.hover(SIDEBAR);
      await tauriPage.waitForSelector('.project-name-link', 10000);
      await openContextMenu(tauriPage, '.project-item', 'Website Redesign');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.context-menu')).toBe(true);
      expect(await tauriPage.getByText('Project Settings', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'write-the-brief',
    title: `Write the brief.`,
    caption: `Say what the project is about. The first 500 characters of the brief go to your AI with every message in the project.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Project Settings', { exact: true }).click();
      await tauriPage.waitForSelector('textarea.textarea', 10000);
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.fill('textarea.textarea', BRIEF);
      await tauriPage.evaluate(`document.querySelector('textarea.textarea').scrollIntoView({ block: 'center' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('textarea.textarea')).toBe(true);
      expect(await tauriPage.inputValue('textarea.textarea')).toBe(BRIEF);
    },
  },
  {
    name: 'pinned-and-memory',
    title: `Pinned notes and memory.`,
    caption: `Click “Save All Changes.” Below the brief, “Pinned to Context” holds the notes you pin, and “Memory” holds what Pane learns about the project.`,
    fork: [
      { journey: 'pinned-notes', label: 'Pinned notes' },
      { journey: 'categories', label: 'Categories' },
    ],
    action: async (tauriPage) => {
      await tauriPage.getByText('Save All Changes', { exact: true }).click();
      await tauriPage.getByText('✓ Saved', { exact: true }).waitFor(10000);
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.card-title')).find((el) => el.textContent.trim() === 'Pinned to Context').scrollIntoView({ block: 'start' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Pinned to Context', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Memory', { exact: true }).isVisible()).toBe(true);
      // Enabled while the brief is unsaved, so this fails if Save did nothing.
      expect(await tauriPage.isDisabled('.sticky-save .btn-ghost')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'projects',
  title: 'Projects',
  docsSection: 'Using Pane',
  prerequisite: PREREQUISITE,
  steps,
};

test('projects', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
