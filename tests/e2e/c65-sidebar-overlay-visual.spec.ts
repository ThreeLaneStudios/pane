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
    el.textContent = 'Week 50 planning with the whole crew and every follow-up from the review';
  });
}
async function rowFits(page: import('@playwright/test').Page) {
  return page.locator('[data-testid="composer-row"]').evaluate((el) => {
    const e = el as HTMLElement;
    return { scroll: e.scrollWidth, client: e.clientWidth };
  });
}

test('#905b a long label at 1400px is cut at its 32ch cap and the words stay', async ({ page }) => {
  await openComposer(page, 1400);
  await setLongLabel(page);
  const row = page.locator('[data-testid="composer-row"]');
  await expect(row).toHaveAttribute('data-compact', '0');
  const fit = await rowFits(page);
  expect(fit.scroll, 'row content fits its box').toBeLessThanOrEqual(fit.client + 0.5);
  const name = await textFits(page, '[data-testid="ss-trigger"] .ss-name');
  expect(name.natural, 'label is truncated (ellipsis)').toBeGreaterThan(name.rendered + 1);
  expect(name.rendered, 'label keeps its minimum').toBeGreaterThanOrEqual(3 * 7);
  const capPx = await page.locator('[data-testid="ss-trigger"] .ss-name').evaluate((el) => {
    const probe = el.cloneNode(false) as HTMLElement;
    probe.style.cssText = 'width: 32ch; max-width: none; min-width: 0; flex: none; display: block; position: absolute; visibility: hidden;';
    el.parentElement!.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return w;
  });
  expect(Math.abs(name.rendered - capPx), 'label is cut at the 32ch cap').toBeLessThanOrEqual(1);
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
  if (nums[2] < 4) expect(sendWord!.width, 'Send keeps its word until the row needs the last step').toBeGreaterThan(1.5);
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

/**
 * #1078 (part of #799): a job session open in the composer, in the real
 * engine. The old row measurement looked only at the row's children, so the
 * job tag and chevron could paint past the trigger's box onto the crew chip
 * while the row still "fit". These tests read real boxes: no two children of
 * the row overlap, and every inner part of the trigger lies inside the
 * trigger, at wide and narrow widths.
 *
 * Seeding: the roster is answered with active agents (the fixture's carry no
 * `is_active`, which would lock the composer). The page's own store modules
 * are imported by URL from the dev server (the same module instances the app
 * uses) and the open-session record is set to a job session
 * (`origin: 'schedule'`). The app keeps it as long as the open thread id
 * matches.
 */
const JOB_TITLE = 'Daily digest';
const LONG_TITLE = 'Week 50 planning with the whole crew and every follow-up from the review';

async function seedOpenSession(
  page: import('@playwright/test').Page,
  opts: { title: string; origin: string; projectId?: string },
) {
  await page.evaluate(async (o) => {
    // The fixture's agents carry no `is_active`, so the app would lock the
    // composer (no attach, no Send) for a session bound to one. Answer the
    // roster with active agents so the row is the live one.
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: unknown) => {
      const out = await inner(cmd, args);
      return cmd === 'get_agents' && Array.isArray(out) ? out.map((a: any) => ({ ...a, is_active: true })) : out;
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    const rec = await load('/src/lib/stores/openSessionRecord.ts');
    app.activeChatThreadId.set('seeded-session');
    rec.openSessionRecord.set({
      id: 'seeded-session', project_id: o.projectId ?? 'workspace', title: o.title, origin: o.origin,
      agent_id: 'agent-0', crew_agent_ids: null, created_at: '2026-12-01T10:00:00Z', last_active_at: '2026-12-01T10:00:00Z',
      hidden_at: null, is_active: true,
    });
  }, opts);
  await expect(page.locator('[data-testid="ss-trigger"]')).toContainText(opts.title);
}

async function openJobSession(page: import('@playwright/test').Page, width: number, title = JOB_TITLE) {
  await openComposer(page, width);
  await seedOpenSession(page, { title, origin: 'schedule' });
  await expect(page.locator('[data-testid="ss-job-cue"]')).toHaveCount(1);
}

async function openOrdinarySession(page: import('@playwright/test').Page, width: number, title: string) {
  await openComposer(page, width);
  await seedOpenSession(page, { title, origin: 'user' });
  await expect(page.locator('[data-testid="ss-job-cue"]')).toHaveCount(0);
}

async function setBoxWidth(page: import('@playwright/test').Page, w: number | null) {
  await page.locator('[data-testid="composer-box"]').evaluate((el, v) => {
    (el as HTMLElement).style.width = v === null ? '' : `${v}px`;
  }, w);
}

/** Overlaps among the row's children and the trigger's inner parts, from real boxes. */
async function collectOverlaps(page: import('@playwright/test').Page) {
  return page.locator('[data-testid="composer-row"]').evaluate((row) => {
    const EPS = 0.5;
    const items: { id: string; el: Element }[] = [];
    const walk = (parent: Element) => {
      for (const child of Array.from(parent.children)) {
        const st = getComputedStyle(child);
        if (st.display === 'none' || st.position === 'absolute' || st.position === 'fixed') continue;
        if (st.display === 'contents') { walk(child); continue; }
        const r = child.getBoundingClientRect();
        if (r.width <= 0 && r.height <= 0) continue;
        items.push({ id: (child as HTMLElement).dataset.testid ?? child.className.toString(), el: child });
      }
    };
    walk(row);
    const problems: string[] = [];
    const sorted = items
      .map((i) => ({ id: i.id, r: i.el.getBoundingClientRect() }))
      .sort((a, b) => a.r.left - b.r.left);
    const rowBox = row.getBoundingClientRect();
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].r.right > rowBox.right + EPS) problems.push(`${sorted[i].id} past the row's right edge by ${(sorted[i].r.right - rowBox.right).toFixed(1)}`);
      if (i > 0 && sorted[i - 1].r.right > sorted[i].r.left + EPS) {
        problems.push(`${sorted[i - 1].id} overlaps ${sorted[i].id} by ${(sorted[i - 1].r.right - sorted[i].r.left).toFixed(1)}`);
      }
    }
    const trigger = row.querySelector('[data-testid="ss-trigger"]')!;
    const tb = trigger.getBoundingClientRect();
    const parts: Record<string, number> = {};
    for (const part of Array.from(trigger.querySelectorAll('.ss-ring, .ss-name, .ss-group, .ss-job-cue, .ss-chev'))) {
      const st = getComputedStyle(part);
      const pr = part.getBoundingClientRect();
      if (st.display === 'none' || (pr.width <= 0 && pr.height <= 0)) continue;
      const name = part.getAttribute('class')!.split(' ').find((c) => c.startsWith('ss-'))!;
      parts[name] = Math.round(pr.right * 10) / 10;
      if (pr.left < tb.left - EPS || pr.right > tb.right + EPS) {
        problems.push(`${name} (${pr.left.toFixed(1)} to ${pr.right.toFixed(1)}) outside the trigger (${tb.left.toFixed(1)} to ${tb.right.toFixed(1)})`);
      }
    }
    return { problems, count: sorted.length, level: (row as HTMLElement).dataset.compact ?? '', parts };
  });
}

