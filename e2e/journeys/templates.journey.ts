// #1409: "Templates", published as /docs/templates.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';
const DUE_TASKS = ['Build the signup form', 'Write the launch post'];

function headings(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.ProseMirror h2')).map((el) => el.textContent.trim())`,
  );
}

async function saveAsTemplate(tauriPage: TauriPage): Promise<void> {
  await tauriPage.click('[aria-label="More actions"]');
  await tauriPage.getByText('Save as template…', { exact: true }).click();
  await tauriPage.waitForSelector('#tpl-save-name', 10000);
  await tauriPage.fill('#tpl-save-name', 'Daily Tasks');
}

const steps: JourneyStep[] = [
  {
    name: 'start-with-a-note',
    title: `Start with a note worth reusing.`,
    caption: `Open a note you write again and again. Here it is a daily task list with its headings.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText('App Launch', { exact: true }).waitFor(10000);
      await tauriPage.getByText('App Launch', { exact: true }).click();
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.getByText('Daily Tasks', { exact: true }).waitFor(10000);
      await tauriPage.getByText('Daily Tasks', { exact: true }).click();
      await tauriPage.waitForSelector('.ProseMirror h2', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Daily Tasks');
      expect(await tauriPage.isVisible('.ProseMirror h2')).toBe(true);
      expect(await headings(tauriPage)).toEqual(['Priorities', 'To do']);
    },
  },
  {
    name: 'add-a-checklist',
    title: `Add a checklist.`,
    caption: `Open the note menu (⋯) and choose “Checklist” (a wide window shows it on the toolbar too). Type an item, point at it, and click “Add date.”`,
    action: async (tauriPage) => {
      await tauriPage.click('[aria-label="More actions"]');
      await tauriPage.getByText('Checklist', { exact: true }).click();
      await tauriPage.waitForSelector('.nb-add__input', 10000);
      await tauriPage.fill('.nb-add__input', 'Review the day');
      await tauriPage.press('.nb-add__input', 'Enter');
      await tauriPage.waitForSelector('.nb-adddate', 10000);
      // "Add date" shows only while the pointer is on the row, which a script cannot
      // do, so the button is clicked where it is.
      await tauriPage.evaluate(`document.querySelector('.nb-adddate').click()`);
      await tauriPage.waitForSelector('.nb-pop', 10000);
      // The picker opens below the fold of the note; scroll to it, as a reader would.
      await tauriPage.evaluate(`document.querySelector('.nb-pop').scrollIntoView({ block: 'nearest' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.nb-pop')).toBe(true);
      expect(await tauriPage.textContent('.nb-rowtitle')).toBe('Review the day');
    },
  },
  {
    name: 'add-due-today',
    title: `Add “Due Today.”`,
    caption: `Pick a day. Then open the note menu again and choose “Due today.” The block lists everything due on the day you add it.`,
    action: async (tauriPage) => {
      await tauriPage.click('.nb-cal__day.is-today');
      await tauriPage.waitForSelector('.nb-due', 10000);
      await tauriPage.click('[aria-label="More actions"]');
      await tauriPage.getByText('Due today', { exact: true }).click();
      await tauriPage.waitForSelector('.nb-row[data-item-id] .nb-rowbody .nb-ctx', 10000);
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.nb-head__title')).find((el) => el.textContent.trim() === 'Due Today').scrollIntoView({ block: 'center' })`,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Due Today', { exact: true }).isVisible()).toBe(true);
      for (const title of DUE_TASKS) {
        expect(await tauriPage.getByText(title, { exact: true }).isVisible()).toBe(true);
      }
    },
  },
  {
    name: 'save-as-template',
    title: `Save it as a template.`,
    caption: `Open the note menu (⋯), choose “Save as template…,” and name it. Only the structure is saved: no due dates, statuses, or checks.`,
    action: saveAsTemplate,
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[aria-label="Save as template"]')).toBe(true);
      expect(await tauriPage.inputValue('#tpl-save-name')).toBe('Daily Tasks');
    },
  },
  {
    name: 'apply-it',
    title: `Apply it to a new note.`,
    caption: `Click “Save template.” In a new note, open the note menu, choose “Apply template…,” and pick yours.`,
    action: async (tauriPage) => {
      await tauriPage.click('[aria-label="Save as template"] .tpl-btn--primary');
      await tauriPage.click('[data-testid="desk-band-new-note"]');
      await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === 'Untitled'`, 10000);
      await tauriPage.click('[aria-label="More actions"]');
      await tauriPage.getByText('Apply template…', { exact: true }).click();
      await tauriPage.waitForSelector('.tp-trow', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[aria-label="Template picker"]')).toBe(true);
      expect((await tauriPage.textContent('.tp-trow__name'))?.trim()).toBe('Daily Tasks');
    },
  },
  {
    name: 'applied',
    title: `Your note is filled in.`,
    caption: `The headings, checklist items, and blocks are all there. Checklist items start unchecked with no date, and “Due Today” shows the day you applied it.`,
    action: async (tauriPage) => {
      await tauriPage.click('.tp-trow');
      await tauriPage.waitForSelector('.ProseMirror h2', 10000);
      await tauriPage.waitForSelector('.nb-adddate', 10000);
      // The checklist sits under the Due Today block; bring the end of it into view.
      await tauriPage.evaluate(`document.querySelector('.nb-adddate').closest('.nb-card').scrollIntoView({ block: 'end' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText('Checklist', { exact: true }).isVisible()).toBe(true);
      expect(await headings(tauriPage)).toEqual(['Priorities', 'To do']);
      // The checklist's own row: unchecked, with "Add date" where a date would be.
      expect(
        await tauriPage.evaluate<[string, boolean, boolean][]>(
          `Array.from(document.querySelector('.nb-adddate').closest('.nb-card').querySelectorAll('.nb-row')).map((row) => [row.querySelector('.nb-rowtitle').textContent.trim(), row.classList.contains('is-done'), !!row.querySelector('.nb-due')])`,
        ),
      ).toEqual([['Review the day', false, false]]);
    },
  },
  {
    name: 'save-over-it',
    title: `Change a template.`,
    caption: `Edit a note made from it, save it under the same name, and click “Overwrite.”`,
    action: async (tauriPage) => {
      await saveAsTemplate(tauriPage);
      await tauriPage.click('[aria-label="Save as template"] .tpl-btn--primary');
      await tauriPage.waitForSelector('[aria-label="Template already exists"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[aria-label="Template already exists"]')).toBe(true);
    },
  },
  {
    name: 'manage-templates',
    title: `Rename or delete templates.`,
    caption: `In Settings, open “Note templates.” Point at a template to rename or delete it.`,
    action: async (tauriPage) => {
      await tauriPage.click('.tpl-scrim');
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('Note templates', { exact: true }).click();
      await tauriPage.waitForSelector('.tpl-srow', 10000);
      // The two buttons show only while the pointer is on the row, which a script
      // cannot do, so they are drawn as they are under the pointer.
      await tauriPage.evaluate(
        `Object.assign(document.querySelector('.tpl-srow__actions').style, { transition: 'none', opacity: '1' })`,
      );
    },
    check: async (tauriPage) => {
      expect((await tauriPage.textContent('.tpl-srow__name'))?.trim()).toBe('Daily Tasks');
      expect(await tauriPage.isVisible('.tpl-srow [title="Rename"]')).toBe(true);
      expect(await tauriPage.isVisible('.tpl-srow [title="Delete"]')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'templates',
  title: 'Templates',
  docsSection: 'Using Pane',
  steps,
};

test('templates', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
