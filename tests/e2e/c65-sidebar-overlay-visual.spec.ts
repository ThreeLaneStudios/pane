import { test, expect } from '@playwright/test';
import { setupHomeView } from './home-fixtures';

/**
 * #3190 C65 final — hover-expand is the wide state, overlaid.
 *
 * Replaces the deleted `c65-sidebar-rail-hover.spec.ts`. That spec
 * asserted a sidebar width (`toBe(220)`) and a position
 * (`document.elementFromPoint`) — both passed, three times, while the
 * feature was visibly broken on screen (menu behind the Jobs column at
 * narrow; labels never rendering at medium). Neither assertion could
 * see either failure, because neither failure is a width or a position
 * — they're "is the right thing painted, in the right stacking order,
 * with the right content visible," which no DOM measurement answers.
 *
 * Matt's ruling for this pass: "Reed measured width, and width was
 * never the requirement." Acceptance here is six screenshots Reed and
 * Matt read with their own eyes (labels legible, menu on top of
 * everything) — not a green assertion.
 *
 * ⚠️ No width assertion. No position assertion. No
 * `document.elementFromPoint`. Anywhere in this file. If a future edit
 * adds one, it is reintroducing the exact failure mode this spec
 * replaced — see docs/spec/ui-layout.md's "Hover-expand is the wide
 * state, overlaid, not pushed" subsection.
 *
 * Note, Dec 16, 2026 (#905, Kitteh's finding on PR #1073): the sidebar rule
 * above stands for every SIDEBAR test. The "#905b composer row" tests lower
 * in this file are bounding-box tests of the composer box only, not the
 * sidebar. They were added in #905 because jsdom has no layout engine, and
 * they live here because this is the one spec the real-engine CI job runs; a
 * new spec file would need a workflow change.
 *
 * WebKit specifically, not Chromium — Tauri on macOS is WKWebView,
 * same reasoning as this directory's other WebKit-only specs.
 *
 * `toHaveScreenshot()` disables CSS animations/transitions by default
 * (Playwright's own default for this assertion), so `.sidebar`'s
 * `transition: width 0.15s ease` completes instantly rather than
 * needing a settle-wait of any kind — no fixed `sleep`, no polling.
 */

const VIEWPORTS = {
  narrow: { width: 800, height: 900 },   // < 900: sidebar collapsed, chat becomes a slide-over
  medium: { width: 1000, height: 900 },  // < 1200: sidebar collapsed, chat in flow
  // #3191 correction: was commented "sidebar never collapsed — 'rest' and
  // 'hover' are the same DOM already." Reed's audit found that claim false
  // against this very file's own committed `c65-wide-rest` baseline — at
  // wide, `.collapsed` is indeed never set (`$sidebarCollapsed` is false,
  // confirmed), but `.sidebar`'s own width rule was never conditioned on
  // that flag or on width band at all, so wide-rest renders the same
  // compact 40px rail as narrow/medium-rest, not an always-expanded 220px
  // sidebar. Pre-existing (#3188's `.sidebar` width rule, untouched by
  // #3190/#3191), out of scope here, and NOT something this correction's
  // "wide-rest must stay pixel-identical" requirement permits fixing in
  // this pass — flagged, not silently left as a false comment.
  wide: { width: 1400, height: 900 },
} as const;

// #3190 (C65 final): the default mock fixture seeds zero projects, so
// without an override the sidebar's grouped-rail/label area (.ps-rail,
// .projects-section) would be empty in every screenshot — proving
// nothing about the actual bug ("project labels don't render" has
// nothing to look at if there are no projects). Two favorited,
// categorized projects exercise both: .ps-rail's dots (collapsed rest)
// and .projects-section's category groups + labels (hover/expanded).
const now = new Date().toISOString();
const MOCK_PROJECTS = [
  { id: 'proj_1', name: 'Website Redesign', category: 'Work', is_favorite: true, parent_id: null, sort_order: 0, created_at: now, updated_at: now },
  { id: 'proj_2', name: 'Personal Journal', category: 'Personal', is_favorite: true, parent_id: null, sort_order: 1, created_at: now, updated_at: now },
];