/** What the user can see in the row right now. */
async function visibleState(page: import('@playwright/test').Page) {
  return page.locator('[data-testid="composer-row"]').evaluate((row) => {
    const shown = (sel: string) => {
      const el = row.querySelector(sel) as HTMLElement | null;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== 'none' && r.width > 1.5 && r.height > 1.5;
    };
    const name = row.querySelector('[data-testid="ss-trigger"] .ss-name') as HTMLElement;
    return {
      level: Number((row as HTMLElement).dataset.compact),
      group: shown('.ss-group'),
      tag: shown('.ss-job-cue'),
      ring: shown('.ss-ring'),
      newWords: shown('[data-testid="ss-new-line"] .ss-new-text'),
      crewWords: shown('.ss-crew-label'),
      sendWord: shown('.send-btn .composer-btn-label'),
      nameTruncated: name.scrollWidth > name.clientWidth + 1,
      nameWidth: Math.round(name.getBoundingClientRect().width * 10) / 10,
    };
  });
}

/** The visible state once two reads in a row agree (the row has re-measured). */
async function settledState(page: import('@playwright/test').Page, message: string) {
  let prev = '';
  let cur = '';
  await expect.poll(async () => { prev = cur; cur = JSON.stringify(await visibleState(page)); return cur === prev; }, { message }).toBe(true);
  return JSON.parse(cur) as Awaited<ReturnType<typeof visibleState>>;
}

