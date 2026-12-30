// #1411: "Backup and Restore", published as /docs/backup-and-restore.
//
// Starts from the `docs-demo-seeded` seed. Pane also makes its own backup in
// the background at launch, so no check counts the list: each one looks for
// the row of one type. After a restore the app shows a system message box. It
// is not part of the page, so the walkthrough neither sees nor closes it: the
// proof is the confirm window gone, the copy made before restoring in the list,
// and the note back on the board.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';
const MORE = '[aria-label="More actions"]';
// A project whose card previews hold no Markdown.
const PROJECT = 'Client Work';
const NOTE = 'Send the proposal';
const OTHER = 'Update the client site';
const CONFIRM = '.modal-content';

/** The type at the end of each backup row: daily, manual, prerestore. */
function backupTypes(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.backup-card .backup-meta')).map((el) => el.textContent.trim().split(' · ').pop())`,
  );
}

/** Brings the BACKUPS card to the top of the page: it is below the fold. */
async function frameBackups(tauriPage: TauriPage): Promise<void> {
  await tauriPage.evaluate(
    `Array.from(document.querySelectorAll('.section-title')).find((el) => el.textContent.trim() === 'BACKUPS').scrollIntoView({ block: 'start' })`,
  );
}

async function openBackups(tauriPage: TauriPage): Promise<void> {
  await tauriPage.getByText('AI Health', { exact: true }).click();
  await tauriPage.waitForSelector('.backup-card', 10000);
}

/** Opens the project's board from the left menu. */
async function openBoard(tauriPage: TauriPage): Promise<void> {
  await tauriPage.hover(SIDEBAR);
  await tauriPage.getByText(PROJECT, { exact: true }).waitFor(10000);
  await tauriPage.getByText(PROJECT, { exact: true }).click();
  await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
  await tauriPage.waitForSelector('.kanban-column[data-status="in_progress"] .pane-card', 10000);
}

function cards(tauriPage: TauriPage): Promise<string[]> {
  return tauriPage.evaluate<string[]>(
    `Array.from(document.querySelectorAll('.kanban-column .card-title')).map((el) => el.textContent.trim())`,
  );
}

/** The list shows file names, never a folder on the computer. */
async function expectNoPath(tauriPage: TauriPage): Promise<void> {
  const shown = await tauriPage.evaluate<string>(`document.querySelector('.app').innerText`);
  expect(shown).not.toContain('/.pane');
  expect(shown).not.toContain('/tmp');
  expect(shown).not.toContain('/home');
}

const steps: JourneyStep[] = [
  {
    name: 'find-your-backups',
    title: `Find your backups.`,
    caption: `Click “Settings,” then “AI Health,” and scroll to “Backups.” When Pane starts and there is no backup from today, it makes one. It keeps the last 7 daily and 4 weekly backups.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await openBackups(tauriPage);
      await frameBackups(tauriPage);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.backups-list')).toBe(true);
      expect(await backupTypes(tauriPage)).not.toContain('manual');
      await expectNoPath(tauriPage);
    },
  },
  {
    name: 'back-up-now',
    title: `Back up now.`,
    caption: `Click “Backup Now” before a big change. Backups you make yourself are not removed automatically. API keys and the files attached to notes are not in a backup.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Backup Now', { exact: true }).click();
      await tauriPage.waitForFunction(
        `Array.from(document.querySelectorAll('.backup-card .backup-meta')).some((el) => el.textContent.trim().endsWith('manual'))`,
        20000,
      );
      await frameBackups(tauriPage);
    },
    check: async (tauriPage) => {
      expect((await backupTypes(tauriPage)).filter((t) => t === 'manual')).toHaveLength(1);
      expect(await tauriPage.isVisible('.backups-list')).toBe(true);
      await expectNoPath(tauriPage);
    },
  },
  {
    name: 'something-goes-wrong',
    title: `Something goes wrong.`,
    caption: `Say a note goes to Trash by mistake: open its menu (⋯) and choose “Move to trash,” and it is gone from the board.`,
    action: async (tauriPage) => {
      await openBoard(tauriPage);
      await tauriPage.getByText(NOTE, { exact: true }).click();
      await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === ${JSON.stringify(NOTE)}`, 10000);
      await tauriPage.click(MORE);
      await tauriPage.waitForSelector('.tpl-menu', 10000);
      await tauriPage.getByText('Move to trash', { exact: true }).click();
      await tauriPage.waitForFunction(`!document.querySelector('${TITLE}')`, 10000);
      await tauriPage.waitForSelector('.kanban-column[data-status="in_progress"] .pane-card', 10000);
    },
    check: async (tauriPage) => {
      const titles = await cards(tauriPage);
      expect(titles).toContain(OTHER);
      expect(titles).not.toContain(NOTE);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
  {
    name: 'pick-the-backup',
    title: `Pick the backup.`,
    caption: `Go back to “Backups” and click “Restore” beside the one you want. Pane asks first, because restoring replaces your current database.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await openBackups(tauriPage);
      await frameBackups(tauriPage);
      // The Restore button of the one manual row.
      await tauriPage.evaluate(
        `Array.from(document.querySelectorAll('.backup-card')).find((c) => c.querySelector('.backup-meta').textContent.trim().endsWith('manual')).querySelector('button').click()`,
      );
      await tauriPage.waitForSelector(CONFIRM, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.textContent(CONFIRM)).toContain('Confirm Restore');
      expect(await tauriPage.isVisible(CONFIRM)).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
      await expectNoPath(tauriPage);
    },
  },
  {
    name: 'restore',
    title: `Restore it.`,
    caption: `Click “Restore Backup.” A system message box asks you to restart Pane. The list now also shows a “prerestore” backup: the copy Pane saved of what you had just before.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Restore Backup', { exact: true }).click();
      await tauriPage.waitForFunction(`!document.querySelector('${CONFIRM}')`, 20000);
      // Leaving the tab and coming back reads the list again.
      await tauriPage.getByText('Memories', { exact: true }).click();
      await openBackups(tauriPage);
      await tauriPage.waitForFunction(
        `Array.from(document.querySelectorAll('.backup-card .backup-meta')).some((el) => el.textContent.trim().endsWith('prerestore'))`,
        10000,
      );
      await frameBackups(tauriPage);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible(CONFIRM)).toBe(false);
      expect((await backupTypes(tauriPage)).filter((t) => t === 'prerestore')).toHaveLength(1);
      expect(await tauriPage.isVisible('.backups-list')).toBe(true);
      await expectNoPath(tauriPage);
    },
  },
  {
    name: 'it-is-back',
    title: `It is back.`,
    caption: `Quit Pane and open it again. The note is on the board where it was.`,
    fork: [{ journey: 'trash', label: 'Trash' }],
    action: openBoard,
    check: async (tauriPage) => {
      expect(await cards(tauriPage)).toContain(NOTE);
      expect(await tauriPage.getByText(NOTE, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.isVisible('.app')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'backup-and-restore',
  title: 'Backup and Restore',
  docsSection: 'Using Pane',
  steps,
};

test('backup-and-restore', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