// #1074: the six toHaveScreenshot tests below (narrow, medium, wide, each at
// rest and on hover) are skipped for the one chat, one Desk milestone by
// Matt's ruling of Dec 16, 2026: Home's layout changes all milestone, so new
// screenshots are taken once, when the new UI is done. The baselines are stale
// from PR #1073 and are left as they are on purpose. Switch these back on
// under #1074 (regenerate on macos-latest, remove the skips).
for (const [band, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`#3190 C65 final — sidebar overlay visual (${band}, ${viewport.width}px)`, () => {
    test(`${band} at rest`, async ({ page }) => {
      test.skip(true, '#1074: skipped for the one chat, one Desk milestone by Matt\'s ruling of Dec 16, 2026; baselines are stale from PR #1073; switch back on under #1074');
      await page.setViewportSize(viewport);
      await setupHomeView(page, { projects: MOCK_PROJECTS });
      await page.waitForSelector('.sidebar', { timeout: 10000 });
      // Move the mouse off the sidebar first — Playwright's default
      // pointer start position is (0, 0), which is inside the rail at
      // every one of these viewports and would make "at rest" actually
      // be hovering it.
      await page.mouse.move(viewport.width - 10, viewport.height - 10);

      await expect(page).toHaveScreenshot(`c65-${band}-rest.png`, { fullPage: false });
    });

    test(`${band} on hover`, async ({ page }) => {
      test.skip(true, '#1074: skipped for the one chat, one Desk milestone by Matt\'s ruling of Dec 16, 2026; baselines are stale from PR #1073; switch back on under #1074');
      await page.setViewportSize(viewport);
      await setupHomeView(page, { projects: MOCK_PROJECTS });
      await page.waitForSelector('.sidebar', { timeout: 10000 });

      await page.hover('.sidebar');

      await expect(page).toHaveScreenshot(`c65-${band}-hover.png`, { fullPage: false });
    });
  });
}

/**
 * #905 piece 905b (part of #799): the composer's bottom row at every width.
 *
 * CI's screenshot of the one-box composer at 800px showed the session
 * switcher collapsed to a bare caret and Send past the box's right edge. A
 * screenshot compare only says "different"; these assertions say what must
 * hold, with bounding boxes in the real engine, at the same three widths:
 *  (a) Send is inside the composer box, (b) attach is inside it,
 *  (c) the switcher label has a rendered width and text, (d) no two controls
 *  in the row overlap horizontally.
 * They are about the composer box only, not the sidebar, so the rule at the
 * top of this file (no sidebar width or position assertion) is not touched.
 */
for (const [band, viewport] of Object.entries(VIEWPORTS)) {
  test(`#905b composer row fits its box (${band}, ${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await setupHomeView(page, { projects: MOCK_PROJECTS });
    await page.waitForSelector('[data-testid="composer-row"]', { timeout: 10000 });

    const box = await page.locator('[data-testid="composer-box"]').boundingBox();
    expect(box).not.toBeNull();
    const boxRight = box!.x + box!.width;
    const EPS = 0.5;

    const attach = await page.locator('[data-testid="attach-file-picker-btn"]').boundingBox();
    const send = await page.locator('.composer-row .send-btn').boundingBox();
    expect(attach, 'attach button is rendered').not.toBeNull();
    expect(send, 'Send button is rendered').not.toBeNull();

    // (a) and (b): fully inside the composer box.
    for (const [name, b] of [['attach', attach!], ['send', send!]] as const) {
      expect(b.width, `${name} has a width`).toBeGreaterThan(0);
      expect(b.x, `${name} left edge inside the box`).toBeGreaterThanOrEqual(box!.x - EPS);
      expect(b.x + b.width, `${name} right edge inside the box`).toBeLessThanOrEqual(boxRight + EPS);
    }

    // (c): the switcher label is readable, not collapsed to a bare caret.
    const label = page.locator('[data-testid="ss-trigger"] .ss-name');
    const labelBox = await label.boundingBox();
    expect(labelBox, 'switcher label is rendered').not.toBeNull();
    expect(labelBox!.width, 'switcher label has a rendered width').toBeGreaterThan(0);
    expect(((await label.textContent()) ?? '').trim().length, 'switcher label has text').toBeGreaterThan(0);

    // (d): no two controls in the row overlap horizontally, and every one is
    // inside the box.
    const controls = await page
      .locator('[data-testid="composer-row"] button')
      .evaluateAll((els) =>
        els
          .map((el) => {
            const r = (el as HTMLElement).getBoundingClientRect();
            return { id: (el as HTMLElement).dataset.testid ?? el.className, x: r.x, w: r.width };
          })
          .filter((c) => c.w > 0)
          .sort((p, q) => p.x - q.x),
      );
    expect(controls.length).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < controls.length; i++) {
      expect(controls[i].x + controls[i].w, `${controls[i].id} inside the box`).toBeLessThanOrEqual(boxRight + EPS);
      if (i > 0) {
        const prev = controls[i - 1];
        expect(prev.x + prev.w, `${prev.id} does not overlap ${controls[i].id}`).toBeLessThanOrEqual(controls[i].x + EPS);
      }
    }
  });
}

/**
 * #905b: the shrink rule is "only when the row does not fit". The row measures
 * its own content (ComposerRow's `data-compact`, set by `fitComposerRow`), so
 * the words stay spelled out whenever they fit and the order holds at any
 * width: label ellipsis, then "+ New session" to "+", then the crew chip, then
 * Send and Stop to the icon alone.
 */
async function openComposer(page: import('@playwright/test').Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await page.waitForSelector('[data-testid="composer-row"]', { timeout: 10000 });
}

/** Rendered width of an element's text span versus its natural (unclipped) width. */
async function textFits(page: import('@playwright/test').Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const e = el as HTMLElement;
    const style = getComputedStyle(e);
    const clipped = style.clipPath !== 'none' || e.getBoundingClientRect().width <= 1.5;
    return { rendered: e.getBoundingClientRect().width, natural: e.scrollWidth, clipped };
  });
}

for (const width of [1000, 1400]) {
  test(`#905b words stay spelled out when they fit (${width}px)`, async ({ page }) => {
    await openComposer(page, width);
    const newText = await textFits(page, '[data-testid="ss-new-line"] .ss-new-text');
    expect(newText.clipped, '"New session" is not clipped away').toBe(false);
    expect(newText.rendered, '"New session" is fully visible').toBeGreaterThanOrEqual(newText.natural - 0.5);
    const sendText = await textFits(page, '.composer-row .send-btn .composer-btn-label');
    expect(sendText.clipped, 'Send word is not clipped away').toBe(false);
    expect(sendText.rendered, 'Send word is fully visible').toBeGreaterThanOrEqual(sendText.natural - 0.5);
    await expect(page.locator('[data-testid="composer-row"]')).toHaveAttribute('data-compact', '0');
  });
}

