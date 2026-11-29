import { test, expect, type Page } from '@playwright/test';
import { setupHomeView } from './home-fixtures';

/**
 * #502 — left menu keyboard/click path to a project board.
 *
 * Done when:
 *   1. A project's board opens with keyboard only.
 *   2. A project's board opens with clicks only and no hover.
 *   3. The right-click menu is fully visible (covered visually by the
 *      existing `c65-sidebar-overlay-visual.spec.ts` baselines plus the
 *      z-index fix in Sidebar.svelte/ProjectContextMenu.svelte/
 *      FolderContextMenu.svelte — not re-proven here as a screenshot
 *      test; see the PR's `## Verification` section for the grep-based
 *      z-index checks instead).
 *
 * WebKit specifically, not Chromium — Tauri on macOS is WKWebView, same
 * reasoning as this directory's other WebKit-only specs (asserting real
 * computed CSS / `:hover` resolution, which jsdom/Chromium-default
 * coverage in this repo's convention does not substitute for).
 *
 * Viewport: 800x900 (narrow, < 900). Deliberately not wide — the named
 * root cause (`.projects-section { display: none }`) only exists at
 * narrow/medium; a wide-viewport test would not exercise it at all. The
 * wide-width "clipped, not hidden" variant is covered by the Verification
 * section's computed-style check instead (see PR description), run at
 * all three bands.
 *
 * ⚠️ Test 2 is the one that can lie. `locator.click()` makes Playwright
 * move its virtual mouse to the target's center as a precondition step —
 * because the toggle button lives *inside* `.sidebar`, that would itself
 * trigger hover-reveal regardless of whether the toggle's own
 * `$sidebarMenuOpen` write ever happened. A test that just did
 * `.click()` twice in a row, mouse never leaving the sidebar between
 * them, would pass identically whether the toggle is wired correctly or
 * deleted outright. The anti-false-pass mechanism below is an explicit
 * mouse-away step in between, plus a `:hover` === false assertion taken
 * in the same breath as the still-visible assertion — see inline
 * comments at that exact point.
 */

const NARROW_VIEWPORT = { width: 800, height: 900 } as const;

const now = new Date().toISOString();
// #502: `.project-name-link` only renders for root projects with
// `is_favorite: true` (Sidebar.svelte's own `pinnedProjects`/
// `categoryGroups` derivations both filter on it) — confirmed by
// running this spec against `is_favorite: false` first and observing
// `.projects-section` render with zero `.project-name-link` nodes even
// though `display` was correctly not `none`. A non-favorited root
// project is simply not part of the sidebar's "quick access" list at
// all, favorited or not — orthogonal to this feature.
// #502 focus-management ruling: a second favorited root project is
// added here (both null-category, so `groupingActive` stays false and
// both render in the existing flat `.project-name-link` list, sorted
// alphabetically by name — 'Website Redesign' before 'Zeta Rollout')
// specifically so the fourth test case below can prove real ArrowDown
// movement between two items, not just the single-item fixture's
// trivial "clamp against itself" case. Tests 1-3 all select via
// `.first()`, which still resolves to 'proj_1' unchanged — adding
// 'proj_2' does not alter their behavior.
const MOCK_PROJECTS = [
  {
    id: 'proj_1',
    name: 'Website Redesign',
    category: null,
    is_favorite: true,
    parent_id: null,
    sort_order: 0,
    created_at: now,
    updated_at: now,
  },
  {
    id: 'proj_2',
    name: 'Zeta Rollout',
    category: null,
    is_favorite: true,
    parent_id: null,
    sort_order: 1,
    created_at: now,
    updated_at: now,
  },
];

async function setup(page: Page) {
  await page.setViewportSize(NARROW_VIEWPORT);
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  // The toggle button is this spec's own addition and the sidebar's menu
  // starts closed by default (localStorage key absent) — both already
  // true by construction of setupHomeView's fresh context, asserted here
  // only to make the test's starting condition explicit rather than
  // assumed.
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 10000 });

  // #502: KanbanBoard's loadData() calls `get_project_notes_for_kanban`
  // and `get_folders`, neither of which home-fixtures.ts's base mock
  // handles (it predates this feature's need to actually navigate past
  // the sidebar into a board) — wrapped post-boot, after
  // `setupHomeView`'s own init script has already run, so this doesn't
  // fork or reorder that shared fixture's mock setup, only extends it
  // for the one new case this spec exercises that no existing spec did.
  await page.evaluate(() => {
    const original = (window as any).__TAURI_INTERNALS__.invoke;
    (window as any).__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_project_notes_for_kanban') return [];
      if (cmd === 'get_folders') return [];
      return original(cmd, args);
    };
  });
}