test('#1078 a job session open: no two controls overlap and the tag stays inside the trigger (800 to 1400 wide, box narrowed to 284)', async ({ page }) => {
  await openJobSession(page, 1400);
  await expect(page.locator('[data-testid="ss-job-cue"]'), 'the job tag is visible at the wide width').toBeVisible();
  const report: string[] = [];
  const check = async (label: string) => {
    let last = await collectOverlaps(page);
    await expect.poll(async () => { last = await collectOverlaps(page); return last.problems; }, { message: label }).toEqual([]);
    report.push(`${label}: level ${last.level}, ${last.count} items, parts ${JSON.stringify(last.parts)}`);
    expect(last.count, 'the row has its controls').toBeGreaterThanOrEqual(4);
  };
  for (const width of [1400, 1000, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await check(`window ${width}`);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  for (const box of [400, 340, 300, 284]) {
    await setBoxWidth(page, box);
    await check(`box ${box}`);
  }
  console.log(report.join('\n'));
});

test('#1078 at 1400 with a job session open nothing is dropped: level 0, the group shows, the words stay', async ({ page }) => {
  await openJobSession(page, 1400);
  await expect(page.locator('[data-testid="composer-row"]')).toHaveAttribute('data-compact', '0');
  const v = await visibleState(page);
  expect(v.group, 'the group shows').toBe(true);
  expect(v.tag, 'the job tag shows').toBe(true);
  expect(v.newWords, '"New session" keeps its words').toBe(true);
  expect(v.sendWord, 'Send keeps its word').toBe(true);
  const trigger = page.locator('[data-testid="ss-trigger"]');
  await expect(trigger).toHaveAttribute('title', `${JOB_TITLE} \u00b7 Home`);
  await expect(trigger).toHaveAttribute('aria-label', `Switch session. Open: ${JOB_TITLE} \u00b7 Home. Job session`);
});

test('#1078 stepping the box down: the group goes first, the name truncates only at the last level, the name leads', async ({ page }) => {
  await openJobSession(page, 1400);
  const seen: Awaited<ReturnType<typeof visibleState>>[] = [];
  for (let box = 760; box >= 284; box -= 8) {
    await setBoxWidth(page, box);
    const v = await settledState(page, `settled at ${box}`);
    seen.push(v);
    if (!v.newWords) expect(v.group, `the group is gone before "New session" loses its words (box ${box})`).toBe(false);
    if (!v.sendWord) expect(v.newWords, `"New session" is the plus before Send is icon-only (box ${box})`).toBe(false);
    if (!v.tag) expect(v.sendWord, `Send is icon-only before the tag hides (box ${box})`).toBe(false);
    if (v.nameTruncated) expect(v.level, `a short name truncates only at level 7 (box ${box})`).toBe(7);
  }
  const firstGroupGone = seen.findIndex((v) => !v.group);
  expect(firstGroupGone, 'the group drops at some width').toBeGreaterThan(0);
  expect(seen[firstGroupGone].newWords, 'at the first step without the group, "New session" still has its words').toBe(true);
  expect(seen[firstGroupGone].level).toBe(1);
  const levels = seen.map((v) => v.level);
  for (let i = 1; i < levels.length; i++) expect(levels[i], 'never shallower as the box narrows').toBeGreaterThanOrEqual(levels[i - 1]);
  console.log('levels by box step: ' + levels.join(''));
});

test('#1078 a title past the 32ch cap truncates at the cap and costs only the group; the other controls keep their words', async ({ page }) => {
  await openOrdinarySession(page, 1400, LONG_TITLE);
  const v = await settledState(page, 'settled at 1400');
  expect(v.nameTruncated, 'the long title is cut by an ellipsis').toBe(true);
  expect(v.level, 'only the group gave way').toBe(1);
  expect(v.group).toBe(false);
  expect(v.newWords, '"New session" keeps its words').toBe(true);
  expect(v.sendWord, 'Send keeps its word').toBe(true);
  expect(v.crewWords, '"+ Crew" keeps its word').toBe(true);
  const capPx = await page.locator('[data-testid="ss-trigger"] .ss-name').evaluate((el) => {
    const probe = el.cloneNode(false) as HTMLElement;
    probe.textContent = '';
    probe.style.cssText = 'width: 32ch; max-width: none; min-width: 0; flex: none; display: block; position: absolute; visibility: hidden;';
    el.parentElement!.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return w;
  });
  expect(Math.abs(v.nameWidth - capPx), `name width ${v.nameWidth} is the 32ch cap ${capPx}`).toBeLessThanOrEqual(1);
});