// 800px used to give the composer box about 284px. #905c removed the Sessions
// drawer's 44px strip from Home, so the same window now gives the box more
// room and nothing needs to shrink there. The box is set to the old width
// directly, as the narrower-box test below does, so the compact state is still
// checked.
test('#905b in a 284px box (800px before #905c) "+ New session" is compact and Send is icon-only, names kept', async ({ page }) => {
  await openComposer(page, 800);
  await page.locator('[data-testid="composer-box"]').evaluate((el) => { (el as HTMLElement).style.width = '284px'; });
  await expect(page.locator('[data-testid="composer-row"]')).not.toHaveAttribute('data-compact', '0');
  const newBtn = page.locator('[data-testid="ss-new-line"]');
  const newBox = await newBtn.boundingBox();
  const newText = await page.locator('[data-testid="ss-new-line"] .ss-new-text').boundingBox();
  expect(newText!.width, '"New session" words are hidden').toBeLessThanOrEqual(1.5);
  expect(newBox!.width, 'the "+" control is compact').toBeLessThanOrEqual(40);
  expect(await newBtn.textContent()).toContain('New session'); // still in the page for screen readers

  const sendBox = await page.locator('.composer-row .send-btn').boundingBox();
  const sendWord = await page.locator('.composer-row .send-btn .composer-btn-label').boundingBox();
  expect(sendWord!.width, 'Send word is hidden').toBeLessThanOrEqual(1.5);
  expect(sendBox!.width, 'Send is icon-sized').toBeLessThanOrEqual(48);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  await expect(page.getByRole('button', { name: /New session/ })).toBeVisible();

  const label = await page.locator('[data-testid="ss-trigger"] .ss-name').boundingBox();
  expect(label!.width, 'switcher label keeps its minimum').toBeGreaterThanOrEqual(3 * 7);
  const trigger = await page.locator('[data-testid="ss-trigger"]').boundingBox();
  expect(trigger!.width, 'trigger keeps its minimum').toBeGreaterThanOrEqual(80 - 0.5);
});

/**
 * The fixture cannot open a named session, so a long label is set by replacing
 * the label span's text, which is what the app does when it opens a session
 * whose title is long. The box is then narrowed by styling the composer box
 * itself (not the window) to push the content past the row.
 */
async function setLongLabel(page: import('@playwright/test').Page) {
  await page.locator('[data-testid="ss-trigger"] .ss-name').evaluate((el) => {
    el.textContent = 'Home \u00b7 Week 50 planning with the whole crew and every follow-up from the review';
  });
}
async function rowFits(page: import('@playwright/test').Page) {
  return page.locator('[data-testid="composer-row"]').evaluate((el) => {
    const e = el as HTMLElement;
    return { scroll: e.scrollWidth, client: e.clientWidth };
  });
}

