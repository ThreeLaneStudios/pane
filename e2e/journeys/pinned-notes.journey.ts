// #1409: "Pinned notes", published as /docs/pinned-notes.
//
// The seed pins nothing: the first note is pinned on screen, and the other two
// the same way before Project Settings opens (by right-click, `_context_menu.ts`).
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { openContextMenu } from './_context_menu';
import type { TauriPage } from '@srsholmes/tauri-playwright';

const SIDEBAR = '[data-testid="sidebar"]';
const TITLE = '[data-testid="note-title-input"]';

async function openCard(tauriPage: TauriPage, title: string): Promise<void> {
  await tauriPage.getByText(title, { exact: true }).waitFor(10000);
  await tauriPage.getByText(title, { exact: true }).click();
  await tauriPage.waitForFunction(
    `document.querySelector('${TITLE}')?.value === ${JSON.stringify(title)}`,
    10000,
  );
}

async function pinFromMenu(tauriPage: TauriPage): Promise<void> {
  await tauriPage.getByText('Pin note', { exact: true }).click();
  // The toolbar's own pin button is hidden while the toolbar is narrow, so wait
  // for its state and not for it to be seen.
  await tauriPage.waitForFunction(`!!document.querySelector('.pin-btn.pinned')`, 10000);
}

const steps: JourneyStep[] = [
  {
    name: 'open-a-note',
    title: `Open a note.`,
    caption: `From Home, open the left menu, click your project, and open the note your AI should always have. Here it is the project overview.`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Home').click();
      await tauriPage.hover(SIDEBAR);
      await tauriPage.getByText('App Launch', { exact: true }).waitFor(10000);
      await tauriPage.getByText('App Launch', { exact: true }).click();
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await openCard(tauriPage, 'Project overview');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Project overview');
      expect(await tauriPage.isVisible('.ProseMirror')).toBe(true);
    },
  },
  {
    name: 'pin-it',
    title: `Pin it.`,
    caption: `Open the note menu (⋯) and choose “Pin note.” A pinned note goes to your AI with every message in the project, up to its first 4,000 characters.`,
    action: async (tauriPage) => {
      await tauriPage.click('[aria-label="More actions"]');
      await tauriPage.waitForSelector('.tpl-menu', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.tpl-menu')).toBe(true);
      expect(await tauriPage.getByText('Pin note', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'see-what-is-pinned',
    title: `See what is pinned.`,
    caption: `Pin your other key notes the same way: your strategy, a note on where things live, or a client kickoff note. Then right-click the project and choose “Project Settings.” “Pinned to Context” lists each note with its token count.`,
    action: async (tauriPage) => {
      await pinFromMenu(tauriPage);
      for (const title of ['Launch strategy', 'Ideal customer']) {
        await tauriPage.click('[data-testid="desk-band-board"]');
        await openCard(tauriPage, title);
        await tauriPage.click('[aria-label="More actions"]');
        await pinFromMenu(tauriPage);
      }
      await tauriPage.hover(SIDEBAR);
      await tauriPage.waitForSelector('.project-name-link', 10000);
      await openContextMenu(tauriPage, '.project-item', 'App Launch');
      await tauriPage.getByText('Project Settings', { exact: true }).click();
      await tauriPage.waitForSelector('.pin-item:nth-of-type(3)', 10000);
      await tauriPage.dispatchEvent(SIDEBAR, 'mouseleave');
      await tauriPage.evaluate(`document.querySelector('.pins-list').scrollIntoView({ block: 'center' })`);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.pins-list')).toBe(true);
      const pins = await tauriPage.evaluate<[string, string][]>(
        `Array.from(document.querySelectorAll('.pin-item')).map((el) => [el.querySelector('.pin-item-name').textContent.trim(), el.querySelector('.token-badge').textContent.trim()])`,
      );
      expect(pins.map(([name]) => name).sort()).toEqual(['Ideal customer', 'Launch strategy', 'Project overview']);
      for (const [, tokens] of pins) expect(tokens).toMatch(/^[1-9][\d,]* tokens$/);
    },
  },
  {
    name: 'edit-a-pinned-note',
    title: `Edit it any time.`,
    caption: `Click a pinned note to open it. You or your AI can edit it, and later messages use the new text.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Launch strategy', { exact: true }).click();
      await tauriPage.waitForFunction(`document.querySelector('${TITLE}')?.value === 'Launch strategy'`, 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue(TITLE)).toBe('Launch strategy');
      expect(await tauriPage.isVisible('.ProseMirror[contenteditable="true"]')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'pinned-notes',
  title: 'Pinned notes',
  docsSection: 'Using Pane',
  steps,
};

test('pinned-notes', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