test.describe('#502 — sidebar toggle keyboard/click path to a project board', () => {
  test('keyboard-only: Tab to toggle, Enter to open, Tab to project, Enter opens the board', async ({ page }) => {
    await setup(page);

    // Zero-mouse-event proof: register counters on .sidebar BEFORE the
    // first keyboard action, assert they are still zero at the end. This
    // is the test's own guarantee that it is actually keyboard-only, not
    // merely "didn't call .click()" — Playwright's keyboard API never
    // moves the mouse, but this makes that fact an assertion instead of
    // an assumption about the API's internals.
    await page.evaluate(() => {
      (window as any).__mouseEventCount = 0;
      const sidebar = document.querySelector('.sidebar');
      const bump = () => { (window as any).__mouseEventCount++; };
      sidebar?.addEventListener('mousemove', bump);
      sidebar?.addEventListener('mouseenter', bump);
      sidebar?.addEventListener('mouseover', bump);
    });

    // Tab from a known start (page load — nothing has been focused yet)
    // until the toggle is reached, rather than jumping straight to it
    // with .focus(), so the test proves the toggle is reachable by Tab
    // instead of assuming it.
    //
    // Alt+Tab (Option+Tab), not plain Tab: confirmed against this exact
    // WebKit build (`npx playwright test` run against this harness) that
    // plain Tab does not move focus onto <button> elements at all here —
    // that is WKWebView/Safari's own documented default (buttons are
    // excluded from the Tab order unless the OS "Full Keyboard Access"
    // setting is on), not a bug in this feature or this test, and it
    // matches real macOS keyboard-only users: Option+Tab is Apple's own
    // documented way to reach buttons/links without that system setting.
    // Using it here is the real keyboard-only path on this engine, not a
    // workaround that weakens the test.
    let foundToggle = false;
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Alt+Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return {
          isToggle: el?.classList.contains('nav-item') && el?.getAttribute('aria-label') === 'Toggle sidebar menu',
        };
      });
      if (info.isToggle) { foundToggle = true; break; }
    }
    expect(foundToggle, 'Tab should reach the sidebar toggle button').toBe(true);

    // Open the menu via keyboard.
    await page.keyboard.press('Enter');

    // .projects-section must now actually be in the tab order (not
    // display:none) — proven by reaching it with Tab, not by asserting
    // visibility alone.
    let foundProjectLink = false;
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Alt+Tab');
      const isProjectLink = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el?.classList.contains('project-name-link') ?? false;
      });
      if (isProjectLink) { foundProjectLink = true; break; }
    }
    expect(foundProjectLink, 'Tab should reach the project link once the menu is open').toBe(true);

    // Confirm the computed style really is reachable, not display:none —
    // the refinement this scope adds over the issue's own framing
    // (display:none blocks focus at narrow/medium; wide's clipped variant
    // is a separate, related defect — see the PR description).
    const display = await page.evaluate(
      () => getComputedStyle(document.querySelector('.projects-section')!).display
    );
    expect(display).not.toBe('none');

    await page.keyboard.press('Enter');

    // The board opened — asserted via the kanban board's own test hook,
    // added in this PR (KanbanBoard.svelte had no data-testid before).
    await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();

    const mouseEvents = await page.evaluate(() => (window as any).__mouseEventCount);
    expect(mouseEvents, 'no mouse event should have fired on .sidebar during this keyboard-only path').toBe(0);
  });

  test('clicks-only, no hover: the toggle must keep the menu open after the mouse leaves', async ({ page }) => {
    await setup(page);

    // Park the mouse far from the 40px rail before touching anything.
    await page.mouse.move(700, 850);

    const toggle = page.locator('.nav-item[aria-label="Toggle sidebar menu"]');
    const toggleBox = await toggle.boundingBox();
    if (!toggleBox) throw new Error('toggle button not found');
    // A direct coordinate click, not .click() — for this one step the
    // mouse necessarily touches the sidebar (it has to, to click
    // something inside it), which is unavoidable and not what's being
    // tested. What matters is everything AFTER this.
    await page.mouse.click(toggleBox.x + toggleBox.width / 2, toggleBox.y + toggleBox.height / 2);

    await expect(page.locator('.project-name-link').first()).toBeVisible();

    // ⚠️ The load-bearing step. Move the mouse entirely off the sidebar,
    // confirm `.sidebar` is genuinely not `:hover` anymore, and in the
    // same breath confirm the project link is STILL visible. If the
    // implementation had regressed to hover-only gating (toggle never
    // wired to `$sidebarMenuOpen`, or `isHovering`/`hoverSuppressed`
    // never added so the old pure-`:hover` CSS still gates visibility),
    // this is the exact point the project link would go invisible again
    // — proving the overlay stays open BECAUSE of the toggle's persisted
    // state, not because the mouse happens to still be over the element.
    await page.mouse.move(700, 850);
    const isHoveringSidebar = await page.evaluate(
      () => document.querySelector('.sidebar')!.matches(':hover')
    );
    expect(isHoveringSidebar, 'mouse must be confirmed off the sidebar at this point').toBe(false);
    await expect(page.locator('.project-name-link').first()).toBeVisible();

    // Click the project link itself — again by coordinate, not
    // .click(), to avoid Playwright's own implicit hover step silently
    // re-triggering a hover-based reveal that would mask a broken
    // toggle at this specific step.
    const linkBox = await page.locator('.project-name-link').first().boundingBox();
    if (!linkBox) throw new Error('project link not found');
    await page.mouse.click(linkBox.x + linkBox.width / 2, linkBox.y + linkBox.height / 2);

    await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  });

  test('toggle wins over hover: closing while the pointer is still on the toggle does not reopen the menu', async ({ page }) => {
    await setup(page);

    const toggle = page.locator('.nav-item[aria-label="Toggle sidebar menu"]');
    const toggleBox = await toggle.boundingBox();
    if (!toggleBox) throw new Error('toggle button not found');
    const cx = toggleBox.x + toggleBox.width / 2;
    const cy = toggleBox.y + toggleBox.height / 2;

    // Open via a direct click (parks the mouse on the toggle, inside
    // .sidebar — this also means `isHovering` is true by the time we
    // click again below).
    await page.mouse.click(cx, cy);
    await expect(page.locator('.project-name-link').first()).toBeVisible();

    // Close WITHOUT moving the mouse away first — the exact conflict
    // ruling #2 names ("if hover and toggle conflict, toggle wins"). A
    // pure CSS `:hover` implementation cannot honour this: the pointer
    // never left the rail, so `.sidebar:hover` would still match and
    // the menu would stay visually open even though `$sidebarMenuOpen`
    // just became false.
    await page.mouse.click(cx, cy);

    await expect(page.locator('.project-name-link').first()).not.toBeVisible();
  });

  test('default keyboard only, no Alt+Tab: shortcut, Down, Enter opens the board', async ({ page }) => {
    await setup(page);

    await expect(page.locator('.project-name-link').first()).not.toBeVisible();

    // The real shortcut, not a workaround — Meta+Shift+Backslash is the
    // Playwright key-name encoding of Cmd+Shift+\ (dry-run confirmed
    // against this exact handler in real WebKit; see the PR's
    // Verification section).
    await page.keyboard.press('Meta+Shift+Backslash');

    // Proof focus landed on the first project — not just that the menu
    // opened. Read from document.activeElement (Playwright's
    // toBeFocused() matcher), not from a CSS class or a highlight state,
    // since the behaviour under test is real DOM focus, and a test that
    // only checked the menu's visibility would still pass if focus
    // silently stayed on <body> and Down only "happened" to reach the
    // right element by some other accident.
    const firstLink = page.locator('.projects-section .project-name-link').nth(0);
    const secondLink = page.locator('.projects-section .project-name-link').nth(1);
    await expect(firstLink).toBeFocused();

    // #502: this fixture now mocks TWO favorited projects (see
    // MOCK_PROJECTS above) specifically so this assertion proves real
    // movement between items, not the single-project fixture's trivial
    // "clamp against itself" case.
    await page.keyboard.press('ArrowDown');
    await expect(secondLink).toBeFocused();

    // Clamp-at-the-end proof: a second ArrowDown from the last project
    // must stay on it, not wrap back to the first.
    await page.keyboard.press('ArrowDown');
    await expect(secondLink).toBeFocused();

    await page.keyboard.press('Enter');

    // "Board renders" — the same selector the other two cases in this
    // file already rely on, not a vague visibility check:
    await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  });
});