test('#905b a long label at 1000px truncates first and the words stay', async ({ page }) => {
  await openComposer(page, 1000);
  await setLongLabel(page);
  const row = page.locator('[data-testid="composer-row"]');
  await expect(row).toHaveAttribute('data-compact', '0');
  const fit = await rowFits(page);
  expect(fit.scroll, 'row content fits its box').toBeLessThanOrEqual(fit.client + 0.5);
  const name = await textFits(page, '[data-testid="ss-trigger"] .ss-name');
  expect(name.natural, 'label is truncated (ellipsis)').toBeGreaterThan(name.rendered + 1);
  expect(name.rendered, 'label keeps its minimum').toBeGreaterThanOrEqual(3 * 7);
  const newText = await textFits(page, '[data-testid="ss-new-line"] .ss-new-text');
  expect(newText.rendered, '"New session" still fully visible').toBeGreaterThanOrEqual(newText.natural - 0.5);
});

test('#905b a long label in a narrower box compacts "+ New session" first, then Send', async ({ page }) => {
  await openComposer(page, 1000);
  await setLongLabel(page);
  const row = page.locator('[data-testid="composer-row"]');
  const levels: string[] = [];
  for (const boxWidth of [400, 340, 300]) {
    await page.locator('[data-testid="composer-box"]').evaluate((el, w) => { (el as HTMLElement).style.width = `${w}px`; }, boxWidth);
    await expect.poll(async () => {
      const f = await rowFits(page);
      return f.scroll <= f.client + 0.5;
    }, { message: `row fits at box ${boxWidth}px` }).toBe(true);
    // What the user sees, not scrollWidth: Send is inside the box's right edge.
    const sendRight = (await page.locator('.composer-row .send-btn').boundingBox())!;
    const boxNow = (await page.locator('[data-testid="composer-box"]').boundingBox())!;
    expect(sendRight.x + sendRight.width, `Send inside the box at ${boxWidth}px`).toBeLessThanOrEqual(boxNow.x + boxNow.width + 0.5);
    levels.push((await row.getAttribute('data-compact')) ?? '');
  }
  // Never shallower as the box narrows, and the order is respected: "+ New
  // session" compacts before Send loses its word.
  const nums = levels.map(Number);
  expect(nums[1]).toBeGreaterThanOrEqual(nums[0]);
  expect(nums[2]).toBeGreaterThanOrEqual(nums[1]);
  expect(nums[2], 'the narrowest box needed at least the first step').toBeGreaterThanOrEqual(1);
  const sendWord = await page.locator('.composer-row .send-btn .composer-btn-label').boundingBox();
  const newText = await page.locator('[data-testid="ss-new-line"] .ss-new-text').boundingBox();
  if (nums[2] < 3) expect(sendWord!.width, 'Send keeps its word until the row needs the last step').toBeGreaterThan(1.5);
  expect(newText!.width, '"New session" is the "+" by then').toBeLessThanOrEqual(1.5);
});

/**
 * #906 (part of #799): the New session window's Project dropdown, in the real
 * engine. jsdom has no layout, so these say what must hold on screen: the open
 * list stays inside the window and the viewport at 900px high, the selected
 * option is scrolled into view, and a long project name is cut by an ellipsis
 * inside the row. Same header note as the #905b tests above: they are about
 * the window, not the sidebar, and live here because this is the one spec the
 * real-engine CI job runs.
 */
const LONG_NAME = 'An extremely long project name that goes on and on past the width of the list for sure ' + 'x'.repeat(40);
const MANY_PROJECTS = [
  ...Array.from({ length: 60 }, (_, i) => ({
    id: `pm_${i}`,
    name: `Project ${String(i).padStart(2, '0')}`,
    category: ['Design', 'Work', 'Personal', 'Research'][i % 4],
    is_favorite: false, parent_id: null, sort_order: i, created_at: now, updated_at: now,
  })),
  { id: 'pm_long', name: LONG_NAME, category: 'Work', is_favorite: false, parent_id: null, sort_order: 99, created_at: now, updated_at: now },
  { id: 'pm_loose', name: 'Uncategorized one', category: null, is_favorite: false, parent_id: null, sort_order: 100, created_at: now, updated_at: now },
];

async function openNewSession(page: import('@playwright/test').Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await setupHomeView(page, { projects: MANY_PROJECTS });
  // The shared fixture's agents are not connected, so the New session window
  // would refuse to open. Connect them here, on top of the fixture's mock, and
  // reload so the new init script runs after the fixture's.
  await page.addInitScript({
    content: `(function () {
      const inner = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === 'get_agents') {
          return Array.from({ length: 4 }, (_, i) => ({
            id: 'agent-' + i, name: 'Agent ' + (i + 1), slug: 'agent-' + i, role: 'main', is_default: i === 0,
            is_active: true, runtime_type: 'mock', runtime_ref: null, model: 'mock/model-' + i,
            workspace_path: '', config_json: '{}', source: 'local', created_at: '', updated_at: '',
          }));
        }
        if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] }];
        return inner(cmd, args);
      };
    })();`,
  });
  await page.reload();
  await page.waitForSelector('[data-testid="app-loaded"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="composer-row"]', { timeout: 10000 });
  await page.locator('[data-testid="ss-new-line"]').click();
  await page.waitForSelector('[data-testid="ns-sheet"]', { timeout: 10000 });
}
type Box = { x: number; y: number; width: number; height: number };
const inside = (inner: Box, outer: Box, eps = 0.5) =>
  inner.x >= outer.x - eps && inner.y >= outer.y - eps &&
  inner.x + inner.width <= outer.x + outer.width + eps && inner.y + inner.height <= outer.y + outer.height + eps;

for (const width of [1400, 800]) {
  test(`#906 the open project list stays inside the window and the viewport at 900px high (${width}px)`, async ({ page }) => {
    await openNewSession(page, width);
    const combo = page.getByRole('combobox');
    await expect(combo).toHaveValue('Home');
    await combo.click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    const sheet = (await page.locator('[data-testid="ns-sheet"]').boundingBox())!;
    const listBox = (await list.boundingBox())!;
    const viewport = { x: 0, y: 0, width, height: 900 };
    expect(inside(sheet, viewport), 'the window is inside the viewport').toBe(true);
    expect(inside(listBox, sheet), 'the list is inside the window').toBe(true);
    expect(inside(listBox, viewport), 'the list is inside the viewport').toBe(true);
    expect(listBox.height, 'the list is a capped scroll box, not all 60+ rows').toBeLessThan(400);
    // The Name field and the combobox itself are not covered by the list.
    const comboBox = (await combo.boundingBox())!;
    expect(listBox.y, 'the list opens below the combobox').toBeGreaterThanOrEqual(comboBox.y + comboBox.height - 0.5);
  });
}

test('#906 the selected option is scrolled into view when the list opens and when the highlight moves', async ({ page }) => {
  await openNewSession(page, 1400);
  const combo = page.getByRole('combobox');
  await combo.click();
  const list = page.getByRole('listbox');
  // Walk the highlight to the last option with the keyboard, then pick it.
  for (let i = 0; i < 70; i++) await combo.press('ArrowDown');
  const active = page.locator('[role="option"].ns-opt--active');
  const within = async () => inside((await active.boundingBox())!, (await list.boundingBox())!);
  expect(await within(), 'the highlighted option is inside the visible list').toBe(true);
  await combo.press('Enter');
  await expect(combo).toHaveValue('Uncategorized one');
  // Reopen: the selected option is the one in view, not row one.
  await combo.click();
  const selected = page.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  expect(inside((await selected.boundingBox())!, (await list.boundingBox())!), 'the selected option is inside the visible list').toBe(true);
});

test('#906 a long project name is cut by an ellipsis inside its row and the row stays inside the list', async ({ page }) => {
  await openNewSession(page, 800);
  const combo = page.getByRole('combobox');
  await combo.click();
  await combo.fill('extremely long');
  const opt = page.getByRole('option');
  await expect(opt).toHaveCount(1);
  const list = page.getByRole('listbox');
  expect(inside((await opt.boundingBox())!, (await list.boundingBox())!), 'the row is inside the list').toBe(true);
  const label = opt.locator('.ns-opt-label');
  const fit = await label.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth, overflow: getComputedStyle(el).textOverflow }));
  expect(fit.overflow).toBe('ellipsis');
  expect(fit.scroll, 'the name is longer than its box, so it is cut').toBeGreaterThan(fit.client);
  expect(await opt.getAttribute('title')).toBe(LONG_NAME);
});

test('#906 Escape closes the list first and the window second, in the real engine', async ({ page }) => {
  await openNewSession(page, 1400);
  const combo = page.getByRole('combobox');
  await combo.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await combo.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.locator('[data-testid="ns-sheet"]')).toBeVisible();
  await combo.press('Escape');
  await expect(page.locator('[data-testid="ns-sheet"]')).toHaveCount(0);
});
