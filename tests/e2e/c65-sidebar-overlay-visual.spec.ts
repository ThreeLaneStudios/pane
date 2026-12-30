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
 * `document.elementFromPoint`, in any SIDEBAR test in this file. If a future
 * edit adds one to a sidebar test, it is reintroducing the exact failure mode
 * this spec replaced — see docs/spec/ui-layout.md's "Hover-expand is the wide
 * state, overlaid, not pushed" subsection. (The #914 and #912 tests lower in
 * this file are not sidebar tests: they use `document.elementFromPoint` on
 * purpose, to prove a menu or dialog is painted above the chat panel.)
 *
 * Note, Dec 16, 2026 (#905, Kitteh's finding on PR #1073): the sidebar rule
 * above stands for every SIDEBAR test. The "#905b" and "#1078" tests lower
 * in this file are bounding-box tests of the composer box and the chat's band
 * (#1215 moved the session controls there), not the sidebar. They were added in #905 because jsdom has no layout engine, and
 * they live here because this is the one spec the real-engine CI job runs; a
 * new spec file would need a workflow change.
 *
 * Note, Dec 22, 2026 (#1225, Kitteh's scope for the Jobs batch): the one
 * sidebar exception is the "#1225" tests at the end of this file. They compare
 * the closed rail's own dots and arrows with themselves at three widths, which
 * is the ruling itself ("the rail looks the same at every width").
 *
 * Note, Dec 24, 2026 (#1244, Kitteh's scope for the left menu): the "#1244" tests after the "#1225"
 * ones measure the sidebar too: the closed rail's dots and ring, and the open list's caret. They are
 * the maintainer's rulings, and jsdom cannot see any of them.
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
  narrow: { width: 800, height: 900 },   // < 900: sidebar collapsed; the chat stays in flow beside the Desk (#925), folding to its strip when the two minimums do not fit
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

for (const [band, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`#3190 C65 final — sidebar overlay visual (${band}, ${viewport.width}px)`, () => {
    test(`${band} at rest`, async ({ page }) => {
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
 *  (c) the switcher label, in the band since #1215, has a rendered width and
 *  text, (d) no two controls in the row overlap horizontally.
 * They are about the composer box and the band only, not the sidebar, so the rule at the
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
    expect(controls.map((c) => c.id), 'attach and Send, and nothing else (#1215)').toHaveLength(2);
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
 * #905b, #1215: the shrink rule is "only when it does not fit". The chat's band measures its own content
 * (`data-compact`, set by `fitChatBand`), so the words stay spelled out whenever they fit and the order
 * holds at any width: Crew and New session become icons (1), the session name shortens (2), the place's
 * name shortens (3), then the place is its dot and the session name leads (4). The message box's row holds
 * only attach and Send, and never shrinks.
 */
const CHAT_BAND = '[data-testid="chat-band"]';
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
    const newText = await textFits(page, '[data-testid="ss-new-line"] .ss-word');
    expect(newText.clipped, '"New session" is not clipped away').toBe(false);
    expect(newText.rendered, '"New session" is fully visible').toBeGreaterThanOrEqual(newText.natural - 0.5);
    const sendText = await textFits(page, '.composer-row .send-btn .composer-btn-label');
    expect(sendText.clipped, 'Send word is not clipped away').toBe(false);
    expect(sendText.rendered, 'Send word is fully visible').toBeGreaterThanOrEqual(sendText.natural - 0.5);
    await expect(page.locator(CHAT_BAND)).toHaveAttribute('data-compact', '0');
  });
}

test('#905b in a 284px band New session is a plus with its name kept, the trigger keeps its floor, and Send keeps its word', async ({ page }) => {
  await openComposer(page, 800);
  await setBandWidth(page, 284);
  await expect(page.locator(CHAT_BAND)).not.toHaveAttribute('data-compact', '0');
  const newBtn = page.locator('[data-testid="ss-new-line"]');
  expect((await newBtn.locator('.ss-word').boundingBox())!.width, '"New session" words are hidden').toBeLessThanOrEqual(1.5);
  const control = await page.locator(CHAT_BAND).evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--desk-control-h')));
  expect((await newBtn.boundingBox())!.width, 'the plus is square').toBeCloseTo(control, 0);
  await expect(page.getByRole('button', { name: 'New session' })).toBeVisible(); // still named for screen readers
  const sendText = await textFits(page, '.composer-row .send-btn .composer-btn-label');
  expect(sendText.rendered, 'Send keeps its word').toBeGreaterThanOrEqual(sendText.natural - 0.5);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  const trigger = (await page.locator('[data-testid="ss-trigger"]').boundingBox())!;
  expect(trigger.width, 'the trigger keeps its floor').toBeGreaterThanOrEqual((await bandTokens(page)).sessionMinLast - 0.5);
});

/** Sets the band's own width (not the window's), to push its content past it. */
async function setBandWidth(page: import('@playwright/test').Page, w: number | null) {
  await page.locator(CHAT_BAND).evaluate((el, v) => { (el as HTMLElement).style.width = v === null ? '' : `${v}px`; }, w);
}
/** The band's floors and type size, as the page resolves them. */
async function bandTokens(page: import('@playwright/test').Page) {
  return page.locator(CHAT_BAND).evaluate((el) => {
    const px = (n: string) => parseFloat(getComputedStyle(el).getPropertyValue(n));
    return { sessionMin: px('--chat-band-session-min'), sessionMinLast: px('--chat-band-session-min-last'), placeMin: px('--chat-band-place-min'), name: px('--chat-band-name-size') };
  });
}

/**
 * The fixture cannot open a named session, so a long label is set by replacing
 * the label span's text, which is what the app does when it opens a session
 * whose title is long. The band is then narrowed by styling the band itself (not
 * the window) to push the content past it.
 */
async function setLongLabel(page: import('@playwright/test').Page) {
  await page.locator('[data-testid="ss-trigger"] .ss-name').evaluate((el) => {
    el.textContent = 'Week 50 planning with the whole crew and every follow-up from the review';
  });
}
test('#905b a long label at 1400px is cut at its 32ch cap and the words stay', async ({ page }) => {
  await openComposer(page, 1400);
  await setLongLabel(page);
  await expect(page.locator(CHAT_BAND)).toHaveAttribute('data-compact', '0');
  expect((await collectOverlaps(page)).problems, 'the band fits').toEqual([]);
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
  const newText = await textFits(page, '[data-testid="ss-new-line"] .ss-word');
  expect(newText.rendered, '"New session" still fully visible').toBeGreaterThanOrEqual(newText.natural - 0.5);
});

test('#905b a long label in a narrower band: New session is a plus before the name shortens, and Send is untouched', async ({ page }) => {
  await openComposer(page, 1000);
  await setLongLabel(page);
  const levels: number[] = [];
  for (const width of [640, 360, 320, 284]) {
    await setBandWidth(page, width);
    await expect.poll(async () => (await collectOverlaps(page)).problems, { message: `the band fits at ${width}px` }).toEqual([]);
    levels.push((await settledState(page, `settled at ${width}`)).level);
  }
  expect(levels[0], 'all in words at 640').toBe(0);
  expect(levels[1], 'the name shortens once the buttons are icons').toBe(2);
  for (let i = 1; i < levels.length; i++) expect(levels[i], `never shallower as the band narrows: ${levels}`).toBeGreaterThanOrEqual(levels[i - 1]);
  const sendWord = await textFits(page, '.composer-row .send-btn .composer-btn-label');
  expect(sendWord.rendered, 'Send keeps its word').toBeGreaterThanOrEqual(sendWord.natural - 0.5);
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
 * #1078, #1215 (part of #799): a session open in the chat's band, in the real
 * engine. The old measurement looked only at the row's children, so a part
 * could paint past the trigger's box while the row still "fit". These tests
 * read real boxes: no two items of the band overlap, and every inner part of
 * the trigger lies inside the trigger, at wide and narrow widths.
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
  opts: { title: string; origin: string; projectId?: string; crew?: number; back?: boolean },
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
    app.activeSessionOrigin.set(o.origin);
    app.jobSessionBackTarget.set(o.back ? 'the-session-before' : null);
    rec.openSessionRecord.set({
      id: 'seeded-session', project_id: o.projectId ?? 'workspace', title: o.title, origin: o.origin,
      agent_id: 'agent-0', crew_agent_ids: o.crew ? JSON.stringify(Array.from({ length: o.crew }, (_, i) => `agent-${i + 1}`)) : null,
      created_at: '2026-12-01T10:00:00Z', last_active_at: '2026-12-01T10:00:00Z', hidden_at: null, is_active: true,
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

/** Overlaps among the band's items and the trigger's inner parts, from real boxes. */
async function collectOverlaps(page: import('@playwright/test').Page) {
  return page.locator(CHAT_BAND).evaluate((row) => {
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
    if (sorted[0].r.left < rowBox.left - EPS) problems.push(`${sorted[0].id} past the band's left edge`);
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].r.right > rowBox.right + EPS) problems.push(`${sorted[i].id} past the band's right edge by ${(sorted[i].r.right - rowBox.right).toFixed(1)}`);
      if (i > 0 && sorted[i - 1].r.right > sorted[i].r.left + EPS) {
        problems.push(`${sorted[i - 1].id} overlaps ${sorted[i].id} by ${(sorted[i - 1].r.right - sorted[i].r.left).toFixed(1)}`);
      }
    }
    const trigger = row.querySelector('[data-testid="ss-trigger"]')!;
    const tb = trigger.getBoundingClientRect();
    const parts: Record<string, number> = {};
    for (const part of Array.from(trigger.querySelectorAll('.ss-name, .ss-chev'))) {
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

/** What the user can see in the band right now. */
async function visibleState(page: import('@playwright/test').Page) {
  return page.locator(CHAT_BAND).evaluate((row) => {
    const shown = (sel: string) => {
      const el = row.querySelector(sel) as HTMLElement | null;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== 'none' && r.width > 1.5 && r.height > 1.5;
    };
    const name = row.querySelector('[data-testid="ss-trigger"] .ss-name') as HTMLElement;
    const place = row.querySelector('[data-testid="chat-band-place"]') as HTMLElement | null;
    const trigger = row.querySelector('[data-testid="ss-trigger"]') as HTMLElement;
    const px = (n: number) => Math.round(n * 10) / 10;
    return {
      level: Number((row as HTMLElement).dataset.compact),
      dot: shown('[data-testid="chat-band-dot"]'),
      place: shown('[data-testid="chat-band-place"]'),
      placeCut: !!place && place.scrollWidth > place.clientWidth + 1,
      placeWidth: place ? px(place.getBoundingClientRect().width) : 0,
      tag: shown('[data-testid="ss-job-cue"]'),
      back: shown('[data-testid="chat-band-back"]'),
      newButton: shown('[data-testid="ss-new-line"]'),
      newWords: shown('[data-testid="ss-new-line"] .ss-word'),
      crewButton: shown('[data-testid="ss-crew-btn"]') || shown('[data-testid="ss-crew-add-btn"]'),
      crewWords: shown('.ss-crew .ss-word'),
      crewCount: row.querySelector('.ss-crew-count')?.textContent ?? null,
      nameTruncated: name.scrollWidth > name.clientWidth + 1,
      nameWidth: px(name.getBoundingClientRect().width),
      nameSize: parseFloat(getComputedStyle(name).fontSize),
      triggerWidth: px(trigger.getBoundingClientRect().width),
      buttonGap: ((c, n) => (c && n ? px(n.getBoundingClientRect().left - c.getBoundingClientRect().right) : null))(row.querySelector('.ss-crew'), row.querySelector('.ss-new')),
      bandGap: parseFloat(getComputedStyle(row).columnGap),
    };
  });
}

/** The visible state once two reads in a row agree (the band has re-measured). */
async function settledState(page: import('@playwright/test').Page, message: string) {
  let prev = '';
  let cur = '';
  await expect.poll(async () => { prev = cur; cur = JSON.stringify(await visibleState(page)); return cur === prev; }, { message }).toBe(true);
  return JSON.parse(cur) as Awaited<ReturnType<typeof visibleState>>;
}

test('#1078 a job session open: no two controls overlap and the name stays inside the trigger (800 to 1400 wide, band narrowed to 256)', async ({ page }) => {
  await openJobSession(page, 1400);
  await expect(page.locator('[data-testid="ss-job-cue"]'), 'the job tag is visible at the wide width').toBeVisible();
  const report: string[] = [];
  const check = async (label: string) => {
    let last = await collectOverlaps(page);
    await expect.poll(async () => { last = await collectOverlaps(page); return last.problems; }, { message: label }).toEqual([]);
    report.push(`${label}: level ${last.level}, ${last.count} items, parts ${JSON.stringify(last.parts)}`);
    expect(last.count, 'the band has its items: the dot, the picker, the tag, and Crew').toBe(4);
  };
  for (const width of [1400, 1000, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await check(`window ${width}`);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  for (const band of [400, 340, 300, 256]) {
    await setBandWidth(page, band);
    await check(`band ${band}`);
  }
  console.log(report.join('\n'));
});

test('#1078 at 1400 with a job session open nothing is dropped: level 0, the dot, the tag, and the words', async ({ page }) => {
  await openJobSession(page, 1400);
  await expect(page.locator(CHAT_BAND)).toHaveAttribute('data-compact', '0');
  const v = await visibleState(page);
  expect(v.dot, 'the dot shows').toBe(true);
  expect(v.place, 'a job visit shows the place as its dot only (#1215)').toBe(false);
  expect(v.tag, 'the job tag shows').toBe(true);
  expect(v.crewWords, 'Crew keeps its word').toBe(true);
  expect(v.newButton, 'no New session on a job visit (#1215)').toBe(false);
  await expect(page.locator('[data-testid="ss-trigger"]')).toHaveAttribute('aria-label', `Switch session. Open: ${JOB_TITLE} \u00b7 Home. Job session`);
});

test('#1078 stepping the band down: icons first, then the session name, then the place name, then the dot with the name leading', async ({ page }) => {
  await openComposer(page, 1400);
  await seedOpenSession(page, { title: LONG_TITLE, origin: 'user', projectId: 'proj_1' });
  const t = await bandTokens(page);
  const seen: Awaited<ReturnType<typeof visibleState>>[] = [];
  for (let band = 860; band >= 256; band -= 24) {
    await setBandWidth(page, band);
    const v = await settledState(page, `settled at ${band}`);
    const note = `band ${band}: ${JSON.stringify(v)}`;
    seen.push(v);
    expect(v.dot, `the dot always shows: ${note}`).toBe(true);
    expect(v.newWords, `the buttons keep or lose their words together: ${note}`).toBe(v.crewWords);
    if (v.level >= 1) expect(v.newWords, `icons come first: ${note}`).toBe(false);
    if (v.placeCut) expect(v.level, `the place name shortens only at step 3: ${note}`).toBe(3);
    if (!v.place) expect(v.level, `the place is its dot only at the last step: ${note}`).toBe(4);
    expect(v.nameSize === t.name, `the session name leads in the place's size only at the last step: ${note}`).toBe(v.level === 4);
    if (v.level < 4) expect(v.triggerWidth, `the session name keeps its floor: ${note}`).toBeGreaterThanOrEqual(t.sessionMin - 0.5);
    if (v.place) expect(v.placeWidth, `the place name keeps its floor: ${note}`).toBeGreaterThanOrEqual(t.placeMin - 0.5);
  }
  const levels = seen.map((v) => v.level);
  expect([...new Set(levels)], `every step is used, in order: ${levels.join('')}`).toEqual([0, 1, 2, 3, 4]);
  console.log('levels by band step: ' + levels.join(''));
});

test('#1078 a title past the 32ch cap truncates at the cap and costs nothing else', async ({ page }) => {
  await openOrdinarySession(page, 1400, LONG_TITLE);
  const v = await settledState(page, 'settled at 1400');
  expect(v.nameTruncated, 'the long title is cut by an ellipsis').toBe(true);
  expect(v.level, 'nothing gave way').toBe(0);
  expect(v.place, 'the place keeps its name').toBe(true);
  expect(v.newWords, '"New session" keeps its words').toBe(true);
  expect(v.crewWords, 'Crew keeps its word').toBe(true);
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

/**
 * #910 (part of #799): the board's folder tabs, in the real engine. Bounding
 * boxes only, no screenshots. jsdom has no layout, so the fit (which tabs
 * show and which go under More) is proven here. The page's own canvas store
 * is imported by URL from the dev server (the same module instance the app
 * uses) and set to the project's board, with the mock answering the board's
 * two data commands.
 */
const BOARD_PROJECT_ID = 'proj_1';
const BOARD_MANY = ['Ads', 'Content', 'Design', 'Launch', 'Planning', 'Research', 'Video Scripts', 'Weekly Reviews'];
const BOARD_LONG = 'Zebra crossing review folder with a name that keeps going far past any width a tab row could give it, on purpose, to be cut';

function boardRows(folderNames: string[]) {
  const stamp = new Date().toISOString();
  const project = {
    id: BOARD_PROJECT_ID, name: 'Website Redesign', category: 'Work', is_favorite: true, parent_id: null,
    sort_order: 0, default_folder_id: 'fld_0', created_at: stamp, updated_at: stamp,
  };
  const folders = folderNames.map((name, i) => ({
    id: `fld_${i}`, name, parent_id: BOARD_PROJECT_ID, sort_order: i, is_system: false, created_at: stamp, updated_at: stamp,
  }));
  const system = { id: 'fld_sys', name: 'Attachments', parent_id: BOARD_PROJECT_ID, sort_order: 99, is_system: true, created_at: stamp, updated_at: stamp };
  return { project, folders, all: [project, ...folders, system] };
}

/**
 * #925 Piece B: the Desk opening from Home is a motion (the frame slides in, the chat glides to its
 * place). A test that opens a page from Home and then reads boxes reads them once that motion has
 * ended, on the engine's own state: no animation on the frame, the body, or the chat, and the page's
 * phase (`data-desk`) is `open`. No timer. The Desk's own boxes do not move during the motion (B14), so
 * what this waits out is the frame's slide and fade (a painted rectangle off by up to the token distance,
 * a click point read mid-slide) and the chat's own width glide, which is by design.
 */
async function settleDeskMotion(page: import('@playwright/test').Page) {
  await expect.poll(() => page.evaluate(() => {
    const app = document.querySelector('.app') as HTMLElement;
    const running = document.getAnimations().filter((a) => {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      return !!t && (t.matches('.desk-frame') || t.matches('.app > .chat-panel') || t.matches('[data-testid="desk-frame-body"]'));
    });
    return running.length === 0 && app.dataset.desk === 'open';
  }), { message: 'the Desk has finished opening' }).toBe(true);
}

async function openFolderBoard(page: import('@playwright/test').Page, width: number, folderNames: string[], settings: Record<string, string> = {}) {
  const rows = boardRows(folderNames);
  await page.setViewportSize({ width, height: 900 });
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_project_notes_for_kanban') {
        return data.folders.map((f: any, i: number) => ({
          id: `card_${i}`, title: `Card ${i}`, content_preview: '', status: 'cabinet', priority: 'medium',
          project_id: data.projectId, folder_id: f.id, sort_order: i, tags: [], created_at: stamp, updated_at: stamp,
        }));
      }
      if (cmd === 'get_folders') return data.folders;
      if (cmd === 'get_ai_setting' && args.key in data.settings) return data.settings[args.key];
      if (cmd === 'set_ai_setting') data.settings[args.key] = args.value;
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({
      view: 'kanban', data: {},
      context: { projectId: data.projectId, projectName: data.projectName },
    });
  }, { projectId: BOARD_PROJECT_ID, projectName: rows.project.name, folders: rows.folders, settings });
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="folder-tabs"] [role="tablist"]')).toBeVisible();
  await settleDeskMotion(page);
}

/**
 * Real boxes of the row, its tabs, More, the "+" (#912), and the measuring row's
 * widths. `row` is the outer measured row (`[data-fit-row]`, which holds the
 * tablist and the "+"). `padRight` includes the gap and the measured width the
 * fit reserves for the "+", so the #910 tests that compute the room from the
 * row's padding keep their meaning.
 */
async function folderTabBoxes(page: import('@playwright/test').Page) {
  return page.locator('[data-testid="folder-tabs"]').evaluate((wrap) => {
    const row = wrap.querySelector('[data-fit-row]') as HTMLElement;
    const list = wrap.querySelector('[role="tablist"]') as HTMLElement;
    const rowBox = row.getBoundingClientRect();
    const cs = getComputedStyle(row);
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const tabs = Array.from(list.querySelectorAll('[role="tab"]')).map((t) => ({
      name: t.querySelector('.folder-tab-name')?.textContent ?? '',
      selected: t.getAttribute('aria-selected') === 'true',
      ...rect(t),
    }));
    const moreEl = list.querySelector('[aria-label="More folders"]');
    const more = moreEl ? { ...rect(moreEl), count: Number(moreEl.querySelector('.folder-tab-count')?.textContent) } : null;
    const plusEl = wrap.querySelector('[data-fit-trailing] button');
    const plus = plusEl ? rect(plusEl) : null;
    const measure = Array.from(wrap.querySelectorAll('[data-measure="tab"]')).map((t) => t.getBoundingClientRect().width);
    const moreMeasure = (wrap.querySelector('[data-measure="more"]') as HTMLElement).getBoundingClientRect().width;
    const trailingMeasure = (wrap.querySelector('[data-measure="trailing"]') as HTMLElement).getBoundingClientRect().width;
    const gap = parseFloat(cs.columnGap) || 0;
    return {
      row: { left: rowBox.left, right: rowBox.right, width: rowBox.width },
      padLeft: parseFloat(cs.paddingLeft) || 0,
      padRight: (parseFloat(cs.paddingRight) || 0) + gap + trailingMeasure,
      realPadRight: parseFloat(cs.paddingRight) || 0,
      gap,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      tabs, more, plus, measure, moreMeasure, trailingMeasure,
    };
  });
}
type FolderTabBoxes = Awaited<ReturnType<typeof folderTabBoxes>>;

/** What must hold at any width: inside the row, no overlap, no sideways scroll, More count equals the hidden number. */
function folderTabProblems(b: FolderTabBoxes, folderCount: number): string[] {
  const EPS = 0.5;
  const problems: string[] = [];
  const items = [
    ...b.tabs.map((t) => ({ id: t.name, ...t })),
    ...(b.more ? [{ id: 'More', name: 'More', selected: false, ...b.more }] : []),
    ...(b.plus ? [{ id: '+', name: '+', selected: false, ...b.plus }] : []),
  ].sort((p, q) => p.left - q.left);
  if (!b.plus) problems.push('the "+" is missing');
  else {
    if (items[items.length - 1].id !== '+') problems.push('the "+" is not the last item in the row');
    if (Math.abs(b.plus.width - 32) > EPS || Math.abs(b.plus.height - 32) > EPS) problems.push(`the "+" is ${b.plus.width} by ${b.plus.height}, not 32 by 32`);
    if (b.trailingMeasure <= 0) problems.push('no width is reserved for the "+"');
  }
  for (const [i, it] of items.entries()) {
    if (it.width <= 0) problems.push(`${it.id} has no width`);
    if (it.left < b.row.left - EPS) problems.push(`${it.id} starts left of the row`);
    if (it.right > b.row.right + EPS) problems.push(`${it.id} ends ${(it.right - b.row.right).toFixed(1)} past the row`);
    if (i > 0 && items[i - 1].right > it.left + EPS) problems.push(`${items[i - 1].id} overlaps ${it.id}`);
  }
  if (b.scrollWidth > b.clientWidth + EPS) problems.push(`the row scrolls sideways (${b.scrollWidth} > ${b.clientWidth})`);
  if (b.tabs[0]?.name !== 'All cards') problems.push('All cards is not first');
  const visibleFolders = b.tabs.length - 1;
  const hidden = folderCount - visibleFolders;
  if (hidden > 0 && b.more?.count !== hidden) problems.push(`More says ${b.more?.count} but ${hidden} are hidden`);
  if (hidden === 0 && b.more) problems.push('More shows although nothing is hidden');
  return problems;
}

for (const [band, viewport] of Object.entries(VIEWPORTS)) {
  test(`#910 folder tabs fit the Desk (${band}, ${viewport.width}px)`, async ({ page }) => {
    await openFolderBoard(page, viewport.width, [...BOARD_MANY, BOARD_LONG]);
    let last = await folderTabBoxes(page);
    await expect.poll(async () => { last = await folderTabBoxes(page); return folderTabProblems(last, BOARD_MANY.length + 1); }).toEqual([]);
    // #1262: "Columns" takes room in the row, so at the narrow window All cards can be the only tab left.
    expect(last.tabs.length, 'All cards, and at least one folder above the narrow window').toBeGreaterThanOrEqual(band === 'narrow' ? 1 : 2);
    console.log(`#910 ${viewport.width}: row ${last.row.width.toFixed(1)} wide, ${last.tabs.length} tabs, More ${last.more ? last.more.count : 'none'}`);
  });
}

// #1262: 1100, not 1000: "Columns" takes room in the row, so three folders no longer fit at 1000.
for (const width of [1100, 1400]) {
  test(`#910 words stay spelled out when they fit (${width}px)`, async ({ page }) => {
    await openFolderBoard(page, width, ['Ads', 'Launch', 'Notes']);
    const b = await folderTabBoxes(page);
    expect(b.tabs.map((t) => t.name)).toEqual(['All cards', 'Ads', 'Launch', 'Notes']);
    expect(b.more, 'no folder is under More').toBeNull();
    expect(folderTabProblems(b, 3)).toEqual([]);
  });
}

/**
 * The Desk's width is not a steady function of the window's: the chat's width
 * is clamped by the layout rule and can fold to its strip (#925), so the Desk
 * at 800 is not simply narrower than at 900. These two tests therefore
 * narrow the tab row's own box, one step at a time, which is the input the fit
 * reads.
 */
async function setTabRowWidth(page: import('@playwright/test').Page, w: number | null) {
  await page.locator('[data-testid="folder-tabs"]').evaluate((el, v) => {
    (el as HTMLElement).style.width = v === null ? '' : `${v}px`;
  }, w);
}

test('#910 stepping the window down: folders go under More from the end, one at a time; the More number equals the hidden number; All cards never goes under More; and when More shows, the next tab would not have fit', async ({ page }) => {
  // #1262: 1800 wide, so every folder still fits at the first step with "Columns" in the row.
  await openFolderBoard(page, 1800, BOARD_MANY);
  const start = Math.floor((await folderTabBoxes(page)).row.width);
  const report: string[] = [];
  let previousHidden = 0;
  for (let width = start; width >= 270; width -= 10) {
    await setTabRowWidth(page, width);
    let b = await folderTabBoxes(page);
    await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, BOARD_MANY.length); }, { message: `settled at ${width}` }).toEqual([]);
    expect(Math.round(b.row.width), `the row is ${width} wide`).toBe(width);
    const visible = b.tabs.map((t) => t.name);
    // The visible tabs are the first ones, in name order, with All cards first.
    expect(visible, `the visible tabs at ${width} are a prefix`).toEqual(['All cards', ...BOARD_MANY.slice(0, visible.length - 1)]);
    const hidden = BOARD_MANY.length - (visible.length - 1);
    expect(hidden, `never fewer hidden as the row narrows (${width})`).toBeGreaterThanOrEqual(previousHidden);
    // One at a time, except when More first appears and takes its own room.
    expect(hidden - previousHidden, `how many went at this step (${width})`).toBeLessThanOrEqual(previousHidden === 0 ? 2 : 1);
    previousHidden = hidden;
    if (b.more) {
      // The next tab, with More still reserved, would not have fit in the row's content box.
      const k = visible.length;
      const available = b.row.width - b.padLeft - b.padRight;
      const taken = b.measure.slice(0, k + 1).reduce((a, w) => a + w, 0) + b.gap * k;
      const stillHidden = BOARD_MANY.length - k > 0;
      const candidate = taken + (stillHidden ? b.gap + b.moreMeasure : 0);
      expect(candidate, `at ${width} one more tab (${BOARD_MANY[k - 1]}) would not have fit`).toBeGreaterThan(available + 0.5);
    }
    report.push(`row ${width}: ${visible.length - 1} folders shown, More ${b.more ? b.more.count : 'none'}`);
  }
  expect(previousHidden, 'at the narrowest, folders are under More').toBeGreaterThan(0);
  console.log('#910 stepping down:\n' + report.join('\n'));
});

async function selectFolderTab(page: import('@playwright/test').Page, name: string) {
  const row = page.locator('[data-testid="folder-tabs"] [role="tablist"]');
  const tab = row.locator('[role="tab"]', { hasText: name });
  if ((await tab.count()) === 0) {
    await page.locator('[aria-label="More folders"]').click();
    await page.locator('[role="menuitem"]', { hasText: name }).click();
  } else {
    await tab.click();
  }
  await expect(row.locator('[role="tab"][aria-selected="true"]')).toContainText(name);
}

test('#910 the selected folder stays visible as the window narrows', async ({ page }) => {
  await openFolderBoard(page, 1400, BOARD_MANY);
  const last = BOARD_MANY[BOARD_MANY.length - 1];
  await selectFolderTab(page, last);
  const start = Math.floor((await folderTabBoxes(page)).row.width);
  const report: string[] = [];
  for (const width of [start, 800, 600, 500, 400, 320]) {
    await setTabRowWidth(page, width);
    let b = await folderTabBoxes(page);
    await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, BOARD_MANY.length); }, { message: `settled at ${width}` }).toEqual([]);
    expect(b.tabs.filter((t) => t.selected).map((t) => t.name), `the selected tab is in the row at ${width}`).toEqual([last]);
    expect(b.tabs[0].name).toBe('All cards');
    report.push(`row ${width}: ${b.tabs.map((t) => t.name).join(' | ')}${b.more ? ` | More ${b.more.count}` : ''}`);
  }
  console.log('#910 selected stays:\n' + report.join('\n'));
});

test('#910 a folder name wider than the row is cut with an ellipsis inside the row', async ({ page }) => {
  await openFolderBoard(page, 800, ['Ads', 'Content', BOARD_LONG]);
  await selectFolderTab(page, 'Zebra crossing');
  const name = page.locator('[data-testid="folder-tabs"] [role="tab"][aria-selected="true"] .folder-tab-name');
  const cut = () => name.evaluate((el) => {
    const e = el as HTMLElement;
    return { cut: e.scrollWidth > e.clientWidth + 1, overflow: getComputedStyle(e).textOverflow };
  });
  // At the row's own width the name is cut at the tab's cap.
  let b = await folderTabBoxes(page);
  await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, 3); }).toEqual([]);
  expect(await cut()).toEqual({ cut: true, overflow: 'ellipsis' });
  // And in a row narrower than the cap the tab gives way inside the row.
  // 300 not 240: the row cannot hold less than about 295px (padding 36, #1221: the columns' side
  // less a tab's own, on both sides; All cards 99, the shrunk tab 28, More 94, the 32px "+", three
  // 2px gaps), so a narrower row is not a valid state to test. The app's narrowest row is 398.
  for (const width of [310, 300]) {
    await setTabRowWidth(page, width);
    await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, 3); }, { message: `settled at ${width}` }).toEqual([]);
    const selected = b.tabs.filter((t) => t.selected);
    expect(selected.map((t) => t.name)).toEqual([expect.stringContaining('Zebra crossing')]);
    expect(selected[0].right, `the long tab ends inside the ${width} row`).toBeLessThanOrEqual(b.row.right + 0.5);
    expect(await cut()).toEqual({ cut: true, overflow: 'ellipsis' });
  }
});

for (const [band, viewport] of Object.entries(VIEWPORTS)) {
  test(`#910 the More menu stays inside the window and the viewport (${band}, ${viewport.width}px)`, async ({ page }) => {
    await openFolderBoard(page, viewport.width, [...BOARD_MANY, BOARD_LONG]);
    const more = page.locator('[aria-label="More folders"]');
    await expect(more).toBeVisible();
    await more.click();
    const menu = page.locator('[data-testid="folder-tabs"] [role="menu"]');
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    const EPS = 0.5;
    expect(box!.x, 'menu left edge inside the window').toBeGreaterThanOrEqual(-EPS);
    expect(box!.y, 'menu top inside the window').toBeGreaterThanOrEqual(-EPS);
    expect(box!.x + box!.width, 'menu right edge inside the window').toBeLessThanOrEqual(viewport.width + EPS);
    expect(box!.y + box!.height, 'menu bottom inside the window').toBeLessThanOrEqual(900 + EPS);
    console.log(`#910 More menu at ${viewport.width}: x ${box!.x.toFixed(1)} to ${(box!.x + box!.width).toFixed(1)}, y ${box!.y.toFixed(1)} to ${(box!.y + box!.height).toFixed(1)}`);
  });
}

/**
 * #913 and #914 (part of #799): the board header's gear and the card menu's
 * "Move to...", in the real engine. Bounding boxes only, no screenshots. jsdom
 * has no layout, so what must hold on screen is proven here: the gear, New
 * Note, and the project name stay inside the header and never overlap; the
 * gear is there on both sides of each header tier edge; a long name is cut
 * with an ellipsis; the card menu and the move list stay inside the window at
 * every corner. The Desk is narrowed by CSS on the board's own box, as
 * `setBandWidth` does for the chat's band.
 */
const GEAR_LONG_NAME = 'Quarterly planning and launch review for the whole team'.padEnd(60, 'x');
const MENU_OTHER_FOLDERS = Array.from({ length: 40 }, (_, i) => `Other folder ${String(i).padStart(2, '0')}`);

function menuRows(folderNames: string[], otherFolderNames: string[], projectName: string, category?: string | null) {
  const stamp = new Date().toISOString();
  const base = boardRows(folderNames);
  const project = { ...base.project, name: projectName, ...(category === undefined ? {} : { category }) };
  const other = { id: 'proj_other', name: 'Other Project', category: 'Work', is_favorite: false, parent_id: null, sort_order: 1, created_at: stamp, updated_at: stamp };
  const otherFolders = otherFolderNames.map((name, i) => ({
    id: `ofld_${i}`, name, parent_id: 'proj_other', sort_order: i, is_system: false, created_at: stamp, updated_at: stamp,
  }));
  return { project, folders: base.folders, all: [project, ...base.folders, ...otherFolders, other, base.all[base.all.length - 1]] };
}

async function openMenuBoard(
  page: import('@playwright/test').Page,
  size: { width: number; height: number },
  opts: { projectName?: string; folderNames?: string[]; otherFolderNames?: string[]; category?: string | null; categories?: Array<{ category: string; color: string }> } = {},
) {
  const rows = menuRows(opts.folderNames ?? ['Ads', 'Content', 'Design'], opts.otherFolderNames ?? ['Inbox', 'Archive'], opts.projectName ?? 'Website Redesign', opts.category);
  await page.setViewportSize(size);
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_project_notes_for_kanban') {
        return data.folders.map((f: any, i: number) => ({
          id: `card_${i}`, title: `Card ${i}`, content_preview: '', status: 'cabinet', priority: 'medium',
          project_id: data.projectId, folder_id: f.id, sort_order: i, tags: [], created_at: stamp, updated_at: stamp,
        }));
      }
      if (cmd === 'get_folders') return data.folders;
      if (cmd === 'list_categories' && data.categories) return data.categories;
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({
      view: 'kanban', data: {},
      context: { projectId: data.projectId, projectName: data.projectName },
    });
  }, { projectId: BOARD_PROJECT_ID, projectName: rows.project.name, folders: rows.folders, categories: opts.categories ?? null });
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('.pane-card').first()).toBeVisible();
  await settleDeskMotion(page);
}

/**
 * #1139: the Desk's header band. One band in the frame, so the same measurements
 * serve the board and a note. Every number is read from the page, none is typed.
 * The band's hidden measuring row has no test id and no title, so a test id
 * lookup can only find the real buttons.
 */
const BAND = '[data-testid="desk-band"]';

/** Narrows the Desk frame so the band's content box is `contentWidth` wide (the width the narrow rule keys on). */
async function setBoardContentWidth(page: import('@playwright/test').Page, contentWidth: number | null) {
  await page.evaluate((w) => {
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
    const band = frame.querySelector('[data-testid="desk-band"]') as HTMLElement;
    if (w === null) { frame.style.width = ''; frame.style.flex = ''; return; }
    const cs = getComputedStyle(band);
    const content = () => band.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    frame.style.flex = 'none';
    frame.style.width = `${w + 200}px`;
    // One correction for the frame's border and the band's padding, whatever they are.
    frame.style.width = `${w + 200 + (w - content())}px`;
  }, contentWidth);
}

async function headerBoxes(page: import('@playwright/test').Page) {
  return page.locator(BAND).evaluate((header) => {
    const r = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const byId = (id: string) => header.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const actions = header.querySelector('.desk-band__actions')!;
    const cs = getComputedStyle(header);
    // The box the name is drawn and cut in: a project's name is a button inside the h2 (#1215), a page's title is the h2.
    const name = header.querySelector('[data-testid="desk-band-name"], [data-testid="desk-band-title"]') as HTMLElement;
    const settings = byId('desk-band-settings');
    const cutButtons = Array.from(actions.querySelectorAll<HTMLElement>('button')).filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.dataset.testid);
    return {
      header: r(header)!,
      padLeft: parseFloat(cs.paddingLeft) || 0,
      padRight: parseFloat(cs.paddingRight) || 0,
      name: r(name),
      nameCut: name ? name.scrollWidth > name.clientWidth + 1 : false,
      nameOverflow: name ? getComputedStyle(name).textOverflow : '',
      gear: r(settings),
      gearText: settings ? settings.innerText.trim() : null,
      gearHasSvg: !!settings?.querySelector('svg'),
      gearTitle: settings?.getAttribute('title') ?? null,
      gearAria: settings?.getAttribute('aria-label') ?? null,
      newSheetSvg: byId('desk-band-new-sheet')?.querySelector('svg')?.innerHTML ?? null,
      newNoteSvg: byId('desk-band-new-note')?.querySelector('svg')?.innerHTML ?? null,
      newSheetGlyph: byId('desk-band-new-sheet')?.querySelector('svg')?.getAttribute('data-icon') ?? null,
      newNoteGlyph: byId('desk-band-new-note')?.querySelector('svg')?.getAttribute('data-icon') ?? null,
      newNote: r(byId('desk-band-new-note')),
      newSheet: r(byId('desk-band-new-sheet')),
      board: r(byId('desk-band-board')),
      caret: r(byId('desk-band-caret')),
      cutButtons,
      lastIsGear: !!settings && actions.lastElementChild === settings,
      newSheetIcon: !!byId('desk-band-new-sheet')?.classList.contains('desk-btn--icon'),
      newNoteIcon: !!byId('desk-band-new-note')?.classList.contains('desk-btn--icon'),
      boardIcon: !!byId('desk-band-board')?.classList.contains('desk-btn--icon'),
      mode: byId('desk-band-caret') ? 'menu' : (byId('desk-band-new-sheet')?.classList.contains('desk-btn--icon') ? 'icon' : 'full'),
    };
  });
}
type HeaderBoxes = Awaited<ReturnType<typeof headerBoxes>>;

const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: { left: number; right: number; top: number; bottom: number }, eps = 0.5) =>
  a.left < b.right - eps && b.left < a.right - eps && a.top < b.bottom - eps && b.top < a.bottom - eps;

/** What must hold at any width: inside the band, nothing overlaps or is cut, "Project settings" keeps its words and is last. */
function gearHeaderProblems(b: HeaderBoxes): string[] {
  const EPS = 0.5;
  const problems: string[] = [];
  type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
  const parts: Array<[string, Box | null]> = [
    ['name', b.name], ['Project settings', b.gear], ['New Note', b.newNote], ['New Sheet', b.newSheet], ['Board', b.board], ['caret', b.caret],
  ];
  for (const [label, box] of parts) {
    if (!box) continue;
    if (box.width <= 0) problems.push(`${label} has no width`);
    if (box.left < b.header.left + b.padLeft - EPS) problems.push(`${label} starts left of the band's padding`);
    if (box.right > b.header.right - b.padRight + EPS) problems.push(`${label} ends right of the band's padding (${box.right.toFixed(1)} > ${(b.header.right - b.padRight).toFixed(1)})`);
  }
  const present = parts.filter(([, box]) => box) as Array<[string, Box]>;
  for (let i = 0; i < present.length; i++) {
    for (let j = i + 1; j < present.length; j++) {
      if (overlaps(present[i][1], present[j][1])) problems.push(`${present[i][0]} overlaps ${present[j][0]}`);
    }
  }
  if (!b.gear) return [...problems, 'there is no Project settings button'];
  if (!['Project settings', 'Settings'].includes(b.gearText ?? '') || b.gearHasSvg) problems.push(`Project settings lost its words ("${b.gearText}", svg ${b.gearHasSvg})`);
  if (b.gearTitle !== 'Project settings' || b.gearAria !== 'Project settings') problems.push(`Project settings lost its title or accessible name ("${b.gearTitle}", "${b.gearAria}")`);
  // Matt, Dec 19: "Settings" comes before either create button loses its label.
  if (b.gearText === 'Project settings' && (b.newSheetIcon || b.newNoteIcon || b.caret)) problems.push('a create button lost its label while the settings button still read "Project settings"');
  if (!b.lastIsGear) problems.push('Project settings is not the last button');
  if (b.cutButtons.length) problems.push(`cut buttons: ${b.cutButtons.join(', ')}`);
  if (b.newNote && Math.abs(b.gear.height - b.newNote.height) > EPS) problems.push(`Project settings is ${b.gear.height} tall, New Note ${b.newNote.height}`);
  return problems;
}

for (const width of [700, 800, 1000, 1400]) {
  test(`#913 Project settings, New Note, and the project name stay inside the band and never overlap (${width}px, a 60-character name)`, async ({ page }) => {
    expect(GEAR_LONG_NAME).toHaveLength(60);
    await openMenuBoard(page, { width, height: 900 }, { projectName: GEAR_LONG_NAME });
    let b = await headerBoxes(page);
    await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: `settled at ${width}` }).toEqual([]);
    console.log(`#913 band at ${width}: mode ${b.mode}, band ${b.header.width.toFixed(1)} wide, name ${b.name!.width.toFixed(1)}${b.nameCut ? ' (cut)' : ''}, New Note ${b.newNote!.left.toFixed(1)} to ${b.newNote!.right.toFixed(1)}, Project settings ${b.gear!.left.toFixed(1)} to ${b.gear!.right.toFixed(1)}`);
  });
}

test('#913 stepping the band down: Project settings is visible, whole, and clickable at every step, and the buttons only step in the one order', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 });
  const order = ['full', 'icon', 'menu'];
  let last = -1;
  const report: string[] = [];
  for (const w of [1400, 1000, 800, 650, 520, 440]) {
    await setBoardContentWidth(page, w);
    let b = await headerBoxes(page);
    await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: `settled at ${w}` }).toEqual([]);
    const at = order.indexOf(b.mode);
    expect(at, `the buttons never step back up as the band narrows (content ${w}: ${b.mode})`).toBeGreaterThanOrEqual(last);
    last = at;
    const gear = page.locator(`${BAND} [data-testid="desk-band-settings"]`);
    await expect(gear).toBeVisible();
    await gear.click({ trial: true });
    report.push(`content ${w}: mode ${b.mode}, Project settings ${b.gear!.left.toFixed(1)} to ${b.gear!.right.toFixed(1)}`);
  }
  console.log('#913 steps:\n' + report.join('\n'));
});

/** Narrows the Desk step by step until `reached` holds; returns the boxes there. */
async function narrowUntil(page: import('@playwright/test').Page, reached: (b: HeaderBoxes) => boolean): Promise<HeaderBoxes | null> {
  // Fine steps: the window between two band steps is only tens of pixels wide.
  for (let w = 1400; w >= 300; w -= 10) {
    await setBoardContentWidth(page, w);
    let b = await headerBoxes(page);
    await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: `settled at ${w}` }).toEqual([]);
    if (reached(b)) return b;
  }
  return null;
}

test('#1139 (Dec 19) the first step down is "Settings": both create buttons still have their words, and the settings button keeps the name "Project settings"', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { projectName: GEAR_LONG_NAME });
  const b = await narrowUntil(page, (x) => x.gearText === 'Settings');
  expect(b, 'the band reaches the "Settings" step').not.toBeNull();
  expect(b!.gearText).toBe('Settings');
  expect(b!.newSheetIcon, 'New Sheet still has its words').toBe(false);
  expect(b!.newNoteIcon, 'New Note still has its words').toBe(false);
  expect(b!.gearTitle).toBe('Project settings');
  expect(b!.gearAria).toBe('Project settings');
  await expect(page.getByRole('button', { name: 'Project settings' })).toHaveCount(1);
});

test('#1139 (Dec 19) where both create buttons are icons, New Sheet shows the sheet grid and New Note shows the plus: they are not the same picture', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { projectName: GEAR_LONG_NAME });
  const b = await narrowUntil(page, (x) => x.newSheetIcon && x.newNoteIcon);
  expect(b, 'the band reaches a width where both create buttons are icons').not.toBeNull();
  expect(b!.caret, 'New Sheet is still its own button here').toBeNull();
  expect(b!.newSheetGlyph).toBe('grid');
  expect(b!.newNoteGlyph).toBe('plus');
  expect(b!.newSheetSvg).not.toBeNull();
  expect(b!.newSheetSvg).not.toBe(b!.newNoteSvg);
  expect(b!.gearText).toBe('Settings');
});

test('#913 a long project name is cut with an ellipsis inside its row', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { projectName: GEAR_LONG_NAME });
  await setBoardContentWidth(page, 560);
  let b = await headerBoxes(page);
  await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: 'settled at 560' }).toEqual([]);
  expect(b.nameCut, 'the 60-character name is cut at 560').toBe(true);
  expect(b.nameOverflow).toBe('ellipsis');
  expect(b.name!.right, 'the name ends before the first action').toBeLessThanOrEqual(Math.min(b.newNote!.left, b.newSheet?.left ?? Infinity, b.caret?.left ?? Infinity) + 0.5);
  console.log(`#913 name at 560: ${b.name!.width.toFixed(1)} wide, cut ${b.nameCut}, ${b.nameOverflow}`);
});

/**
 * #1121 (part of #799): the board header has no back arrow. Its first item is a
 * small dot in the project's category colour (read from `list_categories`, the
 * left menu's source), then the project name. Measured in the real engine, never
 * against a typed pixel number: the dot's size is read from the left menu's own
 * `.ps-cat__dot` rule in `Sidebar.svelte`, and the gap from the header's computed
 * style. Run in real Chrome here; WebKit is CI's job.
 */
const DOT_CATEGORY = 'Work';
const DOT_COLOR = '#3366cc';
const DOT_RGB = 'rgb(51, 102, 204)';
/** The left menu's own dot size, read from the `.ps-cat__dot` rule in Sidebar.svelte's source (a pin, so the two cannot drift). */
async function sidebarDotSize(page: import('@playwright/test').Page) {
  return page.evaluate(async () => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const css: string = (await load('/src/lib/components/Sidebar.svelte?raw')).default;
    const rule = /\.ps-cat__dot\s*\{([^}]*)\}/.exec(css);
    const w = /width:\s*([\d.]+)px/.exec(rule?.[1] ?? '');
    const h = /height:\s*([\d.]+)px/.exec(rule?.[1] ?? '');
    return { width: w ? parseFloat(w[1]) : NaN, height: h ? parseFloat(h[1]) : NaN };
  });
}

async function dotBoxes(page: import('@playwright/test').Page) {
  return page.locator(BAND).evaluate((header) => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, cy: (b.top + b.bottom) / 2 };
    };
    const left = header.querySelector('.desk-band__left')!;
    const dot = header.querySelector('.desk-band__left .desk-band__dot') as HTMLElement | null;
    const name = header.querySelector('[data-testid="desk-band-name"]') as HTMLElement;
    const probe = document.createElement('span');
    probe.style.background = 'var(--fg-4)';
    document.body.appendChild(probe);
    const grey = getComputedStyle(probe).backgroundColor;
    probe.remove();
    // #925 amendment 3: the width of an ellipsis in the name's own font, measured (the floor a cut name must keep).
    const ell = document.createElement('span');
    ell.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${getComputedStyle(name).font}`;
    ell.textContent = '\u2026';
    document.body.appendChild(ell);
    const ellipsisWidth = ell.getBoundingClientRect().width;
    ell.remove();
    // The band's left side at its natural width, from the hidden measuring row the band's own rule reads.
    const natural = header.querySelector('[data-measure="left"]') as HTMLElement | null;
    const naturalLeft = natural ? natural.getBoundingClientRect().width : NaN;
    const hcs = getComputedStyle(header);
    const room = header.clientWidth - (parseFloat(hcs.paddingLeft) || 0) - (parseFloat(hcs.paddingRight) || 0);
    const actionsWidth = header.querySelector('.desk-band__actions')!.getBoundingClientRect().width;
    return {
      nameText: name.textContent ?? '',
      ellipsisWidth,
      naturalLeft,
      naturalFits: naturalLeft + (parseFloat(hcs.columnGap) || 0) + actionsWidth <= room + 0.5,
      header: rect(header)!,
      padLeft: parseFloat(getComputedStyle(header).paddingLeft) || 0,
      gap: parseFloat(getComputedStyle(left).columnGap) || 0,
      backBtns: header.querySelectorAll('.back-btn').length,
      // #1215: the project's name is itself a button (it names a place). Nothing else on the left is.
      buttonsInLeft: left.querySelectorAll('button:not([data-testid="desk-band-name"])').length,
      dot: rect(dot),
      dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
      dotVisibility: dot ? getComputedStyle(dot).visibility : null,
      dotRole: dot?.getAttribute('role') ?? null,
      dotLabel: dot?.getAttribute('aria-label') ?? null,
      dotTitle: dot?.getAttribute('title') ?? null,
      grey,
      name: rect(name)!,
      nameCut: name.scrollWidth > name.clientWidth + 1,
      nameOverflow: getComputedStyle(name).textOverflow,
      actions: rect(header.querySelector('.desk-band__actions'))!,
    };
  });
}
type DotBoxes = Awaited<ReturnType<typeof dotBoxes>>;

/** #925 amendment 3 (Matt, Dec 19): a name that does not fit keeps at least its ellipsis, ends in one, and keeps its full text in the page. */
function nameFloorProblems(d: DotBoxes, fullName: string): string[] {
  const EPS = 0.5;
  const problems: string[] = [];
  if (d.name.width < d.ellipsisWidth - EPS) problems.push(`the name box collapsed below its own ellipsis (${d.name.width.toFixed(1)} < ${d.ellipsisWidth.toFixed(1)})`);
  if (d.nameText.trim() !== fullName) problems.push(`the full name is not available ("${d.nameText.trim()}")`);
  if (d.nameCut && d.nameOverflow !== 'ellipsis') problems.push('a cut name is not ended with an ellipsis');
  return problems;
}

/** Everything #1121 requires of the header at any width. Empty means it holds. */
function dotHeaderProblems(b: DotBoxes, expectedBg: string, menuDot: { width: number; height: number }): string[] {
  const EPS = 0.5;
  const problems: string[] = [];
  if (b.backBtns !== 0) problems.push(`${b.backBtns} .back-btn left in the header`);
  if (b.buttonsInLeft !== 0) problems.push(`${b.buttonsInLeft} button(s) besides the name on the band's left`);
  const d = b.dot;
  if (!d) return [...problems, 'there is no .desk-band__dot'];
  if (b.dotRole !== 'img' || b.dotVisibility !== 'visible') problems.push(`the dot is not drawn (role ${b.dotRole}, visibility ${b.dotVisibility})`);
  if (Math.abs(d.left - (b.header.left + b.padLeft)) > EPS) problems.push(`the dot starts at ${d.left.toFixed(1)}, not the header's padding edge ${(b.header.left + b.padLeft).toFixed(1)}`);
  if (Math.abs(b.name.left - (d.right + b.gap)) > EPS) problems.push(`the name starts at ${b.name.left.toFixed(1)}, not the dot's right edge plus the gap ${(d.right + b.gap).toFixed(1)}`);
  if (b.dotBg !== expectedBg) problems.push(`the dot is ${b.dotBg}, expected ${expectedBg}`);
  if (Math.abs(d.width - d.height) > EPS) problems.push(`the dot is ${d.width} by ${d.height}, not round`);
  if (Math.abs(d.width - menuDot.width) > EPS || Math.abs(d.height - menuDot.height) > EPS) problems.push(`the dot is ${d.width} by ${d.height}, the left menu's dot is ${menuDot.width} by ${menuDot.height}`);
  if (d.left < b.header.left - EPS || d.right > b.header.right + EPS) problems.push('the dot is cut by the header');
  if (Math.abs(d.cy - b.name.cy) > 1) problems.push(`the dot centre ${d.cy.toFixed(1)} and the name centre ${b.name.cy.toFixed(1)} differ`);
  // The band is one row at every width. Measured, not assumed: the actions share the name's row when they start above its bottom.
  const sameRow = b.actions.top < b.name.bottom - EPS;
  if (sameRow && Math.abs(d.cy - b.actions.cy) > 1) problems.push(`the dot centre ${d.cy.toFixed(1)} and the actions centre ${b.actions.cy.toFixed(1)} differ`);
  if (sameRow && Math.abs(b.name.cy - b.actions.cy) > 1) problems.push('the name and the actions do not share a centre');
  if (!sameRow && b.actions.top < b.name.bottom - EPS) problems.push('the stacked actions overlap the name row');
  return problems;
}

// #925 amendment 2, item 2: 900 (the app's own minimum window) replaces 800.
for (const width of [700, 900, 1000, 1400]) {
  test(`#1121 a dot in the category colour leads the board header, then the name, and no back arrow is left (${width}px)`, async ({ page }) => {
    await openMenuBoard(page, { width, height: 900 }, { category: DOT_CATEGORY, categories: [{ category: DOT_CATEGORY, color: DOT_COLOR }] });
    const menuDot = await sidebarDotSize(page);
    expect(menuDot.width, 'the left menu dot size was read from Sidebar.svelte').toBeGreaterThan(0);
    let b = await dotBoxes(page);
    await expect.poll(async () => { b = await dotBoxes(page); return dotHeaderProblems(b, DOT_RGB, menuDot); }, { message: `settled at ${width}` }).toEqual([]);
    // #925 amendment 3 (Matt, Dec 19): at the narrowest Desk a normal name may end in an ellipsis. Whether it fits is read
    // from the band's own measuring row, not from a width typed here.
    if (b.naturalFits) expect(b.nameCut, 'a short name is not cut when it fits').toBe(false);
    else expect(nameFloorProblems(b, 'Website Redesign'), 'a name that does not fit ends in an ellipsis and keeps its text').toEqual([]);
    expect(b.dotLabel).toBe(DOT_CATEGORY);
    expect(b.dotTitle).toBe(DOT_CATEGORY);
    const hb = await headerBoxes(page);
    expect(gearHeaderProblems(hb)).toEqual([]);
    console.log(`#1121 header at ${width}: dot ${b.dot!.left.toFixed(1)} to ${b.dot!.right.toFixed(1)} (${b.dot!.width} by ${b.dot!.height}), name from ${b.name.left.toFixed(1)}, gap ${b.gap}, name fits ${b.naturalFits}, cut ${b.nameCut}`);
  });
}

test('#1121 the dot keeps its place and size at each step of the narrow rule', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { category: DOT_CATEGORY, categories: [{ category: DOT_CATEGORY, color: DOT_COLOR }] });
  const menuDot = await sidebarDotSize(page);
  for (const w of [1400, 900, 720, 600, 480]) {
    await setBoardContentWidth(page, w);
    let b = await dotBoxes(page);
    await expect.poll(async () => { b = await dotBoxes(page); return dotHeaderProblems(b, DOT_RGB, menuDot); }, { message: `settled at ${w}` }).toEqual([]);
    expect(gearHeaderProblems(await headerBoxes(page))).toEqual([]);
  }
});

test('#1121 a long name is cut with an ellipsis, and the dot stays at full size and inside the header', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { projectName: GEAR_LONG_NAME, category: DOT_CATEGORY, categories: [{ category: DOT_CATEGORY, color: DOT_COLOR }] });
  const menuDot = await sidebarDotSize(page);
  await setBoardContentWidth(page, 560);
  let b = await dotBoxes(page);
  await expect.poll(async () => { b = await dotBoxes(page); return dotHeaderProblems(b, DOT_RGB, menuDot); }, { message: 'settled at 560' }).toEqual([]);
  expect(b.nameCut, 'the long name is cut').toBe(true);
  expect(b.nameOverflow).toBe('ellipsis');
  expect(gearHeaderProblems(await headerBoxes(page))).toEqual([]);
});

test('#1121 a project with no category shows the grey dot named Uncategorized, in the same place', async ({ page }) => {
  await openMenuBoard(page, { width: 1000, height: 900 }, { category: null, categories: [{ category: DOT_CATEGORY, color: DOT_COLOR }] });
  const menuDot = await sidebarDotSize(page);
  let b = await dotBoxes(page);
  await expect.poll(async () => { b = await dotBoxes(page); return dotHeaderProblems(b, b.grey, menuDot); }, { message: 'settled' }).toEqual([]);
  expect(b.dotLabel).toBe('Uncategorized');
  expect(b.dotTitle).toBe('Uncategorized');
});

/** Opens the card menu with a contextmenu event at the exact window point, then the move list. */
async function openCardMenuAt(page: import('@playwright/test').Page, x: number, y: number) {
  await page.locator('.pane-card').first().evaluate((el, pt) => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, button: 2 }));
  }, { x, y });
  const menu = page.locator('[data-testid="card-menu"]');
  await expect(menu).toBeVisible();
  return menu;
}
async function boxOf(locator: import('@playwright/test').Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function cornersCheck(page: import('@playwright/test').Page, W: number, H: number) {
  await openMenuBoard(page, { width: W, height: H }, { otherFolderNames: MENU_OTHER_FOLDERS });
  const corners: Array<[string, number, number]> = [['top left', 0, 0], ['top right', W, 0], ['bottom left', 0, H], ['bottom right', W, H], ['middle', W / 2, H / 2]];
  const EPS = 0.5;
  const report: string[] = [];
  for (const [name, x, y] of corners) {
    const menu = await openCardMenuAt(page, x, y);
    let box = await boxOf(menu);
    expect(box.x, `${name}: menu left`).toBeGreaterThanOrEqual(-EPS);
    expect(box.y, `${name}: menu top`).toBeGreaterThanOrEqual(-EPS);
    expect(box.x + box.width, `${name}: menu right`).toBeLessThanOrEqual(W + EPS);
    expect(box.y + box.height, `${name}: menu bottom`).toBeLessThanOrEqual(H + EPS);
    const small = `${box.width.toFixed(0)}x${box.height.toFixed(0)} at ${box.x.toFixed(0)},${box.y.toFixed(0)}`;
    // Inside the window is not enough: the menu must be on top, not behind the chat panel.
    expect(await menu.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!hit && el.contains(hit);
    }), `${name}: the menu is the topmost thing at its own centre`).toBe(true);

    await menu.getByRole('menuitem', { name: 'Move to...' }).click();
    const list = page.locator('[data-testid="card-menu-move-list"]');
    await expect(list).toBeVisible();
    // The list opens, the box grows, and the clamp follows the measured size.
    await expect.poll(async () => {
      const b = await boxOf(page.locator('[data-testid="card-menu"]'));
      return b.x >= -EPS && b.y >= -EPS && b.x + b.width <= W + EPS && b.y + b.height <= H + EPS;
    }, { message: `${name}: the open move list is inside the window` }).toBe(true);
    box = await boxOf(page.locator('[data-testid="card-menu"]'));
    const listBox = await boxOf(list);
    expect(listBox.y, `${name}: list top inside the menu`).toBeGreaterThanOrEqual(box.y - EPS);
    expect(listBox.y + listBox.height, `${name}: list bottom inside the menu`).toBeLessThanOrEqual(box.y + box.height + EPS);
    expect(await list.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(b.height / 2, 40));
      return !!hit && el.contains(hit);
    }), `${name}: the open list is the topmost thing at its own centre`).toBe(true);
    const scroll = await list.evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight + 1, overflowY: getComputedStyle(el).overflowY }));
    expect(scroll.scrolls, `${name}: 40 folders scroll inside the list`).toBe(true);
    expect(scroll.overflowY).toBe('auto');
    report.push(`${name}: menu ${small}; open list ${box.width.toFixed(0)}x${box.height.toFixed(0)} at ${box.x.toFixed(0)},${box.y.toFixed(0)}, list ${listBox.height.toFixed(0)} high`);

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="card-menu"]')).toHaveCount(0);
  }
  console.log(`#914 menu at the corners of ${W}x${H}:\n` + report.join('\n'));
}

test('#914 the card menu and the move list stay inside the window when opened at each corner of an 800 by 600 window, and the list scrolls with 40 folders', async ({ page }) => {
  await cornersCheck(page, 800, 600);
});

// At 1000 the chat panel is open beside the Desk, so a menu opened at the right
// edge sits over it and must be painted on top of it.
test('#914 the same at 1000 by 700 with the chat panel open: the menu and the list are on top of the chat panel', async ({ page }) => {
  await cornersCheck(page, 1000, 700);
});

test('#914 the move list uses the same roles as the New session list: one combobox, one listbox, options, and group headings', async ({ page }) => {
  await openMenuBoard(page, { width: 1000, height: 800 });
  const menu = await openCardMenuAt(page, 300, 300);
  await menu.getByRole('menuitem', { name: 'Move to...' }).click();
  const scope = page.locator('[data-testid="card-menu"]');
  await expect(scope.getByRole('combobox')).toHaveCount(1);
  await expect(scope.getByRole('listbox')).toHaveCount(1);
  expect(await scope.getByRole('option').count()).toBeGreaterThan(0);
  const groups = await scope.locator('[role="group"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(groups).toEqual(['Website Redesign', 'Other Project']);
  // The same class names the New session list uses, so the same look and the same lookups apply.
  expect(await scope.locator('.ns-opt-label').count()).toBeGreaterThan(0);
  expect(await scope.locator('.ns-opt--active').count()).toBe(1);
  // The field has focus and the current folder is shown but not selectable.
  await expect(scope.getByRole('combobox')).toBeFocused();
  expect(await scope.locator('[role="option"][aria-disabled="true"]').count()).toBe(1);
});

test('#914 in a window shorter than the open list the list is capped to the room, measured, and still scrolls', async ({ page }) => {
  const W = 800, H = 300;
  await openMenuBoard(page, { width: W, height: H }, { otherFolderNames: MENU_OTHER_FOLDERS });
  const menu = await openCardMenuAt(page, W / 2, H / 2);
  await menu.getByRole('menuitem', { name: 'Move to...' }).click();
  const list = page.locator('[data-testid="card-menu-move-list"]');
  await expect(list).toBeVisible();
  const EPS = 0.5;
  await expect.poll(async () => {
    const b = await boxOf(page.locator('[data-testid="card-menu"]'));
    return b.x >= -EPS && b.y >= -EPS && b.x + b.width <= W + EPS && b.y + b.height <= H + EPS;
  }, { message: 'the open move list is inside a 300 high window' }).toBe(true);
  const listBox = await boxOf(list);
  expect(listBox.height, 'the list is shorter than its usual 240').toBeLessThan(240);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 1), 'and it scrolls').toBe(true);
  console.log(`#914 in a ${W}x${H} window: list ${listBox.height.toFixed(0)} high`);
});

/**
 * #912 Part 1 (part of #799): the board's tab row manages folders, in the real
 * engine. Bounding boxes and hit tests only, no screenshots. jsdom has no
 * layout, so what must hold on screen is proven here: the "+" sits inside the
 * row after the last tab or More, and its measured width is reserved; the tab
 * menu and the name dialog stay inside the window; and the tab menu, the name
 * dialog, the delete confirm, and the More list are painted above the open chat
 * panel (`document.elementFromPoint` at each one's centre).
 */
const FEW_FOLDERS = ['Ads', 'Content', 'Design'];
const MANY_FOLDERS = [...BOARD_MANY, BOARD_LONG];

test.describe('#912 the "+" in the row', () => {
  for (const width of [600, 800, 1100, 1400]) {
    for (const [label, names] of [['few folders', FEW_FOLDERS], ['many folders', MANY_FOLDERS]] as const) {
      test(`#912 the "+" sits inside the row after the last tab or More, with no overlap (${width}px, ${label})`, async ({ page }) => {
        await openFolderBoard(page, width, names);
        let b = await folderTabBoxes(page);
        await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, names.length); }, { message: `settled at ${width}` }).toEqual([]);
        const lastBeforePlus = b.more ?? b.tabs[b.tabs.length - 1];
        expect(b.plus!.left, 'the "+" starts after the last tab or More').toBeGreaterThanOrEqual(lastBeforePlus.right - 0.5);
        expect(b.plus!.right, 'the "+" ends inside the row').toBeLessThanOrEqual(b.row.right - b.realPadRight + 0.5);
        console.log(`#912 ${width} ${label}: row ${b.row.width.toFixed(1)} wide, ${b.tabs.length} tabs, More ${b.more ? b.more.count : 'none'}, "+" ${b.plus!.left.toFixed(1)} to ${b.plus!.right.toFixed(1)}`);
      });
    }
  }

  test('#912 the "+" reserves its measured width: the room left for tabs and More shrinks by it, and the fit stays valid as the row narrows', async ({ page }) => {
    await openFolderBoard(page, 1400, MANY_FOLDERS);
    const start = Math.floor((await folderTabBoxes(page)).row.width);
    for (const width of [start, 900, 700, 500, 400, 320]) {
      await setTabRowWidth(page, width);
      let b = await folderTabBoxes(page);
      await expect.poll(async () => { b = await folderTabBoxes(page); return folderTabProblems(b, MANY_FOLDERS.length); }, { message: `settled at ${width}` }).toEqual([]);
      // The reserved width is the real "+" box and, since #1262, the gap and the real "Columns" control, never a number in the code.
      const control = await page.locator('[data-testid="folder-tabs"] .folder-tabs-end').evaluate((el) => el.getBoundingClientRect().width);
      expect(control, `the control has a box at ${width}`).toBeGreaterThan(0);
      expect(Math.abs(b.trailingMeasure - (b.plus!.width + b.gap + control)), `the measured trailing item is the real one at ${width}`).toBeLessThanOrEqual(0.5);
      expect(b.trailingMeasure).toBeGreaterThan(0);
      const lastBeforePlus = b.more ?? b.tabs[b.tabs.length - 1];
      expect(b.plus!.left - lastBeforePlus.right, `the gap before the "+" at ${width}`).toBeGreaterThanOrEqual(b.gap - 0.5);
    }
  });
});

async function openChatPanel(page: import('@playwright/test').Page) {
  await page.evaluate(async () => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.chatSidebarOpen.set(true);
  });
  // The page's own panel (z-index 1001); the chat sidebar inside it has a class of the same name.
  const chat = page.locator('.app > .chat-panel');
  await expect(chat).toBeVisible();
  const box = await chat.boundingBox();
  expect(box, 'the open chat panel has a box').not.toBeNull();
  expect(box!.width, 'the chat panel is open, not collapsed').toBeGreaterThan(100);
  return box!;
}

async function openTabMenuAt(page: import('@playwright/test').Page, tabName: string, x: number, y: number) {
  await page.locator('[data-testid="folder-tabs"] [role="tab"]', { hasText: tabName }).first().evaluate((el, pt) => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, button: 2 }));
  }, { x, y });
  const menu = page.locator('[role="menu"][aria-label="Folder actions"]');
  await expect(menu).toBeVisible();
  return menu;
}

const insideWindow = (box: { x: number; y: number; width: number; height: number }, W: number, H: number, eps = 0.5) =>
  box.x >= -eps && box.y >= -eps && box.x + box.width <= W + eps && box.y + box.height <= H + eps;

test('#912 the tab menu stays inside the window opened at each corner of an 800 by 600 window, and in a short window it is capped and scrolls', async ({ page }) => {
  await openFolderBoard(page, 800, FEW_FOLDERS);
  // #925 amendment 2, item 3: the chat folded so the tab row shows its tabs as on main; the subject is the window clamp, not the Desk.
  await page.evaluate(async () => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.chatSidebarOpen.set(false);
  });
  await page.setViewportSize({ width: 800, height: 600 });
  const W = 800;
  const H = 600;
  for (const [name, x, y] of [['top left', 0, 0], ['top right', W, 0], ['bottom left', 0, H], ['bottom right', W, H], ['middle', W / 2, H / 2]] as const) {
    const menu = await openTabMenuAt(page, 'Content', x, y);
    await expect.poll(async () => insideWindow(await boxOf(menu), W, H), { message: `${name}: the menu is inside the window` }).toBe(true);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
  // A window shorter than the menu: the box is capped to the room and scrolls.
  await page.setViewportSize({ width: 800, height: 100 });
  const menu = await openTabMenuAt(page, 'Content', 400, 50);
  await expect.poll(async () => insideWindow(await boxOf(menu), 800, 100), { message: 'a short window: the menu is inside it' }).toBe(true);
  expect(await menu.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
});

test('#912 the name dialog stays inside the window, in a narrow and in a short window, with its error line showing', async ({ page }) => {
  await openFolderBoard(page, 800, FEW_FOLDERS);
  await page.locator('[data-testid="folder-tabs"] [data-fit-trailing] button').click();
  const dialog = page.getByRole('dialog', { name: 'New folder' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').fill('ads');
  await expect(page.getByRole('alert')).toContainText("A folder named 'ads' already exists in this project.");
  for (const [W, H] of [[800, 600], [340, 260], [800, 240]] as const) {
    await page.setViewportSize({ width: W, height: H });
    await expect.poll(async () => insideWindow(await boxOf(dialog), W, H), { message: `${W} by ${H}: the dialog is inside the window` }).toBe(true);
  }
});

test('#912 Shift+F10 on a focused tab opens the menu in the real engine, with the first item focused', async ({ page }) => {
  await openFolderBoard(page, 1100, FEW_FOLDERS); // #1262: "Content" is under More at 1000 with "Columns" in the row
  await page.locator('[data-testid="folder-tabs"] [role="tab"]', { hasText: 'Content' }).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.locator('[role="menu"][aria-label="Folder actions"]');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Edit Name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('[data-testid="folder-tabs"] [role="tab"]', { hasText: 'Content' })).toBeFocused();
});

// 900 is the window's minimum width (tauri.conf.json). The chat is the z-index 1001 panel in flow
// beside the Desk at every width (#925 removed the narrow slide-over); below the two minimums it
// folds to its strip by the layout rule (`chatLayout.ts`).
// The tab used is a short, second folder name (not the default folder, whose delete is off): with the frame's own gap and border the Desk is a little narrower at 900 with the chat open, and a longer name sits under More there.
// The chat at its minimum at every width, and at its usual (default) width at the wider windows (Matt, Dec 23).
const TOPMOST_RUNS: Array<{ width: number; chat: 'minimum' | 'usual' }> = [
  { width: 900, chat: 'minimum' }, { width: 1000, chat: 'minimum' }, { width: 1400, chat: 'minimum' },
  // #1262: 1100, not 1000: "Columns" takes room in the row, and "Art" has to be in it.
  { width: 1100, chat: 'usual' }, { width: 1400, chat: 'usual' },
];
for (const { width, chat: chatWidth } of TOPMOST_RUNS) {
  test(`#912 the tab menu, the name dialog, the delete confirm, and the More list are the topmost element when open over the chat (${width}px${chatWidth === 'usual' ? ', the usual chat width' : ''})`, async ({ page }) => {
    // At its minimum (--chat-min-width, checked against the token below) the chat leaves the Desk the most room an open chat can, so "Art" is in the row
    // whatever the engine's text widths are. At a saved 420 the row had under 1px to spare in Chrome after #1221, and none on the Mac. The usual width
    // is what a new install has (no saved width), and it is run only where the row has room to spare.
    if (chatWidth === 'minimum') await page.addInitScript(() => localStorage.setItem('pane-chat-width', '280'));
    await openFolderBoard(page, width, ['Ads', 'Art', ...MANY_FOLDERS.slice(1)]);
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) =>
        cmd === 'get_folder_delete_preview' ? { note_count: 1, sheet_count: 0, default_folder_name: 'Ads' } : inner(cmd, args);
    });
    const chat = await openChatPanel(page);
    const widths = await page.evaluate(() => {
      const num = (n: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n));
      return { min: num('--chat-min-width'), usual: num('--chat-default-width') };
    });
    expect(chat.width, `the chat is open at its ${chatWidth} width`).toBeCloseTo(chatWidth === 'minimum' ? widths.min : widths.usual, 0);
    // What "Art" has to spare: the room, less the three tabs up to it, More, and their gaps.
    const t = await folderTabBoxes(page);
    const spare = t.row.width - t.padLeft - t.padRight - (t.measure[0] + t.measure[1] + t.measure[2] + t.moreMeasure + 3 * t.gap);
    console.log(`#912 ${width}, ${chatWidth} chat ${chat.width.toFixed(0)}: "Art" has ${spare.toFixed(1)} to spare in the row`);
    const chatCentre = { x: chat.x + chat.width / 2, y: chat.y + chat.height / 2 };
    const topmost = (locator: import('@playwright/test').Locator) => locator.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(b.height / 2, 40));
      return !!hit && el.contains(hit);
    });
    const overChat = (box: { x: number; y: number; width: number; height: number }) => {
      const cx = box.x + box.width / 2;
      const cy = box.y + Math.min(box.height / 2, 40);
      return cx >= chat.x && cx <= chat.x + chat.width && cy >= chat.y && cy <= chat.y + chat.height;
    };

    // The tab menu, opened with its pointer over the chat panel.
    const menu = await openTabMenuAt(page, 'Art', chatCentre.x, chatCentre.y);
    const menuBox = await boxOf(menu);
    expect(overChat(menuBox), `the tab menu's centre is inside the chat's box (${JSON.stringify(menuBox)} vs ${JSON.stringify(chat)})`).toBe(true);
    expect(await topmost(menu), 'the tab menu is the topmost thing at its own centre').toBe(true);

    // The name dialog (and its overlay) over the chat.
    await menu.getByRole('menuitem', { name: 'Edit Name' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename folder' });
    await expect(rename).toBeVisible();
    expect(await topmost(rename), 'the name dialog is the topmost thing at its own centre').toBe(true);
    expect(await page.evaluate((pt) => !!document.elementFromPoint(pt.x, pt.y)?.closest('.prompt-overlay'), chatCentre), 'the dialog\'s overlay covers the chat').toBe(true);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(rename).toHaveCount(0);

    // The delete confirm over the chat.
    const menu2 = await openTabMenuAt(page, 'Art', chatCentre.x, chatCentre.y);
    await menu2.getByRole('menuitem', { name: 'Delete Folder' }).click();
    const confirm = page.getByText('Delete "Art"?');
    await expect(confirm).toBeVisible();
    const confirmBox = page.locator('.confirm-dialog, [role="alertdialog"], [role="dialog"]').filter({ hasText: 'Delete "Art"?' }).first();
    expect(await topmost(confirmBox), 'the delete confirm is the topmost thing at its own centre').toBe(true);
    expect(await page.evaluate((pt) => !!document.elementFromPoint(pt.x, pt.y)?.closest('.confirm-overlay'), chatCentre), 'the confirm\'s overlay covers the chat').toBe(true);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);

    // The More list: it opens at the end of a full row.
    const more = page.locator('[aria-label="More folders"]');
    await expect(more).toBeVisible();
    await more.click();
    const list = page.locator('[data-testid="folder-tabs"] [role="menu"]');
    await expect(list).toBeVisible();
    const listBox = await boxOf(list);
    // #925 (amendment 1, R9): the More list opens at the end of the tab row, which is no longer next
    // to the chat, so the chat is moved over it by CSS (a transform, no layout change) and the list must
    // still be the topmost thing at its centre.
    await coverWithChat(page, list);
    const hit = await topmostAtCentre(list);
    expect(hit.overChat, 'the More list centre is inside the chat\'s box').toBe(true);
    expect(hit.ok, `the More list is topmost over the chat: ${JSON.stringify(hit)}`).toBe(true);
    console.log(`#912 ${width} ${chatWidth}: chat ${chat.x.toFixed(0)}..${(chat.x + chat.width).toFixed(0)}, More list ${listBox.x.toFixed(0)}..${(listBox.x + listBox.width).toFixed(0)}`);
  });
}

/**
 * #916 (part of #799): a note or sheet fills the Desk, with the Board button.
 * Real engine, measured boxes, no screenshots. These are not sidebar tests:
 * the topmost proofs use `document.elementFromPoint` on purpose, as the #912
 * and #914 tests above do, to prove a popover is painted above the chat panel.
 *
 * - The header: Board is inside the header and never overlaps the names; a
 *   60-character project name is cut with an ellipsis. At the window minimum
 *   (900) with a wide saved chat, and with the note's box narrowed by CSS.
 * - Topmost over the open chat: each popover is opened from its own trigger,
 *   then the open chat is moved over it by CSS (`transform` on the chat, which
 *   changes no layout), and the popover's centre must be inside the chat's
 *   box and return the popover. Plus the "Moved to Trash" message.
 */
const DESK_NOTE_ID = 'note_desk';
const DESK_LONG_NAME = 'Quarterly planning and launch review for the whole team'.padEnd(60, 'x');

function deskRows(projectName: string) {
  const stamp = new Date().toISOString();
  const project = {
    id: BOARD_PROJECT_ID, name: projectName, category: 'Work', is_favorite: true, parent_id: null,
    sort_order: 0, default_folder_id: 'fld_0', created_at: stamp, updated_at: stamp,
  };
  const folders = ['Design', 'Launch'].map((name, i) => ({
    id: `fld_${i}`, name, parent_id: BOARD_PROJECT_ID, sort_order: i, is_system: false, created_at: stamp, updated_at: stamp,
  }));
  return { project, folders, all: [project, ...folders] };
}

/** Opens a note on the Desk through the real `navigateTo`, with the chat open and its width saved first. */
async function openDeskNote(
  page: import('@playwright/test').Page,
  size: { width: number; height: number },
  opts: { projectName?: string; chatWidth?: number; noteType?: string; body?: string } = {},
) {
  const rows = deskRows(opts.projectName ?? 'Website Redesign');
  if (opts.chatWidth) {
    await page.addInitScript((w) => localStorage.setItem('pane-chat-width', String(w)), opts.chatWidth);
  }
  await page.setViewportSize(size);
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const meta = {
      id: data.noteId, slug: data.noteId, title: 'Launch checklist', project_id: data.projectId, folder_id: 'fld_0',
      note_type: data.noteType, status: 'todo', task_status: 'todo', priority: 'medium', task_priority: 'medium',
      tags: [], created_at: stamp, updated_at: stamp,
    };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_note' && args?.noteId === data.noteId) return { meta, content: data.body };
      if (cmd === 'get_folders') return data.folders;
      if (cmd === 'get_project_notes_for_kanban') return [];
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.chatSidebarOpen.set(true);
    const nav = await load('/src/lib/services/navigation.ts');
    await nav.navigateTo({ view: 'note_editor', projectId: data.projectId, noteId: data.noteId });
  }, { projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID, folders: rows.folders, noteType: opts.noteType ?? null, body: opts.body ?? 'Body text' });
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  const chat = page.locator('.app > .chat-panel');
  await expect(chat).toBeVisible();
  await settleDeskMotion(page);
  return (await chat.boundingBox())!;
}

/** #925 (amendment 1, R7 and R8): the band is clear of the chat's box, whichever side the chat is on. */
const clearOfChat = (r: { left: number; right: number }, chat: { x: number; width: number }) =>
  r.right <= chat.x + 0.5 || r.left >= chat.x + chat.width - 0.5;

/** Narrows the note's box so its header's content box is `contentWidth` wide. */
function deskHeaderProblems(b: HeaderBoxes): string[] {
  const p = gearHeaderProblems(b);
  if (!b.board) p.push('there is no Board button on a note');
  return p;
}

test('#916 the band at the window minimum (900) with the chat at its default width: Board and every button inside, no overlap, a 60-character name cut', async ({ page }) => {
  const chat = await openDeskNote(page, { width: 900, height: 900 }, { projectName: DESK_LONG_NAME, chatWidth: 420 });
  let b = await headerBoxes(page);
  await expect.poll(async () => { b = await headerBoxes(page); return deskHeaderProblems(b); }, { message: 'settled at 900 + chat' }).toEqual([]);
  console.log(`#916 900 + chat ${chat.width.toFixed(0)}: band ${b.header.left.toFixed(0)}..${b.header.right.toFixed(0)}, name ${b.name!.left.toFixed(0)}..${b.name!.right.toFixed(0)}, Board ${b.board!.left.toFixed(0)}..${b.board!.right.toFixed(0)}, mode ${b.mode}, name cut ${b.nameCut}`);
  expect(chat.width, 'the chat width is used').toBeGreaterThanOrEqual(420);
  expect(clearOfChat(b.header, chat), 'the band does not overlap the chat').toBe(true);
  expect(b.nameCut, 'the 60-character name is cut').toBe(true);
  expect(b.nameOverflow).toBe('ellipsis');
});

test('#916 the band as the Desk narrows: every button stays whole and inside, the name gives way, in the one step order', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 }, { projectName: DESK_LONG_NAME });
  for (const contentWidth of [900, 700, 560, 460]) {
    await setBoardContentWidth(page, contentWidth);
    let b = await headerBoxes(page);
    await expect.poll(async () => { b = await headerBoxes(page); return deskHeaderProblems(b); }, { message: `settled at ${contentWidth}` }).toEqual([]);
    console.log(`#916 desk ${contentWidth}: name ${b.name!.left.toFixed(0)}..${b.name!.right.toFixed(0)}, Board ${b.board!.left.toFixed(0)}..${b.board!.right.toFixed(0)} (icon ${b.boardIcon}), New Sheet icon ${b.newSheetIcon}, mode ${b.mode}, name cut ${b.nameCut}`);
    if (b.nameCut) expect(b.nameOverflow, `${contentWidth}px: a cut name ends in an ellipsis`).toBe('ellipsis');
    // Board steps to an icon only after New Sheet has.
    if (b.boardIcon) expect(b.newSheetIcon || b.mode === 'menu', `${contentWidth}px: Board is an icon only after New Sheet`).toBe(true);
  }
});

/**
 * Moves the open chat panel left by CSS (`transform`, which changes no layout)
 * until its left edge is `into` px left of the popover's centre, so the chat
 * covers that part of the note. Nothing in the note moves or scrolls.
 */
async function coverWithChat(page: import('@playwright/test').Page, popover: import('@playwright/test').Locator, into = 40) {
  await popover.evaluate((el, into) => {
    const chat = document.querySelector('.app > .chat-panel') as HTMLElement;
    chat.style.transform = '';
    const c = chat.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    chat.style.transform = `translateX(${b.left + b.width / 2 - into - c.left}px)`;
  }, into);
}

async function uncoverChat(page: import('@playwright/test').Page) {
  await page.evaluate(() => { (document.querySelector('.app > .chat-panel') as HTMLElement).style.transform = ''; });
}

async function topmostAtCentre(locator: import('@playwright/test').Locator) {
  return locator.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const y = b.top + Math.min(b.height / 2, 40);
    const hit = document.elementFromPoint(x, y);
    const chat = (document.querySelector('.app > .chat-panel') as HTMLElement).getBoundingClientRect();
    return {
      ok: !!hit && el.contains(hit),
      overChat: x >= chat.left && x <= chat.right && y >= chat.top && y <= chat.bottom,
      x: Math.round(x), y: Math.round(y), hit: hit ? `${hit.tagName}.${hit.className}` : null,
      z: getComputedStyle(el).zIndex,
    };
  });
}

for (const width of [900, 1400]) {
  test(`#916 the note's Folder, status, priority, and date menus, the save-as-template dialog, and the wiki-link list are topmost over the open chat (${width}px)`, async ({ page }) => {
    await openDeskNote(page, { width, height: 900 }, { chatWidth: 420 });
    const pills = '[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill';
    const cases: Array<{ name: string; trigger: string; popover: string }> = [
      { name: 'Folder picker', trigger: `${pills}.folder-pill`, popover: '.folder-picker-dropdown' },
      { name: 'status dropdown', trigger: `[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper:nth-child(2) > button.pill`, popover: '.pill-dropdown' },
      { name: 'priority dropdown', trigger: `[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper:nth-child(3) > button.pill`, popover: '.pill-dropdown' },
      { name: 'date picker', trigger: `${pills}.due`, popover: '.pill-date-picker' },
    ];
    for (const c of cases) {
      // At 900 some triggers already sit under the chat, so each is clicked in place.
      await page.locator(c.trigger).evaluate((el) => (el as HTMLElement).click());
      const pop = page.locator(c.popover).first();
      await expect(pop, c.name).toBeVisible();
      await coverWithChat(page, pop);
      const hit = await topmostAtCentre(pop);
      console.log(`#916 ${width} ${c.name}: ${JSON.stringify(hit)}`);
      expect(hit.overChat, `${c.name}: its centre is inside the chat's box`).toBe(true);
      expect(hit.ok, `${c.name} is the topmost thing at its centre over the chat: ${JSON.stringify(hit)}`).toBe(true);
      await uncoverChat(page);
      await page.evaluate(() => document.body.click());
      await expect(page.locator(c.popover)).toHaveCount(0);
    }

    // The wiki-link list: typed in the note, then covered by the chat.
    await page.locator('[data-testid="desk-note"] .ProseMirror').evaluate((el) => {
      (el as HTMLElement).focus();
      const sel = window.getSelection()!;
      sel.selectAllChildren(el);
      sel.collapseToEnd();
    });
    await page.keyboard.type(' [[Zq');
    const wiki = page.locator('body > .wiki-link-autocomplete');
    await expect(wiki).toBeVisible();
    await coverWithChat(page, wiki);
    const wikiHit = await topmostAtCentre(wiki);
    console.log(`#916 ${width} wiki-link list: ${JSON.stringify(wikiHit)}`);
    expect(wikiHit.overChat, 'the wiki-link list centre is inside the chat\'s box').toBe(true);
    expect(wikiHit.ok, `the wiki-link list is the topmost thing at its centre: ${JSON.stringify(wikiHit)}`).toBe(true);
    await uncoverChat(page);
    await page.keyboard.press('Escape');
    await expect(wiki).toHaveCount(0);

    // The template menu ("more"), covered by the chat the same way.
    await page.locator('[data-testid="desk-note"] .tpl-more-btn').evaluate((el) => (el as HTMLElement).click());
    const menu = page.locator('[data-testid="desk-note"] .tpl-menu');
    await expect(menu).toBeVisible();
    await coverWithChat(page, menu);
    const menuHit = await topmostAtCentre(menu);
    console.log(`#916 ${width} template menu: ${JSON.stringify(menuHit)}`);
    expect(menuHit.overChat, 'the template menu centre is inside the chat\'s box').toBe(true);
    expect(menuHit.ok, `the template menu is the topmost thing at its centre: ${JSON.stringify(menuHit)}`).toBe(true);
    await uncoverChat(page);

    // The save-as-template dialog and its scrim: fixed, centred in the window, over the chat.
    await menu.getByRole('menuitem', { name: /Save as template/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Save as template' });
    await expect(dialog).toBeVisible();
    const chat = (await page.locator('.app > .chat-panel').boundingBox())!;
    const scrimOverChat = await page.evaluate((pt) => !!document.elementFromPoint(pt.x, pt.y)?.closest('.tpl-scrim'), { x: chat.x + chat.width - 20, y: chat.y + chat.height - 20 });
    expect(scrimOverChat, 'the dialog\'s scrim covers the chat').toBe(true);
    await coverWithChat(page, dialog);
    const dialogHit = await topmostAtCentre(dialog);
    console.log(`#916 ${width} save-as-template dialog: ${JSON.stringify(dialogHit)}`);
    expect(dialogHit.overChat, 'the dialog centre is inside the chat\'s box').toBe(true);
    expect(dialogHit.ok, `the dialog is the topmost thing at its centre: ${JSON.stringify(dialogHit)}`).toBe(true);
  });
}

/**
 * #916 amendment 2: "Moved to Trash" is a small message in the bottom right
 * corner of the Desk. Every number is measured: the Desk's box, the chat's
 * box (found by measurement, never assumed to be on one side), the message's
 * computed inset and max-width, and the computed values of the app variables.
 */
for (const cfg of [{ width: 900, chatWidth: 600 }, { width: 1400, chatWidth: 420 }]) {
  test(`#916 "Moved to Trash" is a small neutral box in the Desk's bottom right corner, off the chat, topmost, and the note is closed (${cfg.width}px, chat ${cfg.chatWidth})`, async ({ page }) => {
    await openDeskNote(page, { width: cfg.width, height: 900 }, { chatWidth: cfg.chatWidth });
    await page.evaluate(async (id) => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const ev = await load('/src/lib/refreshEvent.ts');
      ev.dispatchDataChanged(id, ev.ENTITY_NOTE, ev.REASON_DELETED);
    }, DESK_NOTE_ID);
    await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
    const notice = page.locator('.desk-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute('role', 'status');
    await expect(notice).toContainText('Moved to Trash');
    await expect(page.locator('[data-testid="desk-note"]')).toHaveCount(0);
    // Measure at rest: wait for the short fade-in to finish (its own `finished` promise, not a sleep).
    await notice.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
    const hit = await topmostAtCentre(notice);
    expect(hit.ok, `the message is the topmost thing at its centre: ${JSON.stringify(hit)}`).toBe(true);

    const m = await page.evaluate(() => {
      const box = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      const n = document.querySelector('.desk-notice') as HTMLElement;
      const desk = document.querySelector('.canvas-container') as HTMLElement;
      const chat = document.querySelector('.app > .chat-panel') as HTMLElement;
      const cs = getComputedStyle(n);
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;background:var(--surface-2);border:1px solid var(--border-strong)';
      document.documentElement.appendChild(probe);
      const pcs = getComputedStyle(probe);
      const vars = { background: pcs.backgroundColor, border: pcs.borderTopColor };
      probe.remove();
      // The computed max-width can be a min() expression: resolve it in the Desk's own box.
      const mw = document.createElement('div');
      mw.style.cssText = `position:absolute;visibility:hidden;width:10000px;box-sizing:border-box;max-width:${cs.maxWidth}`;
      desk.appendChild(mw);
      const maxWidthPx = mw.getBoundingClientRect().width;
      mw.remove();
      const rgb = (c: string) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      return {
        n: box(n), desk: box(desk), chat: box(chat),
        right: parseFloat(cs.right), bottom: parseFloat(cs.bottom), position: cs.position,
        maxWidth: maxWidthPx, background: cs.backgroundColor, border: cs.borderTopColor,
        vars, bgRgb: rgb(cs.backgroundColor), borderRgb: rgb(cs.borderTopColor),
      };
    });
    const eps = 0.5;
    const chatOnRight = m.chat.left > (m.desk.left + m.desk.right) / 2;
    console.log(`#916 Moved to Trash ${cfg.width}: desk ${m.desk.left.toFixed(0)}..${m.desk.right.toFixed(0)} x ${m.desk.top.toFixed(0)}..${m.desk.bottom.toFixed(0)}; chat ${m.chat.left.toFixed(0)}..${m.chat.right.toFixed(0)} (${chatOnRight ? 'right' : 'left'}); notice ${m.n.left.toFixed(0)}..${m.n.right.toFixed(0)} x ${m.n.top.toFixed(0)}..${m.n.bottom.toFixed(0)} (${m.n.width.toFixed(0)}x${m.n.height.toFixed(0)}), inset right ${m.right} bottom ${m.bottom}, max-width ${m.maxWidth}, bg ${m.background}, border ${m.border}`);
    // 1. inside the Desk's box, all four edges
    expect(m.n.left, 'left edge inside the Desk').toBeGreaterThanOrEqual(m.desk.left - eps);
    expect(m.n.right, 'right edge inside the Desk').toBeLessThanOrEqual(m.desk.right + eps);
    expect(m.n.top, 'top edge inside the Desk').toBeGreaterThanOrEqual(m.desk.top - eps);
    expect(m.n.bottom, 'bottom edge inside the Desk').toBeLessThanOrEqual(m.desk.bottom + eps);
    // 2. off the chat's box, whichever side the chat is on
    const overlap = m.n.left < m.chat.right && m.n.right > m.chat.left && m.n.top < m.chat.bottom && m.n.bottom > m.chat.top;
    expect(overlap, 'the message does not overlap the chat').toBe(false);
    // 4. not full width, and its right edge sits the CSS inset from the Desk's right edge
    expect(m.position, 'absolute inside the Desk, never fixed').toBe('absolute');
    expect(m.n.width, 'narrower than the Desk').toBeLessThan(m.desk.width - eps);
    expect(m.n.width, 'no wider than its max-width').toBeLessThanOrEqual(m.maxWidth + eps);
    expect(m.right, 'a real inset from the right').toBeGreaterThan(0);
    expect(Math.abs((m.desk.right - m.n.right) - m.right), 'right edge is the computed inset from the Desk right edge').toBeLessThanOrEqual(eps);
    expect(Math.abs((m.desk.bottom - m.n.bottom) - m.bottom), 'bottom edge is the computed inset from the Desk bottom').toBeLessThanOrEqual(eps);
    // 5. the lower half of the Desk
    expect(m.desk.bottom - m.n.bottom, 'nearer the Desk bottom than its top').toBeLessThan(m.n.top - m.desk.top);
    // 6. neutral: the app variables' computed values, not teal or red
    expect(m.background).toBe(m.vars.background);
    expect(m.border).toBe(m.vars.border);
    for (const c of [m.bgRgb, m.borderRgb]) expect(Math.max(...c) - Math.min(...c), `neutral, not teal or red: ${c}`).toBeLessThanOrEqual(16);
  });
}

/**
 * #915 (part of #799): the board returns to its scroll position when the user
 * comes back with "Board", from a card or from the gear. Real-engine proofs:
 * jsdom has no layout, so the positions are measured here, before leaving and
 * after coming back, with a measured precondition that the columns row and two
 * columns overflow. The sizes come from the layout, not from a number written
 * here: the scroll targets are fractions of each element's measured maximum.
 */
type Pg = import('@playwright/test').Page;
const SCROLL_STATUSES = ['cabinet', 'todo', 'in_progress'] as const;

async function openScrollBoard(page: Pg, width: number, height = 700) {
  const rows = boardRows(['Ads', 'Launch']);
  await page.setViewportSize({ width, height });
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const status = (i: number) => (i < 40 ? 'cabinet' : i < 80 ? 'todo' : 'in_progress');
    const cards = Array.from({ length: 90 }, (_, i) => ({
      id: `card_${i}`, title: `Card ${i}`, content_preview: '', status: status(i), priority: 'medium',
      project_id: data.projectId, folder_id: data.folders[i % 2].id, sort_order: i, tags: [], created_at: stamp, updated_at: stamp,
    }));
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_project_notes_for_kanban') return cards;
      if (cmd === 'get_folders') return data.folders;
      // The project's settings page (the gear trip) asks for these; the base mock answers null.
      if (cmd === 'list_categories' || cmd === 'list_context_pins') return [];
      if (cmd === 'get_project_memory') return { exists: false, content: '', word_count: 0, token_estimate: 0, id: '' };
      if (cmd === 'get_note' && typeof args?.noteId === 'string' && args.noteId.startsWith('card_')) {
        const c = cards.find((x) => x.id === args.noteId)!;
        return { meta: { ...c, slug: c.id, note_type: null, task_status: c.status, task_priority: 'medium' }, content: 'Body text' };
      }
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({ view: 'kanban', data: {}, context: { projectId: data.projectId, projectName: data.projectName } });
  }, { projectId: BOARD_PROJECT_ID, projectName: rows.project.name, folders: rows.folders });
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('.kanban-column:nth-child(1) .column-content .pane-card').first()).toBeVisible();
  // The collapse state has arrived: Done is collapsed by default.
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  await settleDeskMotion(page);
}

/** Every position the board has, read from the live DOM, with the measured room each one has. */
async function boardScroll(page: Pg) {
  return page.evaluate(() => {
    const row = document.querySelector('.kanban-columns') as HTMLElement;
    // The columns are named by their place (the board's fixed order), not by an attribute the app may lack.
    const order = ['cabinet', 'todo', 'in_progress', 'review', 'done'];
    const cols: Record<string, { top: number; max: number }> = {};
    Array.from(row.querySelectorAll<HTMLElement>('.kanban-column')).forEach((c, i) => {
      const content = c.querySelector<HTMLElement>('.column-content');
      if (content) cols[order[i]] = { top: content.scrollTop, max: content.scrollHeight - content.clientHeight };
    });
    const canvas = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement | null;
    return {
      left: row.scrollLeft, top: row.scrollTop, maxLeft: row.scrollWidth - row.clientWidth,
      cols, canvasRoom: canvas ? canvas.scrollHeight - canvas.clientHeight : null,
    };
  });
}

/**
 * Scrolls the row sideways and two columns by different amounts, each to a
 * fraction of its own measured maximum, then reads them back. The precondition
 * is asserted here: the row and both columns really overflow.
 */
async function scrollTheBoard(page: Pg) {
  const before = await boardScroll(page);
  expect(before.maxLeft, 'the columns row overflows sideways').toBeGreaterThan(0);
  expect(before.cols.cabinet.max, 'the cabinet column overflows').toBeGreaterThan(0);
  expect(before.cols.todo.max, 'the todo column overflows').toBeGreaterThan(0);
  await page.evaluate(() => {
    const row = document.querySelector('.kanban-columns') as HTMLElement;
    row.scrollLeft = (row.scrollWidth - row.clientWidth) / 2;
    const set = (nth: number, fraction: number) => {
      const el = document.querySelector(`.kanban-column:nth-child(${nth}) .column-content`) as HTMLElement;
      el.scrollTop = (el.scrollHeight - el.clientHeight) * fraction;
    };
    set(1, 1 / 3); // cabinet
    set(2, 2 / 3); // todo
  });
  const after = await boardScroll(page);
  expect(after.left, 'the row moved sideways').toBeGreaterThan(0);
  expect(after.cols.cabinet.top, 'cabinet moved').toBeGreaterThan(0);
  expect(after.cols.todo.top, 'todo moved').toBeGreaterThan(0);
  expect(Math.abs(after.cols.cabinet.top - after.cols.todo.top), 'the two columns are at different places').toBeGreaterThan(1);
  return after;
}

/** The board is back at the stored place, to within a pixel, measured once the app has put it there. */
async function expectBoardAt(page: Pg, stored: Awaited<ReturnType<typeof boardScroll>>, label: string) {
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  await expect.poll(async () => {
    const now = await boardScroll(page);
    return [now.left, now.cols.cabinet?.top, now.cols.todo?.top].map((v, i) => {
      const want = [stored.left, stored.cols.cabinet.top, stored.cols.todo.top][i];
      return Math.abs((v ?? Number.NaN) - want) <= 1;
    });
  }, { message: `${label}: the row, cabinet, and todo are where they were`, timeout: 5000 }).toEqual([true, true, true]);
  const now = await boardScroll(page);
  console.log(`#915 ${label}: before left ${stored.left} cabinet ${stored.cols.cabinet.top} todo ${stored.cols.todo.top}; after left ${now.left} cabinet ${now.cols.cabinet.top} todo ${now.cols.todo.top}`);
}

/** Clicks a card whose centre is on screen (inside its column and the columns row), by that centre, so nothing scrolls first. */
async function clickAVisibleCard(page: Pg) {
  const point = await page.evaluate(() => {
    const rowBox = (document.querySelector('.kanban-columns') as HTMLElement).getBoundingClientRect();
    for (const content of Array.from(document.querySelectorAll<HTMLElement>('.kanban-column .column-content'))) {
      const box = content.getBoundingClientRect();
      for (const card of Array.from(content.querySelectorAll<HTMLElement>('.pane-card'))) {
        const r = card.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        // The card's centre is inside its column's box and inside the columns row's box.
        const inColumn = r.top >= box.top && r.bottom <= box.bottom && x >= box.left && x <= box.right;
        const inRow = x >= rowBox.left && x <= rowBox.right;
        if (inColumn && inRow) return { x, y };
      }
    }
    return null;
  });
  expect(point, 'a card is fully visible').not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
}

test('#915 card round trip: leaving by a card click and coming back with Board returns the same place', async ({ page }) => {
  await openScrollBoard(page, 900);
  const before = await scrollTheBoard(page);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="kanban-board"]')).toHaveCount(0);
  await page.locator('[data-testid="desk-band-board"]').click();
  await expectBoardAt(page, before, 'card trip');
});

/**
 * #1123 (part of #799), amendment 1 item 6: the gear trip. Real engine, with the
 * mocked Tauri layer. The project settings page used to be replaced by the
 * loading placeholder while its project loaded, which destroyed it and cleared
 * the return record: the link read "All Projects" and the board lost its tab
 * and scroll. Measured before leaving and after the board has rendered.
 */
test('#1123 gear round trip: the back link reads "Board", and the folder tab, the row\'s scrollLeft, and two columns\' different scrollTop come back, measured before leaving and after the board has rendered', async ({ page }) => {
  await openScrollBoard(page, 1100); // #1262: with "Columns" in the row no folder tab shows at 900
  const selectedTab = () => page.locator('[role="tablist"] [role="tab"][aria-selected="true"] .folder-tab-name').first().innerText();
  // A folder tab other than All cards, picked by position (the tab names are the app's, not ours).
  await page.locator('[role="tablist"] [role="tab"]').nth(1).click();
  await expect(page.locator('[role="tablist"] [role="tab"][aria-selected="true"]')).toHaveCount(1);
  const tabBefore = await selectedTab();
  expect(tabBefore, 'a folder tab is selected, not All cards').not.toMatch(/^All/i);
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  const before = await scrollTheBoard(page);
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="desk-band-board"]')).toContainText('Board');
  await expect(page.locator('[data-testid="desk-band-board"]')).not.toContainText('All Projects');
  await page.locator('[data-testid="desk-band-board"]').click();
  await expectBoardAt(page, before, 'gear trip');
  expect(await selectedTab(), 'the folder tab is the one the user left').toBe(tabBefore);
  console.log(`#1123 gear trip tab: before "${tabBefore}", after "${await selectedTab()}"`);
});

// 1480: the chat's default is 80 wider since #1215, so the window is too, and the Desk is as wide as before.
test('#915 the window is made wider between leaving and coming back: the restored scrollLeft is the stored value clamped to the new maximum', async ({ page }) => {
  await openScrollBoard(page, 900);
  const stored = await scrollTheBoard(page);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.setViewportSize({ width: 1480, height: 700 });
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  await expect.poll(async () => {
    const now = await boardScroll(page);
    return Math.abs(now.left - Math.min(stored.left, now.maxLeft)) <= 1;
  }, { timeout: 5000 }).toBe(true);
  const now = await boardScroll(page);
  console.log(`#915 wider window: stored left ${stored.left}, new max ${now.maxLeft}, restored ${now.left}`);
  expect(stored.left, 'the stored value is past the new maximum, so the clamp is what is measured').toBeGreaterThan(now.maxLeft);
});

test('#915 PIN: leaving by a card and then clicking the project in the left menu (not Board): the board opens at the top, nothing is remembered', async ({ page }) => {
  await openScrollBoard(page, 900);
  await scrollTheBoard(page);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.hover('.sidebar');
  await page.locator('.sidebar .project-name-link', { hasText: 'Website Redesign' }).first().click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  const now = await boardScroll(page);
  expect(now.left).toBe(0);
  expect(now.top).toBe(0);
  for (const s of SCROLL_STATUSES) expect(now.cols[s].top, `${s} at the top`).toBe(0);
});

test('#915 the page does not scroll: the Desk body has no room to scroll before leaving and after coming back', async ({ page }) => {
  await openScrollBoard(page, 900);
  const before = await scrollTheBoard(page);
  expect(before.canvasRoom, 'the canvas has nothing to scroll before').toBeLessThanOrEqual(0);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.locator('[data-testid="desk-band-board"]').click();
  await expectBoardAt(page, before, 'page check');
  expect((await boardScroll(page)).canvasRoom, 'the canvas has nothing to scroll after').toBeLessThanOrEqual(0);
});

/**
 * #919 (part of #799): a task-list item opened from a subtask notification is
 * highlighted once its list has loaded, scrolled into view, and the highlight
 * ends by `animationend`. The note is not open when the notification is
 * clicked, so the list has to load after the request is made.
 */
test('#919 a note with a checklist opened from a subtask notification: the row carries the flash class once its list has loaded, is in view, and loses the class by animationend', async ({ page }) => {
  const rows = boardRows(['Ads', 'Launch']);
  await page.setViewportSize({ width: 1400, height: 700 });
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const meta = {
      id: data.noteId, slug: data.noteId, title: 'Launch checklist', project_id: data.projectId, folder_id: 'fld_0',
      note_type: null, status: 'todo', task_status: 'todo', priority: 'medium', task_priority: 'medium',
      tags: [], created_at: stamp, updated_at: stamp,
    };
    const items = Array.from({ length: 60 }, (_, i) => ({
      id: `sub_${i}`, note_id: data.noteId, text: `Item ${i}`, done: false, sort_order: i, due_date: null, created_at: stamp, updated_at: stamp,
    }));
    const notif = {
      id: 'notif_1', type: 'reminder', title: 'Item 55 is due', body: 'Due today', source: 'system', read: 0,
      created_at: '2026-12-18 12:00:00', target_kind: 'subtask', target_id: data.target,
    };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_note' && args?.noteId === data.noteId) return { meta, content: '<div data-component="checklist"></div>' };
      if (cmd === 'get_note_raw' && args?.noteId === data.noteId) return { meta, content: '' };
      if (cmd === 'get_folders') return data.folders;
      if (cmd === 'get_notifications') return [notif];
      if (cmd === 'get_unread_notification_count') return 1;
      if (cmd === 'get_subtask_parent_note_id') return data.noteId;
      if (cmd === 'get_subtasks_for_note' && args?.noteId === data.noteId) return items;
      return inner(cmd, args);
    };
  }, { projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID, folders: rows.folders, target: 'sub_55' });
  await page.hover('.sidebar');
  await page.locator('button[title="Notifications"]').click();
  await page.locator('.nt-row').first().click();
  const row = page.locator('.nb-row', { hasText: 'Item 55' });
  await expect(row).toHaveClass(/is-routed/);
  // In view: inside the window, and inside the editor's scroll box that holds the list.
  const view = await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, vh: window.innerHeight };
  });
  console.log(`#919 row at ${view.top.toFixed(0)}..${view.bottom.toFixed(0)} in a ${view.vh}px window`);
  expect(view.top, 'the row top is on screen').toBeGreaterThanOrEqual(0);
  expect(view.bottom, 'the row bottom is on screen').toBeLessThanOrEqual(view.vh);
  // The real engine fires animationend for the row; the class goes away by itself.
  await expect(row).not.toHaveClass(/is-routed/);
  await expect(page.locator('.nb-row.is-routed')).toHaveCount(0);
});

/**
 * #1140 (part of #799), real engine with the mocked Tauri layer. Create Project lands on the
 * new project's board, not on its settings page. The project is absent from the project list
 * until Create is clicked, and the list call that follows is held, so the race is real: the
 * board must not show before the list holds the project, and the band must never read "Tasks".
 * From the form scrolled down (#1123), the board opens at the top, and "Project settings" in
 * the band opens that project's settings at the top.
 */
test('#1140 create a project from the new-project form: the board opens, named, with its tab row, and Project settings opens its settings at the top', async ({ page }) => {
  const rows = boardRows(['Ads']);
  const stamp = new Date().toISOString();
  const created = { ...rows.project, id: 'proj_created', name: 'Marketing Launch', default_folder_id: 'fld_created', created_at: stamp, updated_at: stamp };
  const createdFolder = { id: 'fld_created', name: 'General', parent_id: 'proj_created', sort_order: 0, is_system: false, created_at: stamp, updated_at: stamp };
  await page.setViewportSize({ width: 1200, height: 420 });
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__made = false;
    w.__listCallsAfterCreate = 0;
    w.__release = () => {};
    const hold = new Promise<void>((resolve) => { w.__release = resolve; });
    // Every band name seen from the first moment a board exists.
    w.__bandNames = [] as string[];
    new MutationObserver(() => {
      if (!document.querySelector('[data-testid="kanban-board"]')) return;
      w.__bandNames.push(document.querySelector('[data-testid="desk-band-name"]')?.textContent?.trim() ?? '(no band name)');
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'create_project') { w.__made = true; return data.project; }
      if (w.__made && (cmd === 'get_projects' || cmd === 'list_projects')) {
        w.__listCallsAfterCreate++;
        await hold;
        return [...data.all, data.project, data.folder];
      }
      if (cmd === 'get_agents') return [{ id: 'agent-0', name: 'Scout', is_default: true, is_active: true, role: 'main', runtime_type: 'mock', runtime_ref: null, source: 'local', provider: 'mock', model: 'mock-model' }];
      if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true }];
      if (cmd === 'get_project_settings') return { id: data.project.id, name: data.project.name, color: null, category: null, is_favorite: true, description: '' };
      if (cmd === 'get_project_or_folder') return data.project;
      if (cmd === 'get_folders') return args?.projectId === data.project.id ? [data.folder] : [];
      if (cmd === 'get_project_notes_for_kanban') return [];
      if (cmd === 'get_hidden_folder_ids' || cmd === 'list_context_pins' || cmd === 'list_categories') return [];
      if (cmd === 'get_project_memory') return { exists: false, content: '', word_count: 0, token_estimate: 0, id: '' };
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({ view: 'project_config', data: {}, context: {} });
  }, { project: created, folder: createdFolder, all: rows.all });
  await page.locator('[placeholder="Enter project name..."]').fill('Marketing Launch');
  await page.locator('.apr-pick--sel').waitFor();
  await page.locator('.toggle-checkbox').click();
  const create = page.getByText('Create Project', { exact: true });
  await create.scrollIntoViewIfNeeded();
  const scrolled = await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollTop);
  expect(scrolled, 'the form is long enough to scroll').toBeGreaterThan(0);
  await create.click();
  // The list call is held: the project is not in the list, so the board is not up yet.
  await expect.poll(() => page.evaluate(() => (window as any).__listCallsAfterCreate)).toBeGreaterThan(0);
  expect(await page.locator('[data-testid="kanban-board"]').count(), 'no board before the list holds the project').toBe(0);
  await page.evaluate(() => (window as any).__release());
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="desk-band-name"]')).toHaveText('Marketing Launch');
  await expect(page.locator('[data-testid="folder-tabs"] [role="tablist"]')).toBeVisible();
  await expect(page.locator('[data-testid="folder-tabs"] [role="tab"]').filter({ hasText: 'General' })).toHaveCount(1);
  await expect(page.locator('[data-testid="desk-band-settings"]')).toBeEnabled();
  const names = await page.evaluate(() => (window as any).__bandNames as string[]);
  console.log(`#1140 band names seen with a board up: ${JSON.stringify([...new Set(names)])}`);
  expect(names.length, 'the observer saw the board').toBeGreaterThan(0);
  expect(names.every((n) => n === 'Marketing Launch'), 'the band never read "Tasks" or empty').toBe(true);
  expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollTop), 'the board opens at the top').toBe(0);
  // Project settings is the way to finish setup, and it opens at the top.
  await page.locator('[data-testid="desk-band-settings"]').click();
  const heading = page.getByText('Project configuration and AI context', { exact: true });
  await heading.waitFor();
  const box = await heading.boundingBox();
  const desk = await page.locator('[data-testid="desk-frame"]').boundingBox();
  expect(box && desk, 'both boxes exist').toBeTruthy();
  expect(box!.y, 'the heading starts inside the Desk').toBeGreaterThanOrEqual(desk!.y);
  expect(box!.y + box!.height, 'the heading ends inside the Desk').toBeLessThanOrEqual(desk!.y + desk!.height);
  await expect(page.locator('[data-testid="desk-band-name"]')).toHaveText('Marketing Launch');
  await expect(page.locator('[data-testid="desk-band-board"]')).toHaveText('Board');
});

/**
 * #1139 (create from a note), real engine with the mocked Tauri layer. New Note
 * is Cmd+N or the band's button, New Sheet is the band's button. Every
 * `create_note` and `create_sheet` request is recorded on `window.__created`.
 */
const OTHER_PROJECT_ID = 'proj_other';

async function recordCreates(page: Pg, noteMetaFor: (id: string, projectId: string, folderId: string | null) => any) {
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__created = [] as any[];
    let n = 0;
    const stamp = new Date().toISOString();
    const metas: Record<string, any> = {};
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'create_note') {
        const r = args.request;
        const id = `made_note_${++n}`;
        w.__created.push({ kind: 'note', project_id: r.project_id, folder_id: r.folder_id ?? null });
        metas[id] = { id, slug: id, title: 'Untitled', project_id: r.project_id, folder_id: r.folder_id ?? 'fld_0', status: 'cabinet', task_status: 'cabinet', priority: 'medium', task_priority: 'medium', tags: [], created_at: stamp, updated_at: stamp, note_type: null };
        return metas[id];
      }
      if (cmd === 'create_sheet') {
        const r = args.request;
        const id = `made_sheet_${++n}`;
        w.__created.push({ kind: 'sheet', project_id: r.project_id, folder_id: r.folder_id ?? null });
        metas[id] = { id, slug: id, title: 'Untitled Sheet', project_id: r.project_id, folder_id: r.folder_id ?? 'fld_0', status: 'cabinet', task_status: 'cabinet', priority: 'medium', task_priority: 'medium', tags: [], created_at: stamp, updated_at: stamp, note_type: 'sheet' };
        const cols = ['A', 'B'].map((name, i) => ({ id: `col_${i}`, note_id: id, name, col_type: 'text', sort_order: i, width: 120 }));
        const rows = [0, 1].map((i) => ({ id: `row_${i}`, note_id: id, sort_order: i }));
        w.__sheets = { ...(w.__sheets ?? {}), [id]: { note_meta: metas[id], columns: cols, rows, cells: [], formula_count: 0, formulas_paused: false } };
        return w.__sheets[id];
      }
      if (cmd === 'get_sheet_data' && w.__sheets?.[args?.noteId]) return w.__sheets[args.noteId];
      if (cmd === 'get_note' && metas[args?.noteId]) return { meta: metas[args.noteId], content: '' };
      return inner(cmd, args);
    };
  });
}

/** A note of project B is open while `activeProject` is project A: opened the way a link or the quick switcher does, which does not set it. */
async function openNoteOfOtherProject(page: Pg) {
  const rows = boardRows(['Ads', 'Launch']);
  const stamp = new Date().toISOString();
  const other = { id: OTHER_PROJECT_ID, name: 'Other Project', category: 'Work', is_favorite: false, parent_id: null, sort_order: 1, default_folder_id: 'fld_other', created_at: stamp, updated_at: stamp };
  const otherFolder = { id: 'fld_other', name: 'Inbox', parent_id: OTHER_PROJECT_ID, sort_order: 0, is_system: false, created_at: stamp, updated_at: stamp };
  await page.setViewportSize({ width: 1200, height: 800 });
  await setupHomeView(page, { projects: [...rows.all, other, otherFolder] });
  await recordCreates(page, () => null);
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const meta = { id: 'other_note', slug: 'other_note', title: 'Other note', project_id: data.otherId, folder_id: 'fld_other', note_type: null, status: 'todo', task_status: 'todo', priority: 'medium', task_priority: 'medium', tags: [], created_at: stamp, updated_at: stamp };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_note' && args?.noteId === 'other_note') return { meta, content: 'Body text' };
      if (cmd === 'get_folders') return [];
      if (cmd === 'get_project_notes_for_kanban') return [];
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    const nav = await load('/src/lib/services/navigation.ts');
    // Project A is the active project; then a note of project B opens without setting it.
    await nav.navigateTo({ view: 'kanban', projectId: data.projectId });
    const svc = await load('/src/lib/services/noteService.ts');
    await svc.selectNote(meta);
    w.__activeProjectId = () => { let v: any; app.activeProject.subscribe((p: any) => (v = p?.id))(); return v; };
  }, { projectId: BOARD_PROJECT_ID, otherId: OTHER_PROJECT_ID });
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__activeProjectId()), 'the active project is still A').toBe(BOARD_PROJECT_ID);
}

test('#1139 Cmd+N on a note of another project creates the new note in that note\'s project, in its default folder', async ({ page }) => {
  await openNoteOfOtherProject(page);
  await page.keyboard.press('Meta+n');
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__created[0])).toEqual({ kind: 'note', project_id: OTHER_PROJECT_ID, folder_id: 'fld_other' });
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
});

test('#1139 New Sheet from a note (the band button) creates a sheet in the note\'s project, default folder, and the sheet grid opens on the Desk', async ({ page }) => {
  await openNoteOfOtherProject(page);
  await page.locator('[data-testid="desk-band-new-sheet"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__created)).toEqual([{ kind: 'sheet', project_id: OTHER_PROJECT_ID, folder_id: 'fld_other' }]);
  await expect(page.locator('[data-testid="sheet-grid"]')).toBeVisible();
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
});

test('#1139 after a create from a note opened from a folder tab, Board opens All cards, where the new note is', async ({ page }) => {
  await openScrollBoard(page, 1100); // #1262: with "Columns" in the row no folder tab shows at 900
  await recordCreates(page, () => null);
  const selectedTab = () => page.locator('[role="tablist"] [role="tab"][aria-selected="true"] .folder-tab-name').first().innerText();
  await page.locator('[role="tablist"] [role="tab"]').nth(1).click();
  expect(await selectedTab(), 'a folder tab is selected').not.toMatch(/^All/i);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.keyboard.press('Meta+n');
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  // The new note is in the project's default folder (not the tab the card came from).
  expect((await page.evaluate(() => (window as any).__created[0])).folder_id).toBe('fld_0');
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  expect(await selectedTab(), 'Board opens All cards').toMatch(/^All/i);
});


/**
 * #1139 PR 2 (part of #799, #1130): the frame, the band, and the scroll rule.
 * Real engine with the mocked Tauri layer. Every number is read from the page.
 */
async function bandGeometry(page: Pg) {
  return page.evaluate(() => {
    const r = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const id = (x: string) => document.querySelector(`[data-testid="${x}"]`);
    const band = id('desk-band') as HTMLElement | null;
    const cs = band ? getComputedStyle(band) : null;
    return {
      bands: document.querySelectorAll('[data-testid="desk-band"]').length,
      frames: document.querySelectorAll('[data-testid="desk-frame"]').length,
      frame: r(id('desk-frame')),
      band: r(band),
      pad: cs ? [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft] : null,
      newSheet: r(id('desk-band-new-sheet')),
      newNote: r(id('desk-band-new-note')),
      settings: r(id('desk-band-settings')),
      board: r(id('desk-band-board')),
    };
  });
}
type BandGeometry = Awaited<ReturnType<typeof bandGeometry>>;

const sameBox = (a: { left: number; top: number; width: number; height: number } | null, b: { left: number; top: number; width: number; height: number } | null) =>
  !!a && !!b && ['left', 'top', 'width', 'height'].every((k) => Math.abs((a as any)[k] - (b as any)[k]) <= 0.5);

/** The board, then a note opened from a card, then a sheet made from that note, with each page's band measured once the page is up. */
async function boardNoteSheet(page: Pg) {
  // Wide enough that every button keeps its words on all three pages: the narrow rule is proven by its own tests.
  await openScrollBoard(page, 1600, 900);
  await recordCreates(page, () => null);
  await expect(page.locator('[data-testid="desk-band-settings"]')).toBeVisible();
  const onBoard = await bandGeometry(page);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  const onNote = await bandGeometry(page);
  await page.locator('[data-testid="desk-band-new-sheet"]').click();
  await expect(page.locator('[data-testid="sheet-grid"]')).toBeVisible();
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  const onSheet = await bandGeometry(page);
  return { onBoard, onNote, onSheet };
}

test('#1139 one frame and one band of one height: the same top, bottom, left, right, and padding on the board, a note, and a sheet', async ({ page }) => {
  const { onBoard, onNote, onSheet } = await boardNoteSheet(page);
  for (const [name, g] of [['board', onBoard], ['note', onNote], ['sheet', onSheet]] as Array<[string, BandGeometry]>) {
    expect(g.bands, `${name}: one band`).toBe(1);
    expect(g.frames, `${name}: one frame`).toBe(1);
    expect(sameBox(g.band, onBoard.band), `${name}: the band is the board's box ${JSON.stringify(g.band)} vs ${JSON.stringify(onBoard.band)}`).toBe(true);
    expect(sameBox(g.frame, onBoard.frame), `${name}: the frame is the board's box`).toBe(true);
    expect(g.pad, `${name}: the band's padding`).toEqual(onBoard.pad);
  }
  console.log(`#1139 band ${JSON.stringify(onBoard.band)}, frame ${JSON.stringify(onBoard.frame)}`);
});

test('#1139 New Sheet, New Note, and Project settings do not move between the board, a note, and a sheet, and Board appears to their left', async ({ page }) => {
  const { onBoard, onNote, onSheet } = await boardNoteSheet(page);
  expect(onBoard.board, 'Board is absent on the board').toBeNull();
  for (const [name, g] of [['note', onNote], ['sheet', onSheet]] as Array<[string, BandGeometry]>) {
    expect(sameBox(g.newSheet, onBoard.newSheet), `${name}: New Sheet holds its place`).toBe(true);
    expect(sameBox(g.newNote, onBoard.newNote), `${name}: New Note holds its place`).toBe(true);
    expect(sameBox(g.settings, onBoard.settings), `${name}: Project settings holds its place`).toBe(true);
    expect(g.board!.right, `${name}: Board ends before New Sheet starts`).toBeLessThanOrEqual(g.newSheet!.left);
  }
});

test('#1139 Board and New Note have one box: the same height, padding, radius, and type size', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 });
  const style = (id: string) => page.locator(`[data-testid="${id}"]`).evaluate((el) => {
    const cs = getComputedStyle(el);
    return { height: el.getBoundingClientRect().height, pl: cs.paddingLeft, pr: cs.paddingRight, radius: cs.borderTopLeftRadius, bw: cs.borderTopWidth, size: cs.fontSize, weight: cs.fontWeight };
  });
  const board = await style('desk-band-board');
  const note = await style('desk-band-new-note');
  const sheet = await style('desk-band-new-sheet');
  const gear = await style('desk-band-settings');
  expect(board).toEqual(note);
  expect(sheet).toEqual(note);
  expect(gear).toEqual(note);
});

test('#1139 no spinner flash: the frame and the band do not change while a note is loading, and no Desk spinner is drawn', async ({ page }) => {
  await openScrollBoard(page, 1200, 800);
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__release = null as null | (() => void);
    const gate = new Promise<void>((res) => { w.__release = res; });
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_note') await gate;
      return inner(cmd, args);
    };
  });
  const before = await bandGeometry(page);
  await clickAVisibleCard(page);
  // The load is held: sample the frame and the band, and the page's own spinner, while it is.
  for (let i = 0; i < 5; i++) {
    const now = await bandGeometry(page);
    expect(sameBox(now.frame, before.frame), `the frame holds (sample ${i})`).toBe(true);
    expect(sameBox(now.band, before.band), `the band holds (sample ${i})`).toBe(true);
    expect(await page.locator('.loading-spinner').count(), 'no Desk spinner').toBe(0);
    expect(await page.locator('[data-testid="desk-frame"]').count()).toBe(1);
  }
  await page.evaluate(() => (window as any).__release());
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  const after = await bandGeometry(page);
  expect(sameBox(after.frame, before.frame), 'the frame holds after the load').toBe(true);
  expect(sameBox(after.band, before.band), 'the band holds after the load').toBe(true);
});

test('#1130 a different page opens at the top, and the same page keeps its place when it is told to load again', async ({ page }) => {
  await openScrollBoard(page, 1200, 420);
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  const body = page.locator('[data-testid="desk-frame-body"]');
  const room = await body.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(room, 'the settings page is taller than the Desk, so there is room to scroll').toBeGreaterThan(40);
  const target = Math.floor(room / 2);
  await body.evaluate((el, y) => { el.scrollTop = y; }, target);
  expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const placed = await body.evaluate((el) => el.scrollTop);
  // The same page asked for again: the same key, the same body, the same place.
  await page.evaluate(async (pid) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    let cur: any; canvas.canvasState.subscribe((v: any) => (cur = v))();
    canvas.canvasState.set({ ...cur, context: { ...cur.context, projectId: pid } });
  }, BOARD_PROJECT_ID);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  expect(await body.evaluate((el) => el.scrollTop), 'the same page keeps its place').toBe(placed);
  // A different page (the board) and then this one again: opens at the top.
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollTop), 'the board is at the top').toBe(0);
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollTop), 'the settings page opens at the top').toBe(0);
});

/**
 * #1139 PR 3 (part of #799, #1130): every other Desk page adopts the frame's one
 * header band. Real engine with the mocked Tauri layer; every number is read from
 * the page. The pages: the board, a note, the project's settings, the new-project
 * form, All Projects, All Tasks, Trash, and search results.
 */
// `settings` is the project's settings; `appSettings` is the app's. The app's has no chat, so its frame is not the
// board's box and it is not in DESK_PAGES: the "#1203 due today and Settings" test measures it.
type DeskPageKey = 'board' | 'note' | 'settings' | 'newProject' | 'allProjects' | 'allTasks' | 'trash' | 'search' | 'dueToday' | 'appSettings';
const DESK_PAGES: DeskPageKey[] = ['board', 'note', 'settings', 'newProject', 'allProjects', 'allTasks', 'trash', 'search', 'dueToday'];
const PAGE_BAND_TEXT: Record<DeskPageKey, string> = {
  board: 'Website Redesign', note: 'Website Redesign', settings: 'Website Redesign',
  newProject: 'New Project', allProjects: 'All Projects', allTasks: 'All Tasks', trash: 'Trash', search: 'Search results',
  dueToday: 'Due', appSettings: 'Settings',
};

/** The board, with the mock answering every page the Desk can show, tall enough that the pages without a scroll of their own overflow. */
async function openDeskPages(
  page: Pg, width: number, height: number,
  seed: { extraProjects?: number; noProjects?: boolean; tasks?: number; trash?: number } = {},
) {
  await openScrollBoard(page, width, height);
  await page.evaluate(async (seed) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const many = Array.from({ length: seed.extraProjects ?? 60 }, (_, i) => ({
      id: `extra_${i}`, name: `Extra project ${i}`, category: 'Work', is_favorite: false, parent_id: null,
      sort_order: 10 + i, default_folder_id: null, created_at: stamp, updated_at: stamp,
    }));
    const hits = Array.from({ length: 60 }, (_, i) => ({
      note_id: `hit_${i}`, title: `Search hit ${i}`, project_id: 'proj_1', folder_id: null,
      note_type: null, created_at: stamp, updated_at: stamp, tags: [], snippet: '',
    }));
    const trashed = Array.from({ length: seed.trash ?? 1 }, (_, i) => ({ id: `trash_${i + 1}`, title: `Old note ${i}`, project_name: 'Website Redesign', deleted_at: stamp, file_path: 'Website Redesign/Ads' }));
    const tasks = Array.from({ length: seed.tasks ?? 0 }, (_, i) => ({
      id: `task_${i}`, title: `Seeded task ${i}`, project_id: 'proj_1', folder_id: null, status: 'todo',
      created_at: stamp, updated_at: stamp, tags: [], sort_order: i,
    }));
    w.__gate = null as null | Promise<void>;
    w.__release = () => {};
    // The commands each page loads with: the note, the project list's note counts, the trash, the search, the settings.
    const gated = new Set(['get_note', 'get_project_note_counts', 'get_trash', 'search_notes', 'get_project_settings']);
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (w.__gate && gated.has(cmd)) await w.__gate;
      if (cmd === 'get_projects') return seed.noProjects ? [] : [...(await inner(cmd, args)), ...many];
      if (cmd === 'search_notes') return hits;
      if (cmd === 'get_tasks') return tasks;
      if (cmd === 'get_trash') return trashed;
      if (cmd === 'get_due_today_items') return [];
      return inner(cmd, args);
    };
  }, seed);
  await expect(page.locator('[data-testid="desk-band-settings"]')).toBeVisible();
}

async function goToDeskPage(page: Pg, key: DeskPageKey) {
  await page.evaluate(async ({ key, pid }) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    const nav = await load('/src/lib/services/navigation.ts');
    const board = { view: 'kanban', data: {}, context: { projectId: pid, projectName: 'Website Redesign' } };
    if (key === 'board') canvas.canvasState.set(board);
    else if (key === 'note') await nav.navigateTo({ view: 'note_editor', projectId: pid, noteId: 'card_3' });
    else if (key === 'settings') await nav.navigateTo({ view: 'project_config', projectId: pid });
    else if (key === 'newProject') canvas.canvasState.set({ view: 'project_config', data: {}, context: {} });
    else if (key === 'allProjects') canvas.canvasState.set({ view: 'project_list', data: {}, context: {} });
    else if (key === 'allTasks') canvas.canvasState.set({ view: 'all_tasks', data: {}, context: {} });
    else if (key === 'trash') canvas.canvasState.set({ view: 'trash', data: {}, context: {} });
    // A day in the past, so the title is "Due" whatever today is.
    else if (key === 'dueToday') canvas.canvasState.set({ view: 'due_today', data: {}, context: { date: '2020-01-01' } });
    else if (key === 'appSettings') canvas.canvasState.set({ view: 'settings', data: {}, context: {} });
    else canvas.canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'plan' } });
  }, { key, pid: BOARD_PROJECT_ID });
}

/** The page is on the Desk with its band: the band's name or title says so. */
async function deskPageUp(page: Pg, key: DeskPageKey) {
  const id = key === 'board' || key === 'note' || key === 'settings' ? 'desk-band-name' : 'desk-band-title';
  await expect(page.locator(`[data-testid="${id}"]`)).toHaveText(PAGE_BAND_TEXT[key]);
  if (key === 'note') await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  if (key === 'board') await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
}

/** Every page, in turn, from the board, measured once the page is up. */
async function everyPageGeometry(page: Pg) {
  const out = {} as Record<DeskPageKey, BandGeometry>;
  for (const key of DESK_PAGES) {
    await goToDeskPage(page, key);
    await deskPageUp(page, key);
    out[key] = await bandGeometry(page);
  }
  return out;
}

for (const cfg of [{ width: 1440, height: 900, chat: false }, { width: 1000, height: 800, chat: true }]) {
  test(`#1139 the band is one rectangle on every Desk page: the same frame, top, height, bottom, edges, and padding as the board's (${cfg.width} wide${cfg.chat ? ', chat open' : ''})`, async ({ page }) => {
    await openDeskPages(page, cfg.width, cfg.height);
    if (cfg.chat) await openChatPanel(page);
    const board = await bandGeometry(page);
    const all = await everyPageGeometry(page);
    for (const key of DESK_PAGES) {
      const g = all[key];
      expect(g.bands, `${key}: one band`).toBe(1);
      expect(g.frames, `${key}: one frame`).toBe(1);
      expect(sameBox(g.band, board.band), `${key}: the band is the board's box ${JSON.stringify(g.band)} vs ${JSON.stringify(board.band)}`).toBe(true);
      expect(sameBox(g.frame, board.frame), `${key}: the frame is the board's box`).toBe(true);
      expect(g.pad, `${key}: the band's padding`).toEqual(board.pad);
    }
  });
}

test('#1139 nothing shifts when switching between any two pages: the frame and the band hold at the click and while the new page loads, and after', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  const first = await bandGeometry(page);
  // A walk that visits every page and leaves each one for a different kind of page.
  const walk: DeskPageKey[] = ['note', 'trash', 'settings', 'allProjects', 'newProject', 'allTasks', 'search', 'board', 'allTasks', 'note', 'newProject', 'search', 'settings', 'trash', 'board', 'allProjects'];
  for (const key of walk) {
    // Hold the new page's load open, switch, and measure while it is held.
    await page.evaluate(() => { const w = window as any; w.__gate = new Promise<void>((res) => { w.__release = res; }); });
    await goToDeskPage(page, key);
    const id = key === 'board' || key === 'note' || key === 'settings' ? 'desk-band-name' : 'desk-band-title';
    await expect(page.locator(`[data-testid="${id}"]`), `${key}: the band already names the page while its load is held`).toHaveText(PAGE_BAND_TEXT[key]);
    const held = await bandGeometry(page);
    expect(sameBox(held.frame, first.frame), `${key}: the frame holds while the page loads`).toBe(true);
    expect(sameBox(held.band, first.band), `${key}: the band holds while the page loads`).toBe(true);
    await page.evaluate(() => (window as any).__release());
    await page.evaluate(() => { (window as any).__gate = null; });
    await deskPageUp(page, key);
    const after = await bandGeometry(page);
    expect(sameBox(after.frame, first.frame), `${key}: the frame holds after the load`).toBe(true);
    expect(sameBox(after.band, first.band), `${key}: the band holds after the load`).toBe(true);
  }
});

test('#1139 a page with no project shows no project buttons: no New Sheet, New Note, or Project settings on All Projects, All Tasks, Trash, search, or the new-project form', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  for (const key of ['allProjects', 'allTasks', 'trash', 'search', 'newProject'] as DeskPageKey[]) {
    await goToDeskPage(page, key);
    await deskPageUp(page, key);
    await expect(page.locator('[data-testid="desk-band"]'), `${key}: the band is there`).toHaveCount(1);
    for (const id of ['desk-band-new-sheet', 'desk-band-new-note', 'desk-band-settings', 'desk-band-caret']) {
      await expect(page.locator(`[data-testid="${id}"]`), `${key}: no ${id}`).toHaveCount(0);
    }
    expect(await page.locator('.desk-band__dot').count(), `${key}: no project dot`).toBe(0);
  }
});

test('#1139 project settings: the band shows the dot, the project name, and Board only, and the page keeps "Project configuration and AI context"', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await page.locator('[data-testid="desk-band-settings"]').click();
  await deskPageUp(page, 'settings');
  const band = await page.locator('[data-testid="desk-band"]').evaluate((el) => ({
    dot: !!el.querySelector('.desk-band__dot'),
    name: el.querySelector('[data-testid="desk-band-name"]')?.textContent?.trim(),
    buttons: Array.from(el.querySelectorAll('.desk-band__actions > button')).map((b) => (b as HTMLElement).dataset.testid),
    boardText: el.querySelector('[data-testid="desk-band-board"]')?.textContent?.trim(),
  }));
  expect(band.dot, 'the dot').toBe(true);
  expect(band.name).toBe('Website Redesign');
  expect(band.buttons, 'Board only').toEqual(['desk-band-board']);
  expect(band.boardText).toBe('Board');
  await expect(page.getByText('Project configuration and AI context', { exact: true })).toBeVisible();
  // The old back link and the big title are gone, not repeated under the band.
  expect(await page.locator('.back-link').count()).toBe(0);
  expect(await page.locator('[data-testid="desk-frame-body"] h1').count()).toBe(0);
});

test('#1139 each page\'s own header is gone, not drawn twice: the title and the page\'s old header controls live in the band alone', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  const headings = (text: string) => page.locator('[data-testid="desk-frame"] :is(h1,h2)').filter({ hasText: new RegExp(`^${text}$`) }).count();
  for (const [key, text] of [['allProjects', 'All Projects'], ['allTasks', 'All Tasks'], ['trash', 'Trash'], ['newProject', 'New Project']] as Array<[DeskPageKey, string]>) {
    await goToDeskPage(page, key);
    await deskPageUp(page, key);
    expect(await headings(text), `${key}: "${text}" is drawn once`).toBe(1);
    expect(await page.locator('[data-testid="desk-band-title"]').count(), `${key}: and it is the band's`).toBe(1);
    for (const old of ['.tasks-header', '.trash-header', '.all-projects-view > .header', '.page-header', '.back-link']) {
      expect(await page.locator(old).count(), `${key}: no ${old}`).toBe(0);
    }
  }
  // The page's own button moved into the band, once.
  await goToDeskPage(page, 'allProjects');
  await deskPageUp(page, 'allProjects');
  await expect(page.locator('[data-testid="desk-band"] [data-testid="desk-band-page-action"]')).toHaveText('New Project');
  expect(await page.getByText('New Project', { exact: true }).count(), 'New Project is drawn once').toBe(1);
  await goToDeskPage(page, 'trash');
  await expect(page.locator('[data-testid="desk-band"] [data-testid="desk-band-page-action"]')).toHaveText('Empty Trash');
  expect(await page.getByText('Empty Trash', { exact: true }).count(), 'Empty Trash is drawn once').toBe(1);
  // Search: the title in the band, the query beside it.
  await goToDeskPage(page, 'search');
  await deskPageUp(page, 'search');
  await expect(page.locator('[data-testid="desk-band-sub"]')).toHaveText('plan');
});

/**
 * #1151: a name the band cuts shows its full text on hover, only while it is cut. The tooltip is the
 * browser's own (`title`), which Playwright cannot see, so the assertion is the attribute, and "cut" is
 * measured the way the band's own tests do (scrollWidth over clientWidth by more than 1).
 */
async function cutAndTitle(page: Pg, testId: string) {
  return page.locator(`[data-testid="${testId}"]`).evaluate((el) => ({
    cut: el.scrollWidth > el.clientWidth + 1,
    title: el.getAttribute('title'),
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
}

test('#1151 a cut project name shows its full name as a tooltip, and a name that fits shows none (the attribute is the tooltip)', async ({ page }) => {
  await openMenuBoard(page, { width: 900, height: 800 }, { projectName: GEAR_LONG_NAME });
  await openChatPanel(page);
  await expect.poll(async () => (await cutAndTitle(page, 'desk-band-name')).cut, { message: 'the 60-character name is cut at 900 with the chat' }).toBe(true);
  const cut = await cutAndTitle(page, 'desk-band-name');
  expect(cut.title, `cut name carries its full text as the title (${JSON.stringify(cut)})`).toBe(GEAR_LONG_NAME);
  await page.setViewportSize({ width: 1480, height: 800 });
  await expect.poll(async () => (await cutAndTitle(page, 'desk-band-name')).cut, { message: 'the name fits at 1480 (the chat\'s default is 500)' }).toBe(false);
  const fits = await cutAndTitle(page, 'desk-band-name');
  expect(fits.title, `a name that fits has no title (${JSON.stringify(fits)})`).toBeNull();
});

test('#1151 a short name at 900 with the chat has no tooltip', async ({ page }) => {
  await openMenuBoard(page, { width: 900, height: 800 }, { projectName: 'Website' });
  await openChatPanel(page);
  const m = await cutAndTitle(page, 'desk-band-name');
  expect(m.cut, `a short name is not cut (${JSON.stringify(m)})`).toBe(false);
  expect(m.title, `and has no title (${JSON.stringify(m)})`).toBeNull();
});

test('#1151 a cut folder name on a note and a cut search query each show their full text', async ({ page }) => {
  const longFolder = 'Quarterly planning and launch review folder for the whole team'.padEnd(62, 'y');
  const longQuery = 'the long search query that cannot fit beside the page title when the chat is open'.padEnd(84, 'q');
  await openDeskPages(page, 900, 800);
  await openChatPanel(page);
  // #1222: from Home, so there is nothing to go back to. While Back shows, this narrow a note has no folder in the band.
  await go1222(page, { view: 'home' });
  await goToDeskPage(page, 'note');
  await deskPageUp(page, 'note');
  await page.evaluate(async (name) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.projects.update((list: any[]) => list.map((p) => (p.id === 'fld_1' ? { ...p, name } : p)));
  }, longFolder);
  await expect(page.locator('[data-testid="desk-band-folder"]')).toHaveText(longFolder);
  const folder = await cutAndTitle(page, 'desk-band-folder');
  expect(folder.cut, `the long folder name is cut (${JSON.stringify(folder)})`).toBe(true);
  expect(folder.title, `and carries its full text (${JSON.stringify(folder)})`).toBe(longFolder);
  await page.evaluate(async (query) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: query } });
  }, longQuery);
  await expect(page.locator('[data-testid="desk-band-sub"]')).toHaveText(longQuery);
  const sub = await cutAndTitle(page, 'desk-band-sub');
  expect(sub.cut, `the long query is cut (${JSON.stringify(sub)})`).toBe(true);
  expect(sub.title, `and carries its full text (${JSON.stringify(sub)})`).toBe(longQuery);
});

test('#1139 each page opens at the top of the Desk, under its band, after the page before was scrolled down', async ({ page }) => {
  await openDeskPages(page, 1200, 420);
  const scrollDown = async (label: string) => {
    const body = page.locator('[data-testid="desk-frame-body"]');
    const room = await body.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(room, `${label}: tall enough to scroll`).toBeGreaterThan(40);
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    expect(await body.evaluate((el) => el.scrollTop), `${label}: scrolled`).toBeGreaterThan(0);
  };
  const atTop = async (key: DeskPageKey) => {
    await deskPageUp(page, key);
    expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollTop), `${key}: opens at the top`).toBe(0);
    const title = await page.locator(`[data-testid="${key === 'settings' ? 'desk-band-name' : 'desk-band-title'}"]`).boundingBox();
    const frame = await page.locator('[data-testid="desk-frame"]').boundingBox();
    expect(title && frame, `${key}: the band's title is in the frame`).toBeTruthy();
    expect(title!.y).toBeGreaterThanOrEqual(frame!.y);
    expect(title!.y + title!.height).toBeLessThanOrEqual(frame!.y + frame!.height);
  };
  await goToDeskPage(page, 'settings');
  await atTop('settings');
  await scrollDown('settings');
  await goToDeskPage(page, 'allProjects');
  await atTop('allProjects');
  await expect(page.locator('.all-projects-view tbody tr').first(), 'the project list is in').toBeVisible();
  await scrollDown('allProjects');
  // The new-project form shares the settings page's view but not its key (it has no project), so it is a
  // different page: it opens at the top after the scrolled settings page.
  await goToDeskPage(page, 'newProject');
  await atTop('newProject');
  await goToDeskPage(page, 'search');
  await atTop('search');
  await expect(page.locator('.note-item').first(), 'the search results are in').toBeVisible();
  await scrollDown('search');
  await goToDeskPage(page, 'newProject');
  await atTop('newProject');
  await goToDeskPage(page, 'settings');
  await atTop('settings');
});

/**
 * #1144 (part of #799): the long pages. All Projects scrolls in the frame's body like search results, with no rule
 * of its own; All Tasks and Trash scroll inside themselves. Real engine; every number is read from the page.
 */
const insideFrame = (inner: { y: number; height: number } | null, frame: { y: number; height: number } | null) =>
  !!inner && !!frame && inner.y >= frame.y - 0.5 && inner.y + inner.height <= frame.y + frame.height + 0.5;

test('#1144 All Projects with more projects than fit: the frame body scrolls and the last row can be reached', async ({ page }) => {
  await openDeskPages(page, 1200, 420);
  await goToDeskPage(page, 'allProjects');
  await deskPageUp(page, 'allProjects');
  const rows = page.locator('.all-projects-view tbody tr');
  await expect(rows.first()).toBeVisible();
  const body = page.locator('[data-testid="desk-frame-body"]');
  const room = await body.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(room, 'the frame body has room to scroll').toBeGreaterThan(40);
  const table = await page.locator('.all-projects-view .table-container').evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(table.scroll, 'the table is not clipped inside the page').toBe(table.client);
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const last = await rows.last().boundingBox();
  const frame = await page.locator('[data-testid="desk-frame"]').boundingBox();
  expect(insideFrame(last, frame), 'the last row is inside the frame once scrolled to the bottom').toBe(true);
});

test('#1144 All Projects with a short list or none: the page still fills the Desk and does not scroll, and the empty line is centred', async ({ page }) => {
  await openDeskPages(page, 1200, 800, { extraProjects: 0 });
  await goToDeskPage(page, 'allProjects');
  await deskPageUp(page, 'allProjects');
  await expect(page.locator('.all-projects-view tbody tr').first()).toBeVisible();
  const body = page.locator('[data-testid="desk-frame-body"]');
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight), 'a short list has nothing to scroll').toBe(0);
  const fills = await page.evaluate(() => {
    const view = document.querySelector('.all-projects-view')!.getBoundingClientRect();
    const b = document.querySelector('[data-testid="desk-frame-body"]')!.getBoundingClientRect();
    return Math.abs(view.height - b.height);
  });
  expect(fills, 'the page is as tall as the Desk body').toBeLessThanOrEqual(1);
  // No projects: the empty state is centred in the Desk.
  await openDeskPages(page, 1200, 800, { noProjects: true });
  await goToDeskPage(page, 'allProjects');
  await expect(page.getByText('Create your first project')).toBeVisible();
  const empty = await page.locator('.all-projects-view .empty').boundingBox();
  const bodyBox = await body.boundingBox();
  const offset = Math.abs((empty!.y + empty!.height / 2) - (bodyBox!.y + bodyBox!.height / 2));
  expect(offset, 'the empty state sits in the vertical middle of the Desk body').toBeLessThanOrEqual(bodyBox!.height * 0.1);
});

test('#1144 All Tasks with many tasks: the column scrolls inside itself, not the frame', async ({ page }) => {
  await openDeskPages(page, 1200, 420, { tasks: 60 });
  await goToDeskPage(page, 'allTasks');
  await deskPageUp(page, 'allTasks');
  const col = page.locator('.column-content').first();
  await expect(col.locator('> *').first()).toBeVisible();
  expect(await col.evaluate((el) => el.scrollHeight - el.clientHeight), 'the column has room to scroll').toBeGreaterThan(40);
  expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollHeight - el.clientHeight), 'the frame body has none').toBe(0);
  await col.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const last = await col.locator('> *').last().boundingBox();
  const frame = await page.locator('[data-testid="desk-frame"]').boundingBox();
  expect(insideFrame(last, frame), 'the last card is inside the frame once the column is scrolled').toBe(true);
});

test('#1144 Trash with many rows: the list scrolls inside itself, not the frame', async ({ page }) => {
  await openDeskPages(page, 1200, 420, { trash: 60 });
  await goToDeskPage(page, 'trash');
  await deskPageUp(page, 'trash');
  const list = page.locator('.trash-content');
  await expect(page.locator('.trash-item').first()).toBeVisible();
  expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight), 'the list has room to scroll').toBeGreaterThan(40);
  expect(await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.scrollHeight - el.clientHeight), 'the frame body has none').toBe(0);
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const last = await page.locator('.trash-item').last().boundingBox();
  const frame = await page.locator('[data-testid="desk-frame"]').boundingBox();
  expect(insideFrame(last, frame), 'the last row is inside the frame once the list is scrolled').toBe(true);
});

test('#1148 search results with many hits: the frame body is the one scroll, the hit list has no box of its own, and the last hit can be reached', async ({ page }) => {
  await openDeskPages(page, 1200, 420);
  await goToDeskPage(page, 'search');
  await deskPageUp(page, 'search');
  await expect(page.locator('.note-item').first()).toBeVisible();
  const list = page.locator('.notes-list');
  const body = page.locator('[data-testid="desk-frame-body"]');
  const listRoom = await list.evaluate((el) => el.scrollHeight - el.clientHeight);
  const listOverflow = await list.evaluate((el) => getComputedStyle(el).overflowY);
  expect(listRoom, `the hit list has no scroll of its own (room ${listRoom}, overflow-y ${listOverflow})`).toBe(0);
  expect(listOverflow, 'the hit list has no overflow rule').toBe('visible');
  const bodyRoom = await body.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(bodyRoom, `the frame body has room to scroll (room ${bodyRoom})`).toBeGreaterThan(40);
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const lastHit = page.locator('.note-item').last();
  const last = await lastHit.boundingBox();
  const frame = await page.locator('[data-testid="desk-frame"]').boundingBox();
  expect(insideFrame(last, frame), `the last hit is inside the frame once the body is scrolled (hit ${JSON.stringify(last)}, frame ${JSON.stringify(frame)})`).toBe(true);
  const hit = await lastHit.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!at && (at === el || el.contains(at));
  });
  expect(hit, 'the point at the last hit\'s centre lands on that hit').toBe(true);
});

/** What the band has for its contents, and what they need with "Settings" and with "Project settings", from the measuring row. */
async function bandRoom(page: Pg) {
  return page.locator(BAND).evaluate((el) => {
    const cs = getComputedStyle(el);
    const w = (k: string) => el.querySelector(`[data-measure="${k}"]`)!.getBoundingClientRect().width;
    const gap = parseFloat(cs.columnGap);
    const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const rest = w('left') + gap + w('new-sheet-full') + gap + w('new-note-full') + gap;
    return { room, short: rest + w('settings-short'), full: rest + w('settings-full') };
  });
}

test('#1139 at 1200 by 800 with the chat docked at its default: New Sheet and New Note keep their words (no icon, no caret), the settings button reads "Settings", and at 1280 it has its full words', async ({ page }) => {
  await openMenuBoard(page, { width: 1200, height: 800 }, { projectName: 'Marketing Launch' });
  await openChatPanel(page);
  let b = await headerBoxes(page);
  await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: 'settled at 1200 with the chat' }).toEqual([]);
  expect(b.mode, 'New Sheet shows its words').toBe('full');
  expect(b.newNoteIcon, 'New Note shows its words').toBe(false);
  expect(b.caret, 'no caret').toBeNull();
  expect(await page.locator('[data-testid="desk-band-new-sheet"]').innerText()).toContain('New Sheet');
  expect(await page.locator('[data-testid="desk-band-new-note"]').innerText()).toContain('New Note');
  expect(b.gearText).toBe('Settings');
  expect(b.gearTitle, 'the name stays "Project settings"').toBe('Project settings');
  const at1200 = await bandRoom(page);
  console.log(`#1139 1200: room ${at1200.room.toFixed(1)}, needs ${at1200.short.toFixed(1)} with "Settings" (${(at1200.room - at1200.short).toFixed(1)} to spare), ${at1200.full.toFixed(1)} with "Project settings"`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => (await headerBoxes(page)).gearText, { message: 'the full words at 1280' }).toBe('Project settings');
  const at1280 = await bandRoom(page);
  console.log(`#1139 1280: room ${at1280.room.toFixed(1)}, needs ${at1280.full.toFixed(1)} with "Project settings" (${(at1280.room - at1280.full).toFixed(1)} to spare)`);
  b = await headerBoxes(page);
  expect(gearHeaderProblems(b), 'and nothing is cut or overlapped').toEqual([]);
});

test('#1139 at 900 wide with the chat open the band steps down and nothing is cut or overlapped; Project settings keeps its words', async ({ page }) => {
  await openMenuBoard(page, { width: 900, height: 800 }, { projectName: GEAR_LONG_NAME });
  const chat = await openChatPanel(page);
  let b = await headerBoxes(page);
  await expect.poll(async () => { b = await headerBoxes(page); return gearHeaderProblems(b); }, { message: 'settled at 900 with the chat' }).toEqual([]);
  expect(clearOfChat(b.header, chat), 'the band does not overlap the chat').toBe(true);
  console.log(`#1139 900 + chat ${chat.width.toFixed(0)}: mode ${b.mode}, band ${b.header.width.toFixed(0)}, name cut ${b.nameCut}`);
});

test('#1139 the fold: in a narrow Desk New Sheet goes into the caret menu, the menu opens above the chat, and its New Sheet makes a sheet', async ({ page }) => {
  await openMenuBoard(page, { width: 1400, height: 900 }, { projectName: GEAR_LONG_NAME });
  await recordCreates(page, () => null);
  await openChatPanel(page);
  // The one width that folds, read from the band's own measuring row: the room the long name and every
  // button as its smallest form (Settings short, both create buttons as icons) need, less one pixel. The
  // rule steps through every earlier layout and still cuts the name, so it folds New Sheet into the menu.
  const foldWidth = await page.locator(BAND).evaluate((band) => {
    const w = (key: string) => band.querySelector(`.desk-band__measure [data-measure="${key}"]`)!.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(band).columnGap) || 0;
    const parts = [w('new-sheet-icon'), w('new-note-icon'), w('settings-short')];
    return Math.ceil(w('left') + gap + parts.reduce((a, b) => a + b, 0) + (parts.length - 1) * gap) - 1;
  });
  await setBoardContentWidth(page, foldWidth);
  await expect.poll(async () => gearHeaderProblems(await headerBoxes(page)), { message: `settled at the fold width ${foldWidth}` }).toEqual([]);
  await expect(page.locator('[data-testid="desk-band-caret"]'), 'the narrow Desk reaches the fold').toHaveCount(1);
  const b = await headerBoxes(page);
  expect(gearHeaderProblems(b)).toEqual([]);
  expect(b.newSheet, 'New Sheet is not drawn outside the menu').toBeNull();
  await page.locator('[data-testid="desk-band-caret"]').click();
  const menu = page.locator('[data-testid="desk-band-caret-menu"]');
  await expect(menu).toBeVisible();
  await coverWithChat(page, menu);
  const hit = await topmostAtCentre(menu);
  expect(hit.overChat, 'the menu is placed over the chat').toBe(true);
  expect(hit.ok, `the menu is the topmost thing over the chat: ${JSON.stringify(hit)}`).toBe(true);
  await uncoverChat(page);
  await page.locator('[data-testid="desk-band-caret-new-sheet"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  await expect(page.locator('[data-testid="sheet-grid"]')).toBeVisible();
});

test('#1139 on a board folder tab New Note still goes to that tab, from the band', async ({ page }) => {
  await openScrollBoard(page, 1200, 800);
  await recordCreates(page, () => null);
  await page.locator('[role="tablist"] [role="tab"]').nth(2).click();
  await expect(page.locator('[role="tablist"] [role="tab"][aria-selected="true"]')).toHaveCount(1);
  await page.locator('[data-testid="desk-band-new-note"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__created[0])).toEqual({ kind: 'note', project_id: BOARD_PROJECT_ID, folder_id: 'fld_1' });
});

test('#1139 from a note, New Note and New Sheet land in the default folder, and Board opens All cards', async ({ page }) => {
  await openScrollBoard(page, 1200, 800);
  await recordCreates(page, () => null);
  const selectedTab = () => page.locator('[role="tablist"] [role="tab"][aria-selected="true"] .folder-tab-name').first().innerText();
  await page.locator('[role="tablist"] [role="tab"]').nth(2).click();
  expect(await selectedTab(), 'a folder tab is selected').not.toMatch(/^All/i);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.locator('[data-testid="desk-band-new-note"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(1);
  await page.locator('[data-testid="desk-band-new-sheet"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__created.length)).toBe(2);
  const made = await page.evaluate(() => (window as any).__created);
  expect(made.map((m: any) => m.kind)).toEqual(['note', 'sheet']);
  for (const m of made) expect(m.folder_id, 'the default folder, not the tab the card came from').toBe('fld_0');
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  expect(await selectedTab(), 'Board opens All cards').toMatch(/^All/i);
});

test('#1139 Project settings from a note: the back link reads Board, and it returns the tab if the note came from a card, else All cards', async ({ page }) => {
  await openScrollBoard(page, 1200, 800);
  const selectedTab = () => page.locator('[role="tablist"] [role="tab"][aria-selected="true"] .folder-tab-name').first().innerText();
  await page.locator('[role="tablist"] [role="tab"]').nth(2).click();
  const tab = await selectedTab();
  expect(tab).not.toMatch(/^All/i);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="desk-band-board"]')).toContainText('Board');
  await expect(page.locator('[data-testid="desk-band-board"]')).not.toContainText('All Projects');
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  expect(await selectedTab(), 'the tab the card came from').toBe(tab);

  // A note opened without a card (a link, the switcher): Board opens All cards.
  await page.evaluate(async (pid) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const nav = await load('/src/lib/services/navigation.ts');
    await nav.navigateTo({ view: 'note_editor', projectId: pid, noteId: 'card_3' });
  }, BOARD_PROJECT_ID);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="desk-band-board"]')).toContainText('Board');
  await page.locator('[data-testid="desk-band-board"]').click();
  await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  expect(await selectedTab(), 'All cards when there is no card to return to').toMatch(/^All/i);
});

/**
 * #1139 PR 3 audit follow-up: a page's own band button (All Projects "New Project") is counted
 * by the narrow rule. Narrowing the band never clips it, never overlaps the title, and never
 * shrinks it below its full width (it has no smaller form).
 */
test('#1139 a page with a band button of its own (All Projects, "New Project") narrows with nothing clipped or overlapped', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await goToDeskPage(page, 'allProjects');
  await deskPageUp(page, 'allProjects');
  const action = page.locator('[data-testid="desk-band-page-action"]');
  await expect(action).toHaveText('New Project');
  const read = () => page.locator(BAND).evaluate((band) => {
    const r = (el: Element | null) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width }; };
    const cs = getComputedStyle(band);
    const act = band.querySelector<HTMLElement>('[data-testid="desk-band-page-action"]')!;
    return {
      band: r(band)!, padL: parseFloat(cs.paddingLeft), padR: parseFloat(cs.paddingRight),
      title: r(band.querySelector('[data-testid="desk-band-title"]')), action: r(act)!, cut: act.scrollWidth > act.clientWidth + 1,
    };
  });
  const wide = await read();
  expect(wide.cut).toBe(false);
  for (const w of [900, 600, 450, 360, 300]) {
    await setBoardContentWidth(page, w);
    let b = await read();
    await expect.poll(async () => { b = await read(); return Math.abs(b.band.width - (w + 200)) > 400 ? 'not settled' : 'ok'; }).toBe('ok');
    expect(b.action.left, `${w}: the action starts inside the band's padding`).toBeGreaterThanOrEqual(b.band.left + b.padL - 0.5);
    expect(b.action.right, `${w}: the action ends inside the band's padding`).toBeLessThanOrEqual(b.band.right - b.padR + 0.5);
    expect(b.action.width, `${w}: the action keeps its full width`).toBeGreaterThanOrEqual(wide.action.width - 0.5);
    expect(b.cut, `${w}: the action is not clipped`).toBe(false);
    expect(b.title!.right, `${w}: the title ends before the action`).toBeLessThanOrEqual(b.action.left + 0.5);
  }
  await setBoardContentWidth(page, null);
});

test('#1139 the back button on the project settings band wears the left menu\'s All Projects icon when it reads All Projects, and the board icon when it reads Board', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await goToDeskPage(page, 'newProject');
  await deskPageUp(page, 'newProject');
  const glyph = () => page.locator('[data-testid="desk-band-board"] svg').getAttribute('data-icon');
  await expect(page.locator('[data-testid="desk-band-board"]')).toContainText('All Projects');
  expect(await glyph()).toBe('all-projects');
  expect(await page.locator('[data-testid="desk-band-board"] svg rect').count()).toBe(4);
  // Opened from a board, the same button reads Board and wears the board icon.
  await goToDeskPage(page, 'board');
  await deskPageUp(page, 'board');
  await page.locator('[data-testid="desk-band-settings"]').click();
  await expect(page.locator('[data-testid="desk-band-board"]')).toContainText('Board');
  expect(await glyph()).toBe('board');
});

/**
 * #1139 PR 4 (part of #799, #1130): the arrival motion when the content inside the frame changes.
 * Real engine. The animation is held with the Web Animations API at a known time, never waited
 * on with a timer: the page change is observed, the animation is paused at once, measured, and
 * then played to its `animationend`.
 */
async function arriveOn(page: Pg, key: DeskPageKey | 'dueToday', opts: { holdAt?: number } = {}) {
  // One in-page script: arm an observer for the new body, hold its animation (if asked), and make the change.
  return page.evaluate(async ({ key, pid, holdAt }) => {
    const w = window as any;
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    const nav = await load('/src/lib/services/navigation.ts');
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
    const r = (el: Element | null) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; };
    const rects = () => ({ frame: r(frame), band: r(document.querySelector('[data-testid="desk-band"]')) });
    const before = rects();
    w.__ends = 0;
    const onEnd = (e: Event) => { if ((e.target as HTMLElement)?.dataset?.testid === 'desk-frame-body') w.__ends++; };
    if (w.__onEnd) document.removeEventListener('animationend', w.__onEnd, true);
    w.__onEnd = onEnd;
    document.addEventListener('animationend', onEnd, true);
    const box: { held: { rects: ReturnType<typeof rects>; cs: Record<string, string>; matrix: string; bodies: number } | null } = { held: null };
    const hold: { anim: Animation | null } = { anim: null };
    const seen = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        const body = frame.querySelector('[data-testid="desk-frame-body"]') as HTMLElement | null;
        if (!body || body.dataset.seen) return;
        body.dataset.seen = '1';
        mo.disconnect();
        const a = body.getAnimations();
        if (holdAt != null && a.length) {
          hold.anim = a[0];
          hold.anim!.pause();
          hold.anim!.currentTime = holdAt;
          const cs = getComputedStyle(body);
          box.held = {
            rects: rects(),
            cs: { opacity: cs.opacity, animationName: cs.animationName },
            matrix: cs.transform,
            bodies: frame.querySelectorAll('[data-testid="desk-frame-body"]').length,
          };
        }
        resolve();
      });
      mo.observe(frame, { childList: true });
    });
    const board = { view: 'kanban', data: {}, context: { projectId: pid, projectName: 'Website Redesign' } };
    if (key === 'board') canvas.canvasState.set(board);
    else if (key === 'note') await nav.navigateTo({ view: 'note_editor', projectId: pid, noteId: 'card_3' });
    else if (key === 'settings') await nav.navigateTo({ view: 'project_config', projectId: pid });
    else if (key === 'allProjects') canvas.canvasState.set({ view: 'project_list', data: {}, context: {} });
    else if (key === 'allTasks') canvas.canvasState.set({ view: 'all_tasks', data: {}, context: {} });
    else if (key === 'trash') canvas.canvasState.set({ view: 'trash', data: {}, context: {} });
    else if (key === 'newProject') canvas.canvasState.set({ view: 'project_config', data: {}, context: {} });
    else if (key === 'dueToday') canvas.canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-12' } });
    else canvas.canvasState.set({ view: 'search_results', data: {}, context: { searchQuery: 'plan' } });
    await seen;
    w.__arrival = { before, held: box.held, play: () => hold.anim?.play() };
    return { before, held: box.held };
  }, { key, pid: BOARD_PROJECT_ID, holdAt: opts.holdAt ?? null });
}

async function restingBody(page: Pg) {
  return page.locator('[data-testid="desk-frame-body"]').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      transform: cs.transform, opacity: cs.opacity, filter: cs.filter, zIndex: cs.zIndex, willChange: cs.willChange, isolation: cs.isolation,
      animations: el.getAnimations().length, cls: el.className, name: cs.animationName, duration: cs.animationDuration,
      token: getComputedStyle(document.documentElement).getPropertyValue('--desk-arrive-in').trim(),
      distance: getComputedStyle(document.documentElement).getPropertyValue('--desk-motion-distance').trim(),
    };
  });
}

const tx = (matrix: string) => (matrix === 'none' ? 0 : parseFloat(matrix.replace(/^matrix\(/, '').split(',')[4]));

test('#1139 PR 4 a change of page: the new body arrives (slides in from the right and fades in over the token duration), the frame and band do not move, and nothing is left behind', async ({ page }) => {
  await openDeskPages(page, 1440, 900);
  await openChatPanel(page);
  const start = await bandGeometry(page);
  const { before, held } = await arriveOn(page, 'note', { holdAt: 110 });
  expect(held, 'the new body had an animation to hold').not.toBeNull();
  expect(held!.cs.animationName, 'the arrival keyframe').toBe('desk-arrive');
  expect(held!.bodies, 'one body: the old page is gone, there is no exit').toBe(1);
  // Mid-way: offset to the right of its resting place, and partly transparent.
  expect(tx(held!.matrix), 'it slides in from the right (a positive offset, shrinking to 0)').toBeGreaterThan(1);
  expect(tx(held!.matrix), 'and has not travelled the whole distance').toBeLessThan(56);
  expect(parseFloat(held!.cs.opacity)).toBeGreaterThan(0);
  expect(parseFloat(held!.cs.opacity)).toBeLessThan(1);
  // The frame and the band are where they were, during the animation.
  expect(sameBox(held!.rects.frame, before.frame), 'the frame holds during').toBe(true);
  expect(sameBox(held!.rects.band, before.band), 'the band holds during').toBe(true);
  const tokens = await restingBody(page);
  expect(tokens.cls).toContain('desk-arrive');
  expect(tokens.duration, 'the computed duration is the token').toBe(tokens.token);
  expect(tokens.token).toBe('0.22s');
  expect(tokens.distance).toBe('56px');
  // Play it out and wait for its own end event, not a timer.
  await page.evaluate(() => (window as any).__arrival.play());
  await expect.poll(() => page.evaluate(() => (window as any).__ends), { message: 'the body\'s animationend' }).toBe(1);
  const rest = await restingBody(page);
  expect(rest.transform, 'no transform left after the end').toBe('none');
  expect(rest.opacity).toBe('1');
  expect(rest.filter).toBe('none');
  expect(rest.zIndex).toBe('auto');
  expect(rest.willChange).toBe('auto');
  expect(rest.isolation).toBe('auto');
  expect(rest.animations, 'nothing is still running on the body').toBe(0);
  const end = await bandGeometry(page);
  expect(sameBox(end.frame, start.frame), 'the frame holds after').toBe(true);
  expect(sameBox(end.band, start.band), 'the band holds after').toBe(true);
  expect(end.pad).toEqual(start.pad);
});

test('#1139 PR 4 every page change arrives, in each direction (board, note, settings, All Projects, All Tasks, Trash, search, the new-project form), and none leaves two bodies', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  const walk: DeskPageKey[] = ['note', 'trash', 'settings', 'allProjects', 'newProject', 'allTasks', 'search', 'board'];
  for (const key of walk) {
    const { held } = await arriveOn(page, key, { holdAt: 60 });
    expect(held, `${key}: arrives with an animation`).not.toBeNull();
    expect(held!.cs.animationName, `${key}: the arrival keyframe`).toBe('desk-arrive');
    expect(held!.bodies, `${key}: one body`).toBe(1);
    await page.evaluate(() => (window as any).__arrival.play());
    await expect.poll(() => page.evaluate(() => (window as any).__ends), { message: `${key}: animationend` }).toBe(1);
    await deskPageUp(page, key);
    expect((await restingBody(page)).transform, `${key}: resting`).toBe('none');
  }
});

test('#1139 PR 4 the same page drawing again does not replay the arrival', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await arriveOn(page, 'settings', { holdAt: 60 });
  await page.evaluate(() => (window as any).__arrival.play());
  await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
  await deskPageUp(page, 'settings');
  await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => { (el as any).__mark = 'same'; });
  // The same page asked for again (same key), as the #1130 test does.
  await page.evaluate(async (pid) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    let cur: any; canvas.canvasState.subscribe((v: any) => (cur = v))();
    canvas.canvasState.set({ ...cur, context: { ...cur.context, projectId: pid } });
  }, BOARD_PROJECT_ID);
  await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  const after = await page.locator('[data-testid="desk-frame-body"]').evaluate((el) => ({ mark: (el as any).__mark, running: el.getAnimations().length }));
  expect(after.mark, 'the same body element').toBe('same');
  expect(after.running, 'no animation started').toBe(0);
  expect(await page.evaluate(() => (window as any).__ends), 'no second animationend').toBe(1);
});

test('#1139 PR 4 with reduced motion the content is there at once: no animation, resting transform and opacity', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { held } = await arriveOn(page, 'note', { holdAt: 110 });
  expect(held, 'no animation to hold').toBeNull();
  const rest = await restingBody(page);
  expect(rest.name, 'the animation name is none').toBe('none');
  expect(rest.animations).toBe(0);
  expect(rest.transform).toBe('none');
  expect(rest.opacity).toBe('1');
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__ends), 'nothing ended because nothing ran').toBe(0);
});

test('#1139 PR 4 once the arrival has ended a popover from the note is still topmost over the open chat (no stacking context is left on the body)', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
  // Wait on the engine's own state: the body has no animation running.
  await expect.poll(() => page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.getAnimations().length)).toBe(0);
  const rest = await restingBody(page);
  expect(rest.transform).toBe('none');
  expect(rest.opacity).toBe('1');
  await page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.folder-pill').evaluate((el) => (el as HTMLElement).click());
  const pop = page.locator('.folder-picker-dropdown').first();
  await expect(pop).toBeVisible();
  await coverWithChat(page, pop);
  const hit = await topmostAtCentre(pop);
  expect(hit.overChat, 'its centre is inside the chat\'s box').toBe(true);
  expect(hit.ok, `the Folder picker is topmost over the chat: ${JSON.stringify(hit)}`).toBe(true);
  await uncoverChat(page);
});

// #925 (Kitteh's audit of PR #1145, item 1): the click must land on a control and do what the control does.
test('#1139 PR 4 the content is interactive from the first frame: a click on the Folder pill of the arriving note opens its menu while the note is mid-arrival', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  await recordCreates(page, () => null);
  const { held } = await arriveOn(page, 'note', { holdAt: 60 });
  expect(held, 'held mid-arrival').not.toBeNull();
  // The band's own button is not part of the body; click a control inside the arriving body itself.
  const pill = page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.folder-pill');
  await expect(pill).toBeVisible();
  const state = () => page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.getAnimations().map((a) => a.playState));
  expect(await state(), 'the arrival is still held').toEqual(['paused']);
  const box = (await pill.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.folder-picker-dropdown'), 'the click landed: the Folder picker opened').toBeVisible();
  expect(await state(), 'the click happened mid-arrival').toEqual(['paused']);
  await page.evaluate(() => (window as any).__arrival.play());
  await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
});

test('#1139 PR 4 Home to a page and a page back to Home do not arrive (that is the Desk opening and closing, #925), and the next change after Home does', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  const home = async () => {
    await page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const canvas = await load('/src/lib/stores/canvas.ts');
      canvas.canvasState.set({ view: 'home', data: {}, context: {} });
    });
    await expect.poll(() => page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.getAnimations().length)).toBe(0);
  };
  await home();
  const fromHome = await arriveOn(page, 'note', { holdAt: 110 });
  expect(fromHome.held, 'Home to a note: no arrival').toBeNull();
  expect((await restingBody(page)).cls).not.toContain('desk-arrive');
  const second = await arriveOn(page, 'board', { holdAt: 110 });
  expect(second.held, 'a note to the board: arrives').not.toBeNull();
  await page.evaluate(() => (window as any).__arrival.play());
  await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
  await home();
  expect(await page.evaluate(() => document.querySelector('[data-testid="desk-frame-body"]')!.classList.contains('desk-arrive')), 'a page to Home: no arrival').toBe(false);
});

/**
 * #925 Piece A (part of #799, fixes #1108): the layout. Chat on the left by default, one divider,
 * the side property, the minimums, the snap to the strip, and fold hides (it does not unmount).
 * Spec home-views §42.11; scope on #925 and its amendment 1. Real engine, every number read from the
 * page: the tokens from the computed style, the boxes from `getBoundingClientRect`. The Desk is
 * measured by the frame's own rectangle (`[data-testid="desk-frame"]`), never `.main-content`.
 * No timers: every wait is on the page's own state.
 */
type Side925 = 'left' | 'right';
type Rect925 = { left: number; right: number; top: number; bottom: number; width: number; height: number };
const SIDES: Side925[] = ['left', 'right'];
const EPS925 = 0.5;

/** The layout tokens, as the page resolves them. Each is NaN when the token does not exist. */
async function tokens925(page: Pg) {
  return page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.app') as HTMLElement);
    const px = (n: string) => parseFloat(cs.getPropertyValue(n));
    return {
      // #1223: the chat's widest is a share of the app's width.
      chatMin: px('--chat-min-width'), chatMax: Math.floor(px('--chat-max-share') * (document.querySelector('.app') as HTMLElement).clientWidth), chatDefault: px('--chat-default-width'),
      deskMin: px('--desk-min-width'), gap: px('--desk-frame-gap'), divider: px('--divider-width'),
      step: px('--divider-key-step'), strip: px('--chat-strip-width'), rail: px('--sidebar-rail-width'),
    };
  });
}

/** The shell's boxes: the menu rail, the chat, the divider, the strip, and the Desk frame. */
async function shell925(page: Pg) {
  return page.evaluate(() => {
    const r = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const chat = document.querySelector('.app > .chat-panel') as HTMLElement | null;
    const cs = chat ? getComputedStyle(chat) : null;
    const inner = chat?.querySelector('.chat-sidebar') as HTMLElement | null;
    return {
      side: (document.querySelector('.app') as HTMLElement).dataset.chatSide ?? null,
      rail: r(document.querySelector('.app > .sidebar-rail-spacer')),
      chat: r(chat),
      chatPosition: cs?.position ?? null,
      chatBorders: cs ? { left: parseFloat(cs.borderLeftWidth), right: parseFloat(cs.borderRightWidth) } : null,
      folded: !!chat?.classList.contains('collapsed'),
      innerDisplay: inner ? getComputedStyle(inner).display : null,
      innerInert: !!inner?.closest('[inert]'),
      inner: r(inner),
      dividers: document.querySelectorAll('.chat-resize-handle').length,
      divider: r(document.querySelector('.app > .chat-resize-handle')),
      strip: r(document.querySelector('.app > .chat-panel-collapsed')),
      frame: r(document.querySelector('[data-testid="desk-frame"]')),
      saved: localStorage.getItem('pane-chat-width'),
    };
  });
}
type Shell925 = Awaited<ReturnType<typeof shell925>>;

async function setChatSide(page: Pg, side: Side925) {
  await page.evaluate(async (s) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.chatSide.set(s);
  }, side);
  await expect(page.locator('.app')).toHaveAttribute('data-chat-side', side);
}

async function setMenuPinned(page: Pg, pinned: boolean) {
  await page.evaluate(async (p) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    app.sidebarMenuOpen.set(p);
  }, pinned);
}

/** Two animation frames: the page's ResizeObserver and layout have run. A frame callback, not a timer. */
const frames2 = (page: Pg) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

const intersects = (a: Rect925 | null, b: Rect925 | null) =>
  !!a && !!b && a.width > 0 && b.width > 0 && a.left < b.right - EPS925 && b.left < a.right - EPS925 && a.top < b.bottom - EPS925 && b.top < a.bottom - EPS925;

/** The x the pointer must reach, from the divider's centre at the drag's start, for the chat's raw width to be `raw`. */
function xForRaw(start: Shell925, side: Side925, raw: number) {
  const startX = start.divider!.left + start.divider!.width / 2;
  const startWidth = start.folded ? 0 : start.chat!.width;
  return side === 'left' ? startX + (raw - startWidth) : startX - (raw - startWidth);
}

async function pointerOnDivider(page: Pg) {
  const d = (await page.locator('.app > .chat-resize-handle').boundingBox())!;
  const y = d.y + d.height / 2;
  await page.mouse.move(d.x + d.width / 2, y);
  await page.mouse.down();
  return y;
}

/**
 * The note's title row and its pills, measured in the page: what must hold at any Desk width. The title
 * keeps at least `--note-title-min-width` (read from the page), and the pills, which drop to their own
 * line under it when it would get less, are whole, inside the row, and never over the title's box.
 */
async function notePillProblems(page: Pg) {
  return page.locator('[data-testid="desk-note"] .title-row').evaluate((row) => {
    const problems: string[] = [];
    const eps = 0.5;
    const rb = row.getBoundingClientRect();
    const cs = getComputedStyle(row);
    const inL = rb.left + (parseFloat(cs.paddingLeft) || 0);
    const inR = rb.right - (parseFloat(cs.paddingRight) || 0);
    const frame = (document.querySelector('[data-testid="desk-frame"]') as HTMLElement);
    const fb = frame.getBoundingClientRect();
    const fInL = fb.left + frame.clientLeft;
    const fInR = fInL + frame.clientWidth;
    const pills = Array.from(row.querySelectorAll<HTMLElement>('.metadata-pills-inline > .pill-wrapper > button.pill')).map((p) => p.getBoundingClientRect());
    if (pills.length < 3) problems.push(`only ${pills.length} pills`);
    const title = (row.querySelector('.title-input') as HTMLElement).getBoundingClientRect();
    const floor = parseFloat(getComputedStyle(document.querySelector('.app') as HTMLElement).getPropertyValue('--note-title-min-width'));
    if (!(floor > 0)) problems.push('--note-title-min-width is not a token');
    else if (title.width < floor - eps) problems.push(`the title has ${title.width.toFixed(1)}px, less than --note-title-min-width ${floor}`);
    pills.forEach((p, i) => {
      if (p.left < inL - eps || p.right > inR + eps) problems.push(`pill ${i} is outside the title row (${p.left.toFixed(1)}..${p.right.toFixed(1)} vs ${inL.toFixed(1)}..${inR.toFixed(1)})`);
      if (p.bottom > rb.bottom + eps || p.top < rb.top - eps) problems.push(`pill ${i} is outside the title row's height`);
      if (p.left < fInL - eps || p.right > fInR + eps) problems.push(`pill ${i} is outside the frame's inner box`);
      const overTitle = p.left < title.right - eps && title.left < p.right - eps && p.top < title.bottom - eps && title.top < p.bottom - eps;
      if (overTitle) problems.push(`pill ${i} overlaps the title`);
      pills.forEach((q, j) => { if (j > i && p.left < q.right - eps && q.left < p.right - eps && p.top < q.bottom - eps && q.top < p.bottom - eps) problems.push(`pill ${i} overlaps pill ${j}`); });
    });
    return problems;
  });
}

/** Sets the Desk frame's own width (the input every Desk box fits to); null gives it back to the layout. */
async function setFrameWidth(page: Pg, w: number | null) {
  await page.evaluate((w) => {
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
    frame.style.flex = w === null ? '' : 'none';
    frame.style.width = w === null ? '' : `${w}px`;
  }, w);
  await frames2(page);
}

/** `setFrameWidth` and the frame's measured width after the two frames, in one round trip (the scans run this per pixel). */
async function setFrameWidthAndRead(page: Pg, w: number) {
  return page.evaluate(async (w) => {
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
    frame.style.flex = 'none';
    frame.style.width = `${w}px`;
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return frame.getBoundingClientRect().width;
  }, w);
}

/**
 * Finds the narrowest width at which `check` reports no problem, stepping down from `from`. Every
 * width from `from` down to `floor` is checked one pixel at a time: a token at `floor` is safe only
 * if each of those widths passes, so a single bad pixel in that range makes the need larger than
 * the token. Below `floor` (where the token is not claimed) the first failing width is found by
 * halving down to 150, only to report how much room is left. `check(w)` sets the width, measures
 * it, and returns the problems and the measured width. Returns the narrowest passing measured
 * width (null if `from` already fails) and the problems one step below it.
 */
async function narrowestWidth(from: number, floor: number, check: (w: number) => Promise<{ problems: string[]; width: number }>) {
  let need: number | null = null;
  floor = Math.min(floor, from);
  for (let w = from; w >= floor; w--) {
    const c = await check(w);
    if (c.problems.length) return { need, firstProblem: c.problems };
    need = c.width;
  }
  let hi = floor; // passes, and every width above it up to `from` passes
  let lo = 149; // treated as failing; never measured
  let firstProblem: string[] = [];
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const c = await check(mid);
    if (c.problems.length) { lo = mid; firstProblem = c.problems; } else { hi = mid; need = c.width; }
  }
  return { need, firstProblem };
}

/**
 * The narrowest Desk frame at which `problems` reports nothing: every width from `from` down to
 * `floor` one pixel at a time (see `narrowestWidth`), then halving below it.
 */
async function narrowestFrame(page: Pg, from: number, floor: number, problems: () => Promise<string[]>) {
  const r = await narrowestWidth(from, floor, async (w) => {
    // One round trip sets the width, waits the two frames, and reads the frame's measured width; the
    // measure functions then run on that settled page (3 round trips a step, not 5).
    const width = await setFrameWidthAndRead(page, w);
    const p = await problems();
    return { problems: p, width: p.length ? w : width };
  });
  await setFrameWidth(page, null);
  return r;
}

/** The composer row in the chat at its current width: what must hold at any chat width. */
async function composerProblems(page: Pg) {
  return page.locator('[data-testid="composer-row"]').evaluate((row) => {
    const problems: string[] = [];
    const eps = 0.5;
    const box = (document.querySelector('[data-testid="composer-box"]') as HTMLElement).getBoundingClientRect();
    if (row.scrollWidth > row.clientWidth + eps) problems.push(`the row scrolls (${row.scrollWidth} > ${row.clientWidth})`);
    const send = (row.querySelector('.send-btn') as HTMLElement).getBoundingClientRect();
    if (send.right > box.right + eps || send.width <= 0) problems.push('Send is not inside the composer box');
    const ctrls = Array.from(row.querySelectorAll('button')).map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.left - b.left);
    for (let i = 1; i < ctrls.length; i++) if (ctrls[i - 1].right > ctrls[i].left + eps) problems.push(`controls ${i - 1} and ${i} overlap`);
    for (const c of ctrls) if (c.right > box.right + eps) problems.push('a control is outside the box');
    return problems;
  });
}

/** The title row at the Desk's width: the title, its text, the pills, and the row, as boxes. */
async function titleRowBoxes(page: Pg) {
  return page.locator('[data-testid="desk-note"] .title-row').evaluate((row) => {
    const r = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
    const title = row.querySelector('.title-input') as HTMLInputElement;
    const root = getComputedStyle(document.querySelector('.app') as HTMLElement);
    return {
      row: r(row), title: r(title), titleCut: title.scrollWidth > title.clientWidth + 1, titleScroll: [title.scrollWidth, title.clientWidth],
      pills: Array.from(row.querySelectorAll('.metadata-pills-inline > .pill-wrapper > button.pill')).map(r),
      minWidth: parseFloat(root.getPropertyValue('--note-title-min-width')),
      rowHeight: parseFloat(root.getPropertyValue('--note-title-row-height')),
    };
  });
}

for (const side of SIDES) {
  test(`#1154 a note's title is readable at the Desk's minimum and the pills are whole under it; at 1400 it is one line as before (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    await expect(page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.due')).toBeVisible();
    await frames2(page);
    const t = await tokens925(page);
    const frame = (await shell925(page)).frame!;
    let b = await titleRowBoxes(page);
    const note = `frame ${frame.width.toFixed(0)}, token ${b.minWidth}, title ${b.title.width.toFixed(1)} (scroll ${b.titleScroll}), row ${JSON.stringify(b.row)}, pills ${JSON.stringify(b.pills)}`;
    expect(b.minWidth, 'the title floor is a token').toBeGreaterThan(0);
    expect(frame.width, `the Desk is narrow (${note})`).toBeLessThan(t.deskMin + 100);
    expect(b.title.width, `the title keeps its floor: ${note}`).toBeGreaterThanOrEqual(b.minWidth - EPS925);
    expect(b.titleCut, `"Launch checklist" is not cut: ${note}`).toBe(false);
    expect(await notePillProblems(page), `the pills are whole, inside the row, and clear of the title: ${note}`).toEqual([]);
    expect(Math.min(...b.pills.map((p) => p.top)), `the pills are under the title: ${note}`).toBeGreaterThanOrEqual(b.title.bottom - EPS925);
    // A wide Desk: one line, the pills level with the title, the row its token height.
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect.poll(async () => (await shell925(page)).frame!.width, { message: 'the Desk widens' }).toBeGreaterThan(t.deskMin + 300);
    await frames2(page);
    b = await titleRowBoxes(page);
    const wide = `row ${JSON.stringify(b.row)}, title ${JSON.stringify(b.title)}, pills ${JSON.stringify(b.pills)}`;
    expect(b.row.height, `one line at 1400 at the token height ${b.rowHeight}: ${wide}`).toBeCloseTo(b.rowHeight, 0);
    const titleMid = (b.title.top + b.title.bottom) / 2;
    for (const p of b.pills) expect(Math.abs((p.top + p.bottom) / 2 - titleMid), `a pill is level with the title: ${wide}`).toBeLessThanOrEqual(EPS925 + 1);
    expect(await notePillProblems(page), 'and nothing is wrong at 1400').toEqual([]);
  });

  test(`#1154 a 60-character title ends in an ellipsis at the Desk's minimum and the pills stay whole (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    await frames2(page);
    await page.locator('[data-testid="desk-note"] .title-input').fill(GEAR_LONG_NAME);
    await frames2(page);
    const b = await titleRowBoxes(page);
    const note = `title ${b.title.width.toFixed(1)} (scroll ${b.titleScroll}), row ${JSON.stringify(b.row)}, pills ${JSON.stringify(b.pills)}`;
    expect(b.titleCut, `the long title is cut with an ellipsis: ${note}`).toBe(true);
    expect(b.title.width, `and still has its floor: ${note}`).toBeGreaterThanOrEqual(b.minWidth - EPS925);
    expect(await notePillProblems(page), `the pills are whole: ${note}`).toEqual([]);
  });
}

// #925 test 9, "the minimum widths are the real boxes' needs", is one test per box (the note's pills,
// the composer, the board's tab row, the board's band) so each scan finishes well inside the default
// test timeout on the Mac WebKit runner. The Desk's need is the widest of the three Desk boxes, so
// asserting `--desk-min-width` is at least each of them is the same as asserting it is at least their max.
test('#925 the minimum widths are the real boxes\' needs: --desk-min-width is at least what a note\'s band, title row, and pills measure', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
  await expect(page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.due')).toBeVisible();
  const t = await tokens925(page);
  const note = await narrowestFrame(page, 600, Math.floor(t.deskMin), async () => [...deskHeaderProblems(await headerBoxes(page)), ...(await notePillProblems(page))]);
  console.log(`#925 measured: Desk frame: note ${note.need} (below: ${note.firstProblem.join('; ')}); token desk ${t.deskMin}`);
  expect(note.need, 'the note fits at some frame width').not.toBeNull();
  expect(t.deskMin, '--desk-min-width is at least the Desk\'s need (the note)').toBeGreaterThanOrEqual(note.need! - EPS925);
});

test('#925 the minimum widths are the real boxes\' needs: --chat-min-width is at least what the band and the composer row measure, with an agent, crew, and a job session open (#1202)', async ({ page }) => {
  // #1202: this test once measured a chat with no agent, so the Crew button was never drawn. The widest
  // case is a job visit: Back, the dot, a long name at its floor, the tag, and Crew with its number.
  await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
  await seedOpenSession(page, { title: LONG_TITLE, origin: 'schedule', projectId: BOARD_PROJECT_ID, crew: 3, back: true });
  await expect(page.locator('[data-testid="ss-crew-btn"]')).toBeVisible();
  const t = await tokens925(page);
  const floor = (await bandTokens(page)).sessionMinLast;
  const chatEl = page.locator('.app > .chat-panel');
  const chat = await narrowestWidth(330, Math.floor(t.chatMin) - 20, async (w) => {
    await chatEl.evaluate((el, w) => { (el as HTMLElement).style.setProperty('width', `${w}px`, 'important'); }, w);
    await frames2(page);
    const v = await visibleState(page);
    const p = [...(await composerProblems(page)), ...(await collectOverlaps(page)).problems, ...(v.triggerWidth < floor - EPS925 ? [`the name is under its floor (${v.triggerWidth})`] : [])];
    return { problems: p, width: p.length ? w : (await chatEl.boundingBox())!.width };
  });
  await chatEl.evaluate((el) => { (el as HTMLElement).style.removeProperty('width'); });
  console.log(`#925 measured: chat ${chat.need} (first problem below it: ${chat.firstProblem.join('; ')}); token chat ${t.chatMin}`);
  expect(chat.need, 'the chat fits at some width').not.toBeNull();
  expect(t.chatMin, '--chat-min-width is at least the chat\'s need').toBeGreaterThanOrEqual(chat.need! - EPS925);
});

test('#925 the minimum widths are the real boxes\' needs: --desk-min-width is at least what the board\'s band and folder tab row measure', async ({ page }) => {
  // The board: the band and the folder tab row (with the "+" and More).
  await openFolderBoard(page, 1400, BOARD_MANY);
  const t = await tokens925(page);
  const board = await narrowestFrame(page, 600, Math.floor(t.deskMin), async () => [
    ...gearHeaderProblems(await headerBoxes(page)),
    ...folderTabProblems(await folderTabBoxes(page), BOARD_MANY.length),
  ]);
  console.log(`#925 measured: Desk frame: board tab row ${board.need} (below: ${board.firstProblem.join('; ')}); token desk ${t.deskMin}`);
  expect(board.need, 'the board fits at some frame width').not.toBeNull();
  expect(t.deskMin, '--desk-min-width is at least the Desk\'s need (the board)').toBeGreaterThanOrEqual(board.need! - EPS925);
});

test('#925 the minimum widths are the real boxes\' needs: --desk-min-width is at least what the band with the dot and a name kept to its ellipsis measures, and they pass at the token', async ({ page }) => {
  // #925 amendment 2, item 2, and amendment 3: the board's band with the #1121 dot and a normal project name.
  await openMenuBoard(page, { width: 1400, height: 900 }, { category: DOT_CATEGORY, categories: [{ category: DOT_CATEGORY, color: DOT_COLOR }] });
  const menuDot = await sidebarDotSize(page);
  const t = await tokens925(page);
  const band = await narrowestFrame(page, 600, Math.floor(t.deskMin), async () => {
    const d = await dotBoxes(page);
    return [
      ...gearHeaderProblems(await headerBoxes(page)),
      ...dotHeaderProblems(d, DOT_RGB, menuDot),
      ...nameFloorProblems(d, 'Website Redesign'),
    ];
  });
  console.log(`#925 measured: board band with the dot and the name ${band.need} (below: ${band.firstProblem.join('; ')}); token desk ${t.deskMin}`);
  expect(band.need, 'the band with the dot and the name fits at some frame width').not.toBeNull();
  expect(t.deskMin, '--desk-min-width is at least the Desk\'s need (the band)').toBeGreaterThanOrEqual(band.need! - EPS925);

  // And at the token itself the band, its dot, and the name pass (every width above it passed in the scan).
  await setFrameWidth(page, t.deskMin);
  const atMin = await dotBoxes(page);
  expect(gearHeaderProblems(await headerBoxes(page))).toEqual([]);
  expect(dotHeaderProblems(atMin, DOT_RGB, menuDot)).toEqual([]);
  expect(nameFloorProblems(atMin, 'Website Redesign')).toEqual([]);
  console.log(`#925 at --desk-min-width ${t.deskMin}: the name is ${atMin.name.width.toFixed(1)} wide, cut ${atMin.nameCut} (${atMin.nameOverflow})`);
});

test('#925 default: on a project the menu rail, then the chat, then one divider, then the Desk; the chat draws no border on the Desk side', async ({ page }) => {
  await openFolderBoard(page, 1200, FEW_FOLDERS);
  await page.setViewportSize({ width: 1200, height: 800 });
  await frames2(page);
  const s = await shell925(page);
  expect(s.side).toBe('left');
  expect(s.dividers, 'exactly one divider').toBe(1);
  expect(s.folded).toBe(false);
  expect(s.rail!.right, 'the menu rail is left of the chat').toBeLessThanOrEqual(s.chat!.left + EPS925);
  expect(s.chat!.right, 'the chat is left of the divider').toBeLessThanOrEqual(s.divider!.left + EPS925);
  expect(s.divider!.right, 'the divider is left of the Desk frame').toBeLessThanOrEqual(s.frame!.left + EPS925);
  expect(s.chatBorders!.right, 'no border on the Desk side of the chat').toBe(0);
  expect(s.chatBorders!.left, 'no border on the chat at all').toBe(0);
  expect(s.strip, 'no strip while open').toBeNull();
});

for (const side of SIDES) {
  test(`#925 #1108 (a) load: a saved chat of 600 in a 900 by 900 window with a note on the Desk keeps the Desk at its minimum, and the 600 comes back when the window widens (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 600 });
    await setChatSide(page, side);
    await frames2(page);
    const t = await tokens925(page);
    const s = await shell925(page);
    console.log(`#925 #1108 load ${side}: chat ${s.chat!.width}, frame ${s.frame!.width}, desk min ${t.deskMin}`);
    expect(s.folded, 'the chat stays open at 900').toBe(false);
    expect(s.frame!.width, 'the frame is at least --desk-min-width').toBeGreaterThanOrEqual(t.deskMin - EPS925);
    expect(s.chat!.width, 'the chat is clamped below the saved 600').toBeLessThan(600);
    expect(s.saved, 'the saved width is not rewritten by the clamp').toBe('600');
    expect(intersects(s.chat, s.frame), 'the chat is not drawn over the Desk').toBe(false);
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect.poll(async () => (await shell925(page)).chat!.width, { message: 'the saved 600 comes back' }).toBe(600);
  });

  test(`#925 #1108 (b) resize: a chat of 600 at 1400 and the window made 900 keeps the Desk at its minimum; widening gives 600 back (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 600 });
    await setChatSide(page, side);
    await expect.poll(async () => (await shell925(page)).chat!.width).toBe(600);
    await page.setViewportSize({ width: 900, height: 900 });
    const t = await tokens925(page);
    await expect.poll(async () => (await shell925(page)).frame!.width, { message: 'the frame keeps its minimum after the resize' }).toBeGreaterThanOrEqual(t.deskMin - EPS925);
    const s = await shell925(page);
    expect(s.folded).toBe(false);
    expect(s.saved).toBe('600');
    expect(intersects(s.chat, s.frame)).toBe(false);
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect.poll(async () => (await shell925(page)).chat!.width, { message: 'the saved 600 comes back' }).toBe(600);
    expect((await shell925(page)).saved).toBe('600');
  });

  test(`#925 #1108 (c) drag: dragging the divider far into the Desk stops with the Desk frame at its minimum (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await frames2(page);
    const t = await tokens925(page);
    const y = await pointerOnDivider(page);
    await page.mouse.move(side === 'left' ? 899 : 1, y, { steps: 10 });
    const during = await shell925(page);
    expect(during.frame!.width, 'during the drag the frame keeps its minimum').toBeGreaterThanOrEqual(t.deskMin - EPS925);
    await page.mouse.up();
    const s = await shell925(page);
    console.log(`#925 #1108 drag ${side}: chat ${s.chat!.width}, frame ${s.frame!.width}, saved ${s.saved}`);
    expect(s.frame!.width, 'after the drag the frame keeps its minimum').toBeGreaterThanOrEqual(t.deskMin - EPS925);
    // The stop is the room, not anything short of it: the frame sits at its minimum.
    expect(s.frame!.width).toBeLessThanOrEqual(t.deskMin + 1);
    expect(Number(s.saved), 'the drag saves the width it ended at').toBeCloseTo(s.chat!.width, 0);
  });
}

for (const side of SIDES) {
  test(`#925 #1108 a note in a 900 window with a saved chat of 600: the band, the title row and its pills, and the tab row are unclipped, and every pill menu and the band's menu open inside the window, on top (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 600 });
    await setChatSide(page, side);
    await expect(page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.due')).toBeVisible();
    // The note's arrival (#1139 PR 4) has ended: the engine's own state, not a timer.
    await expect.poll(() => page.locator('[data-testid="desk-frame-body"]').evaluate((el) => el.getAnimations().length)).toBe(0);
    await frames2(page);
    const t = await tokens925(page);
    const s = await shell925(page);
    expect(s.frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);
    expect(await notePillProblems(page), 'the pills are inside the frame and do not overlap').toEqual([]);
    expect(deskHeaderProblems(await headerBoxes(page)), 'the band').toEqual([]);
    const band = await page.locator(BAND).evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(band.scroll, 'the band does not scroll sideways').toBeLessThanOrEqual(band.client);

    const corners = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => {
      const b = el.getBoundingClientRect();
      // Just inside each corner, past its rounding (the measured radius), so the point is on the popover's own box.
      const i = Math.ceil(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) + 1;
      const pts = [[b.left + i, b.top + i], [b.right - i, b.top + i], [b.left + i, b.bottom - i], [b.right - i, b.bottom - i]];
      return {
        inside: b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5,
        corners: pts.map(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && el.contains(hit); }),
        hits: pts.map(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit ? `${hit.tagName}.${String(hit.className).slice(0, 40)}` : null; }),
        box: [b.left, b.top, b.right, b.bottom].map(Math.round),
      };
    });
    const pill = (n: number) => `[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper:nth-child(${n}) > button.pill`;
    const cases = [
      { name: 'Folder picker', trigger: pill(1), popover: '.folder-picker-dropdown' },
      { name: 'status menu', trigger: pill(2), popover: '.pill-dropdown' },
      { name: 'priority menu', trigger: pill(3), popover: '.pill-dropdown' },
      { name: 'date picker', trigger: '[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.due', popover: '.pill-date-picker' },
    ];
    for (const c of cases) {
      await page.locator(c.trigger).click();
      const pop = page.locator(c.popover).first();
      await expect(pop, c.name).toBeVisible();
      const m = await corners(pop);
      expect(m.inside, `${c.name} is inside the window: ${JSON.stringify(m)}`).toBe(true);
      expect(m.corners, `${c.name} is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
      await page.evaluate(() => document.body.click());
      await expect(page.locator(c.popover)).toHaveCount(0);
    }
    // The band's New Sheet menu: at this Desk width the band has folded New Sheet into the caret.
    const caret = page.locator('[data-testid="desk-band-caret"]');
    await expect(caret, 'the narrow Desk reaches the caret menu').toHaveCount(1);
    await caret.click();
    const menu = page.locator('[data-testid="desk-band-caret-menu"]');
    await expect(menu).toBeVisible();
    const mm = await corners(menu);
    expect(mm.inside, 'the band\'s menu is inside the window').toBe(true);
    expect(mm.corners, 'the band\'s menu is on top at its four corners').toEqual([true, true, true, true]);
    await page.locator('.sheet-caret-overlay').dispatchEvent('click');
    await expect(menu).toHaveCount(0);

    // The board in the same window: the folder tab row is unclipped.
    await page.locator('[data-testid="desk-band-board"]').click();
    await expect(page.locator('[data-testid="folder-tabs"] [role="tablist"]')).toBeVisible();
    const row = await page.locator('[data-testid="folder-tabs"] [data-fit-row]').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(row.scroll, 'the folder tab row does not scroll sideways').toBeLessThanOrEqual(row.client);
    expect((await shell925(page)).frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);
  });
}

/**
 * #1152: every pop-up a note opens stays inside the window through the one `fitMenuToWindow`.
 * The real minimum (900 by 600) already shows the pill menus fit when they open (the test above), so
 * these make the window one whose edge cuts the pop-up's box (the note's pill dropdowns close on a window
 * resize or a scroll, `Editor.svelte` `handlePillClose`, so the window is that size before they open). The margin is read from the page's own constant.
 */
async function popupFit(loc: import('@playwright/test').Locator) {
  return loc.evaluate(async (el) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const { MENU_VIEWPORT_MARGIN: m } = await load('/src/lib/utils/moveTargets.ts');
    const b = el.getBoundingClientRect();
    const i = Math.ceil(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) + 1;
    const pts = [[b.left + i, b.top + i], [b.right - i, b.top + i], [b.left + i, b.bottom - i], [b.right - i, b.bottom - i]];
    return {
      margin: m as number,
      inside: b.left >= m - 0.5 && b.top >= m - 0.5 && b.right <= innerWidth - m + 0.5 && b.bottom <= innerHeight - m + 0.5,
      corners: pts.map(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && el.contains(hit); }),
      box: [b.left, b.top, b.right, b.bottom].map(Math.round),
      window: [innerWidth, innerHeight],
    };
  });
}

for (const side of SIDES) {
  test(`#1152 the status and priority menus open inside a window whose bottom edge would cut them (chat ${side}; the dropdowns close on a window resize, so the window is made that size first)`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await expect(page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.due')).toBeVisible();
    await frames2(page);
    for (const [name, n] of [['status', 2], ['priority', 3]] as const) {
      await page.setViewportSize({ width: 900, height: 900 });
      const trigger = page.locator(`[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper:nth-child(${n}) > button.pill`);
      const t = (await trigger.boundingBox())!;
      const height = Math.round(t.y + t.height + 40);
      await page.setViewportSize({ width: 900, height });
      // The resize event has been handled (it closes any open dropdown) before the pill is clicked.
      await frames2(page);
      await expect(trigger, `${name} pill is still on screen in a 900 by ${height} window`).toBeVisible();
      // A script click: a real click scrolls the pill into view in a window this short, and a scroll closes the dropdown.
      await trigger.dispatchEvent('click');
      const pop = page.locator('.pill-dropdown');
      await expect(pop, name).toBeVisible();
      const m = await popupFit(pop);
      expect(m.inside, `${name} menu is inside a 900 by ${height} window: ${JSON.stringify(m)}`).toBe(true);
      expect(m.corners, `${name} menu is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
      await page.evaluate(() => document.body.click());
      await expect(page.locator('.pill-dropdown')).toHaveCount(0);
    }
  });
}

for (const side of SIDES) {
  test(`#1152 the More menu at the window's real minimum (900 by 600) stays inside the window and scrolls to its last item (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 600 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    await frames2(page);
    await page.locator('[data-testid="desk-note"] .tpl-more-btn').evaluate((el) => (el as HTMLElement).click());
    const menu = page.locator('[data-testid="desk-note"] .tpl-menu');
    await expect(menu).toBeVisible();
    const m = await popupFit(menu);
    expect(m.inside, `the More menu is inside the window: ${JSON.stringify(m)}`).toBe(true);
    expect(m.corners, `the More menu is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
    const scroll = await menu.evaluate((el) => ({ room: el.scrollHeight - el.clientHeight, overflowY: getComputedStyle(el).overflowY }));
    expect(scroll.overflowY, `a menu taller than the window scrolls inside itself: ${JSON.stringify(scroll)}`).toBe('auto');
    await menu.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const last = await menu.locator('[role="menuitem"]').last().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { box: [r.left, r.top, r.right, r.bottom].map(Math.round), reached: !!at && el.contains(at), inside: r.bottom <= innerHeight };
    });
    expect(last, `the last item can be reached once the menu is scrolled: ${JSON.stringify(last)}`).toMatchObject({ reached: true, inside: true });
  });
}

/**
 * #1152 (Kitteh's audit of 6ac2755, finding 1): the More menu is fixed, so it closes when the note's body
 * scrolls or the window resizes (it would drift from its button), the way the pill menus do, and it does
 * NOT close when its own list scrolls. Real wheel events: the pointer is moved over the box and the wheel
 * turned, so the engine fires the `scroll` events itself.
 */
async function openLongNoteMore(page: Pg, side: Side925, height = 600) {
  const body = Array.from({ length: 80 }, (_, i) => `<p>Line ${i}</p>`).join('');
  await openDeskNote(page, { width: 900, height }, { chatWidth: 420, body });
  await setChatSide(page, side);
  await settleDeskMotion(page);
  await frames2(page);
  const container = page.locator('[data-testid="desk-note"] .editor-container');
  const room = await container.evaluate((el) => ({ room: el.scrollHeight - el.clientHeight, top: el.scrollTop }));
  expect(room.room, `the note is long enough to scroll: ${JSON.stringify(room)}`).toBeGreaterThan(100);
  const menu = page.locator('[data-testid="desk-note"] .tpl-menu');
  await page.locator('[data-testid="desk-note"] .tpl-more-btn').evaluate((el) => (el as HTMLElement).click());
  await expect(menu).toBeVisible();
  return { container, menu };
}

// The behaviour does not depend on the side (the menu is fixed and placed by the same clamp on both), but
// both sides are run: the menu's box and the body's box differ by side, and so does what a wheel lands on.
for (const side of SIDES) {
  test(`#1152 the More menu closes when the note's body scrolls (chat ${side})`, async ({ page }) => {
    const { container, menu } = await openLongNoteMore(page, side);
    const mb = (await menu.boundingBox())!;
    const cb = (await container.boundingBox())!;
    // The wheel is turned over the text, clear of the menu: the engine fires the body's `scroll` event itself.
    await page.mouse.move(cb.x + 40, cb.y + cb.height / 2);
    await page.mouse.wheel(0, 200);
    // The engine's wheel scroll can animate, so the body's scrollTop is polled, not read once.
    await expect.poll(() => container.evaluate((el) => el.scrollTop), { message: `the wheel scrolled the note's body (menu box ${JSON.stringify(mb)}, container ${JSON.stringify(cb)})` }).toBeGreaterThan(0);
    await expect(menu, `the menu is closed once the body scrolled to ${await container.evaluate((el) => el.scrollTop)}`).toHaveCount(0);
  });

  test(`#1152 the More menu stays open while its own list scrolls, and the last item comes into view (chat ${side})`, async ({ page }) => {
    // A window short enough (400 high) that the 530-high list does not fit and must scroll inside itself.
    const { menu } = await openLongNoteMore(page, side, 400);
    const mb = (await menu.boundingBox())!;
    const list = await menu.evaluate((el) => ({ room: el.scrollHeight - el.clientHeight, top: el.scrollTop }));
    expect(list.room, `the list is taller than its box, so it scrolls: ${JSON.stringify(list)} in ${JSON.stringify(mb)}`).toBeGreaterThan(0);
    // A real wheel over the menu: its `scroll` event has the menu itself as its target.
    await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => menu.evaluate((el) => el.scrollTop), { message: `the wheel scrolled the menu's own list (room ${list.room})` }).toBeGreaterThan(0);
    // The scroll is over when the last item is in view; the menu must still be there at that point.
    const last = menu.locator('[role="menuitem"]').last();
    await expect.poll(() => last.evaluate((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && el.contains(at) && r.bottom <= innerHeight; }), { message: 'the last item is scrolled into view' }).toBe(true);
    const inner = await menu.evaluate((el) => ({ top: el.scrollTop, room: el.scrollHeight - el.clientHeight }));
    await expect(menu, `the menu stays open while its list scrolls (scrollTop ${inner.top} of ${inner.room})`).toBeVisible();
  });

  test(`#1152 the More menu closes when the window resizes (chat ${side})`, async ({ page }) => {
    const { menu } = await openLongNoteMore(page, side);
    await page.setViewportSize({ width: 900, height: 560 });
    await expect(menu, 'the menu is closed after the window resized from 600 to 560 high').toHaveCount(0);
  });
}

/** Types into the open note: from an empty note, `lead`, then a `[[` query, with the list's own search mocked to many titles. */
async function typeWikiTrigger(page: Pg, lead: string) {
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'search_notes' && args?.request?.title_prefix) {
        return Array.from({ length: 8 }, (_, i) => ({ id: `wl_${i}`, note_id: `wl_${i}`, title: `Linked note ${i}`, project_id: 'proj_1', snippet: '', tags: [] }));
      }
      return inner(cmd, args);
    };
  });
  const editor = page.locator('[data-testid="desk-note"] .ProseMirror');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(`${lead}[[Linked`);
  const wiki = page.locator('body > .wiki-link-autocomplete');
  await expect(wiki).toBeVisible();
  await expect(wiki.locator('.autocomplete-item').first()).toHaveText(/Linked note/);
  return wiki;
}

// Chat on the left only: the Desk's right edge is the window's. With the chat on the right the Desk's right
// edge is 420 inside the window and a list that crosses it lands over the chat on purpose (#916), so no
// window edge is cut there (the bottom edge is tested on both sides, below).
{
  const side: Side925 = 'left';
  test(`#1152 the [[ list stays inside the window when the caret is near the Desk's right edge (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    await frames2(page);
    // A line of words that ends where a 200-wide list would cross the window's right edge: measured from the editor's own font and box.
    const lead = await page.locator('[data-testid="desk-note"] .ProseMirror').evaluate((pm) => {
      const cs = getComputedStyle(pm);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const avail = pm.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      let s = '';
      while (ctx.measureText(`${s}word [[Linked`).width <= avail - 8) s += 'word ';
      return s;
    });
    const wiki = await typeWikiTrigger(page, lead);
    const caret = await page.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { left: r.left, bottom: r.bottom }; });
    const m = await popupFit(wiki);
    expect(caret.left + (m.box[2] - m.box[0]), `the caret is near the right edge: caret ${JSON.stringify(caret)}, list ${JSON.stringify(m)}`).toBeGreaterThan(m.window[0] - m.margin);
    expect(m.inside, `the [[ list is inside the window: ${JSON.stringify(m)}`).toBe(true);
    expect(m.corners, `the [[ list is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
    expect(await wiki.evaluate((el) => getComputedStyle(el).position), 'the list is fixed, so the clamp can place it').toBe('fixed');
    expect(await wiki.evaluate((el) => getComputedStyle(el).overflowY), 'and keeps its own scroll').toBe('auto');
  });
}

for (const side of SIDES) {
  test(`#1152 the [[ list stays inside the window when the caret is near the window's bottom (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 600 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await frames2(page);
    const wiki = await typeWikiTrigger(page, '\n'.repeat(40));
    const caret = await page.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { left: r.left, bottom: r.bottom }; });
    const m = await popupFit(wiki);
    expect(caret.bottom + (m.box[3] - m.box[1]), `the caret is near the bottom: caret ${JSON.stringify(caret)}, list ${JSON.stringify(m)}`).toBeGreaterThan(m.window[1] - m.margin);
    expect(m.inside, `the [[ list is inside the window: ${JSON.stringify(m)}`).toBe(true);
    expect(m.corners, `the [[ list is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
  });
}

for (const side of SIDES) {
  test(`#925 drag: below the chat's minimum it snaps to the strip, back past it reopens at the dragged width, the strip restores the last saved width, and a double-click gives the default (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 500 });
    await setChatSide(page, side);
    await frames2(page);
    const t = await tokens925(page);
    let start = await shell925(page);
    expect(start.chat!.width).toBe(500);
    const y = await pointerOnDivider(page);
    // Below the minimum: never a width between 0 and the minimum.
    for (const raw of [t.chatMin - 1, Math.round(t.chatMin / 2), 10]) {
      await page.mouse.move(xForRaw(start, side, raw), y);
      const s = await shell925(page);
      expect(s.folded, `raw ${raw}: snapped shut`).toBe(true);
      expect(s.chat!.width, `raw ${raw}: no half state`).toBe(0);
      expect(s.strip, 'the strip shows').not.toBeNull();
    }
    // Back past the minimum: open at the dragged width.
    const back = t.chatMin + 60;
    await page.mouse.move(xForRaw(start, side, back), y);
    let s = await shell925(page);
    expect(s.folded).toBe(false);
    expect(Math.abs(s.chat!.width - back), `reopened at ${back}`).toBeLessThanOrEqual(1);
    await page.mouse.up();
    s = await shell925(page);
    expect(Math.abs(Number(s.saved) - back), 'the drag saved its width').toBeLessThanOrEqual(1);
    const saved = s.saved;

    // A drag that ends folded keeps the last good width saved.
    start = s;
    await pointerOnDivider(page);
    await page.mouse.move(xForRaw(start, side, Math.round(t.chatMin / 2)), y);
    await page.mouse.up();
    s = await shell925(page);
    expect(s.folded).toBe(true);
    expect(s.saved, 'a fold by drag keeps the last good width').toBe(saved);

    // The strip brings it back at that width.
    await page.getByRole('button', { name: 'Expand chat' }).click();
    await expect.poll(async () => (await shell925(page)).folded).toBe(false);
    s = await shell925(page);
    expect(Math.abs(s.chat!.width - Number(saved))).toBeLessThanOrEqual(1);

    // Double-click: the one default width.
    await page.locator('.app > .chat-resize-handle').dblclick();
    await expect.poll(async () => (await shell925(page)).chat!.width).toBe(t.chatDefault);
    expect((await shell925(page)).saved).toBe(String(t.chatDefault));
  });

  test(`#925 folded: still exactly one divider, at the strip's edge; the strip is named; the chat box keeps the collapsed class and draws nothing (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1200, height: 800 }, { chatWidth: 420 });
    await setChatSide(page, side);
    let s = await shell925(page);
    expect(s.folded).toBe(false);
    expect(s.innerDisplay).not.toBe('none');
    expect(s.inner!.width).toBeGreaterThan(0);
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect.poll(async () => (await shell925(page)).folded).toBe(true);
    s = await shell925(page);
    expect(s.dividers, 'still exactly one divider').toBe(1);
    expect(s.strip, 'the strip shows').not.toBeNull();
    if (side === 'left') expect(Math.abs(s.divider!.left - s.strip!.right), 'the divider is at the strip\'s Desk edge').toBeLessThanOrEqual(EPS925);
    else expect(Math.abs(s.divider!.right - s.strip!.left), 'the divider is at the strip\'s Desk edge').toBeLessThanOrEqual(EPS925);
    expect(s.innerDisplay, 'the folded chat is display: none').toBe('none');
    expect(s.innerInert, 'the folded chat is inert').toBe(true);
    expect(s.inner!.width + s.inner!.height, 'and has no box').toBe(0);
    await expect(page.getByRole('group', { name: 'Chat, collapsed' })).toBeVisible();
    const expand = page.getByRole('button', { name: 'Expand chat' });
    await expect(expand).toBeVisible();
    await expect(expand).not.toHaveAttribute('aria-disabled', 'true');
    await expand.click();
    await expect.poll(async () => (await shell925(page)).folded).toBe(false);
    expect((await shell925(page)).innerDisplay).not.toBe('none');
    expect((await shell925(page)).innerInert, 'the open chat is not inert').toBe(false);
  });

  test(`#925 not enough room: at 900 with the menu pinned the chat folds by itself and the strip says why; unpinning restores it with no click; 1000 to 1400 are open (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    const t = await tokens925(page);
    await setMenuPinned(page, true);
    await expect.poll(async () => (await shell925(page)).folded, { message: 'folded by the rule' }).toBe(true);
    let s = await shell925(page);
    expect(s.frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);
    expect(intersects(s.strip, s.frame) || intersects(s.divider, s.frame), 'nothing overlaps the Desk').toBe(false);
    const expand = page.getByRole('button', { name: 'Expand chat' });
    await expect(expand).toHaveAttribute('aria-disabled', 'true');
    await expect(expand).toHaveAttribute('title', 'Not enough room for the chat. Unpin the menu or make the window wider.');
    // aria-disabled is "disabled" to Playwright's click, so the click event is sent to the button directly.
    await expand.dispatchEvent('click');
    expect((await shell925(page)).folded, 'a click cannot open it with no room').toBe(true);
    await setMenuPinned(page, false);
    await expect.poll(async () => (await shell925(page)).folded, { message: 'unpinning restores the chat' }).toBe(false);

    // A window narrower than the two minimums, menu at rest.
    await page.setViewportSize({ width: 700, height: 900 });
    await expect.poll(async () => (await shell925(page)).folded).toBe(true);
    await expect(expand).toHaveAttribute('aria-disabled', 'true');
    s = await shell925(page);
    expect(s.frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);

    for (const width of [1000, 1200, 1400]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(async () => (await shell925(page)).folded, { message: `${width}: open` }).toBe(false);
      s = await shell925(page);
      expect(s.frame!.width, `${width}: the Desk keeps its minimum`).toBeGreaterThanOrEqual(t.deskMin - EPS925);
    }
  });
}

test('#925 never over the Desk: at 800 and at 700 wide the chat and the frame do not intersect and the chat is never position: fixed', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
  for (const width of [800, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await frames2(page);
    const s = await shell925(page);
    expect(s.chatPosition, `${width}: in flow`).not.toBe('fixed');
    expect(intersects(s.chat, s.frame), `${width}: the chat and the frame do not intersect`).toBe(false);
    expect(intersects(s.strip, s.frame), `${width}: the strip and the frame do not intersect`).toBe(false);
  }
});

test('#925 a pinned menu pushes the chat by the rail\'s growth, and the Desk keeps its minimum', async ({ page }) => {
  await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
  const before = await shell925(page);
  const restRail = (await tokens925(page)).rail;
  await setMenuPinned(page, true);
  await expect(page.locator('.app')).toHaveClass(/menu-pinned/);
  const t = await tokens925(page);
  const grow = t.rail - restRail;
  expect(grow, 'the rail grows when pinned').toBeGreaterThan(0);
  await expect.poll(async () => Math.round((await shell925(page)).chat!.left - before.chat!.left), { message: 'the chat moves by the growth' }).toBe(Math.round(grow));
  const s = await shell925(page);
  expect(s.frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);
  expect(s.rail!.right).toBeLessThanOrEqual(s.chat!.left + EPS925);
  await setMenuPinned(page, false);
});

test('#925 the swap flips everything from one property: the Desk, the divider, then the chat; the strip on the right with its chevron mirrored; dragging left grows the chat; "Moved to Trash" stays in the Desk', async ({ page }) => {
  await openDeskNote(page, { width: 1200, height: 900 }, { chatWidth: 420 });
  const chevron = () => page.locator('.chat-expand-btn svg').evaluate((el) => getComputedStyle(el).transform);
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded).toBe(true);
  const leftChevron = await chevron();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await setChatSide(page, 'right');
  await expect.poll(async () => (await shell925(page)).folded).toBe(false);
  let s = await shell925(page);
  const t = await tokens925(page);
  expect(s.frame!.right, 'the Desk is left of the divider').toBeLessThanOrEqual(s.divider!.left + EPS925);
  expect(s.divider!.right, 'the divider is left of the chat').toBeLessThanOrEqual(s.chat!.left + EPS925);
  expect(Math.abs(s.chat!.right - 1200), 'the chat is at the window\'s right edge').toBeLessThanOrEqual(EPS925);
  expect(s.rail!.right, 'the menu stays at the far left').toBeLessThanOrEqual(s.frame!.left + EPS925);
  expect(s.chatBorders!.left, 'no border on the Desk side').toBe(0);
  expect(s.frame!.width).toBeGreaterThanOrEqual(t.deskMin - EPS925);
  // Dragging left grows the chat.
  const y = await pointerOnDivider(page);
  await page.mouse.move(s.divider!.left + s.divider!.width / 2 - 50, y, { steps: 5 });
  await page.mouse.up();
  const grown = await shell925(page);
  expect(Math.round(grown.chat!.width - s.chat!.width), 'dragging left grows the chat').toBe(50);
  // The strip on the right, its chevron mirrored.
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded).toBe(true);
  s = await shell925(page);
  expect(s.strip!.left, 'the strip is right of the Desk').toBeGreaterThanOrEqual(s.frame!.right - EPS925);
  const rightChevron = await chevron();
  console.log(`#925 chevron: left ${leftChevron}, right ${rightChevron}`);
  expect(leftChevron).toBe('none');
  expect(rightChevron, 'mirrored').toBe('matrix(-1, 0, 0, 1, 0, 0)');
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded).toBe(false);
  // "Moved to Trash" stays inside the Desk and off the chat.
  await page.evaluate(async (id) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const ev = await load('/src/lib/refreshEvent.ts');
    ev.dispatchDataChanged(id, ev.ENTITY_NOTE, ev.REASON_DELETED);
  }, DESK_NOTE_ID);
  const notice = page.locator('.desk-notice');
  await expect(notice).toBeVisible();
  await notice.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
  const n = (await notice.boundingBox())!;
  s = await shell925(page);
  expect(n.x).toBeGreaterThanOrEqual(s.frame!.left - EPS925);
  expect(n.x + n.width).toBeLessThanOrEqual(s.frame!.right + EPS925);
  expect(intersects({ left: n.x, right: n.x + n.width, top: n.y, bottom: n.y + n.height, width: n.width, height: n.height }, s.chat)).toBe(false);
});

test('#925 order and keyboard: the chat\'s first Tab stop comes before the Desk\'s and is left of it; the divider is a keyboard window splitter; Cmd+\\ still folds', async ({ page }) => {
  await openDeskNote(page, { width: 1200, height: 800 }, { chatWidth: 420 });
  const order = await page.evaluate(() => {
    const sel = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';
    const first = (root: Element) => Array.from(root.querySelectorAll<HTMLElement>(sel)).find((el) => el.getBoundingClientRect().width > 0 && !el.closest('[inert]')) ?? null;
    const c = first(document.querySelector('.app > .chat-panel')!);
    const d = first(document.querySelector('[data-testid="desk-frame"]')!);
    return {
      domBefore: !!c && !!d && !!(c.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING),
      leftOf: !!c && !!d && c.getBoundingClientRect().left < d.getBoundingClientRect().left,
    };
  });
  expect(order.domBefore, 'the chat\'s first stop precedes the Desk\'s in the DOM').toBe(true);
  expect(order.leftOf, 'and is left of it on screen').toBe(true);

  const t = await tokens925(page);
  const divider = page.locator('.app > .chat-resize-handle');
  await expect(divider).toHaveAttribute('role', 'separator');
  await expect(divider).toHaveAttribute('tabindex', '0');
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  await expect(divider).toHaveAttribute('aria-valuenow', '420');
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await shell925(page)).chat!.width).toBe(420 + t.step);
  await expect(divider).toHaveAttribute('aria-valuenow', String(420 + t.step));
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await shell925(page)).chat!.width).toBe(420);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await shell925(page)).folded).toBe(true);
  await expect(divider).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await shell925(page)).folded).toBe(false);
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded, { message: 'Cmd+\\ folds' }).toBe(true);
});

test('#925 #1108 a divider key that changes nothing never rewrites the saved width: a saved 600 clamped at 900 stays 600 after ArrowRight', async ({ page }) => {
  await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 600 });
  const divider = page.locator('.app > .chat-resize-handle');
  const before = await shell925(page);
  expect(before.chat!.width, 'clamped below 600').toBeLessThan(600);
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  await frames2(page);
  const after = await shell925(page);
  expect(after.chat!.width, 'nothing to grow into').toBe(before.chat!.width);
  expect(after.saved, 'the saved 600 is kept').toBe('600');
  // A key that does change the width saves the new width.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await shell925(page)).chat!.width).toBe(before.chat!.width - (await tokens925(page)).step);
  expect((await shell925(page)).saved).toBe(String(before.chat!.width - (await tokens925(page)).step));
});

test('#925 with no room the divider keys behave like the strip: they cannot open the chat, the intent is unchanged, and the chat comes back by itself when there is room', async ({ page }) => {
  await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
  await setMenuPinned(page, true);
  await expect.poll(async () => (await shell925(page)).folded).toBe(true);
  const intent = () => page.evaluate(async () => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    let v: unknown; app.chatSidebarOpen.subscribe((x: unknown) => (v = x))();
    return v;
  });
  expect(await intent(), 'the intent is still open: the room folded it').toBe(true);
  const divider = page.locator('.app > .chat-resize-handle');
  await expect(divider).toHaveAttribute('title', 'Not enough room for the chat. Unpin the menu or make the window wider.');
  await divider.focus();
  for (const key of ['Enter', 'ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(key);
    await frames2(page);
    expect((await shell925(page)).folded, `${key}: still folded`).toBe(true);
    expect(await intent(), `${key}: the intent is unchanged, as with the strip`).toBe(true);
  }
  await setMenuPinned(page, false);
  await expect.poll(async () => (await shell925(page)).folded, { message: 'room again: the chat is back with no click' }).toBe(false);
});

test('#925 a fold keeps the draft, the scroll position, and the open session', async ({ page }) => {
  await openDeskNote(page, { width: 1200, height: 800 }, { chatWidth: 420 });
  const ta = page.locator('.app > .chat-panel textarea.message-input');
  await ta.fill('A draft that must survive a fold');
  const before = await page.evaluate(async () => {
    const area = document.querySelector('.app > .chat-panel .messages-area') as HTMLElement;
    // Content tall enough to scroll, then a place in the middle of it.
    const tall = document.createElement('div');
    tall.style.cssText = `flex: none; height: ${area.clientHeight * 3}px`;
    area.appendChild(tall);
    area.scrollTop = area.clientHeight;
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    let thread: unknown; app.activeChatThreadId.subscribe((v: unknown) => (thread = v))();
    (window as any).__ta = document.querySelector('.app > .chat-panel textarea.message-input');
    return { scroll: area.scrollTop, thread };
  });
  expect(before.scroll).toBeGreaterThan(0);
  // The chat may still be settling its own scroll (it keeps to the end as messages arrive): read the
  // place once it holds across two frames, and fold from there.
  const area = page.locator('.app > .chat-panel .messages-area');
  await expect.poll(async () => {
    const a = await area.evaluate((el) => el.scrollTop);
    await frames2(page);
    return a > 0 && a === (await area.evaluate((el) => el.scrollTop));
  }, { message: 'the scroll position holds' }).toBe(true);
  before.scroll = await area.evaluate((el) => el.scrollTop);
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded).toBe(true);
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect.poll(async () => (await shell925(page)).folded).toBe(false);
  const after = await page.evaluate(async () => {
    const area = document.querySelector('.app > .chat-panel .messages-area') as HTMLElement;
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    let thread: unknown; app.activeChatThreadId.subscribe((v: unknown) => (thread = v))();
    const ta = document.querySelector('.app > .chat-panel textarea.message-input');
    return { scroll: area.scrollTop, thread, same: ta === (window as any).__ta };
  });
  await expect(ta).toHaveValue('A draft that must survive a fold');
  expect(after.same, 'the same composer, never remounted').toBe(true);
  expect(after.scroll, 'the scroll position').toBe(before.scroll);
  expect(after.thread, 'the open session').toBe(before.thread);
});

test('#925 the frame does not shift: across board, note, board, and while the divider is dragged only its width changes, its left edge one frame gap from the divider', async ({ page }) => {
  await openDeskPages(page, 1200, 800);
  const t = await tokens925(page);
  const check = (s: Shell925, ref: Shell925, label: string) => {
    expect(Math.abs(s.frame!.top - ref.frame!.top), `${label}: top`).toBeLessThanOrEqual(EPS925);
    expect(Math.abs(s.frame!.bottom - ref.frame!.bottom), `${label}: bottom`).toBeLessThanOrEqual(EPS925);
    expect(Math.abs(s.frame!.right - ref.frame!.right), `${label}: right`).toBeLessThanOrEqual(EPS925);
    expect(Math.abs(s.frame!.left - (s.divider!.right + t.gap)), `${label}: left is the divider plus the gap`).toBeLessThanOrEqual(EPS925);
  };
  const ref = await shell925(page);
  check(ref, ref, 'board');
  await goToDeskPage(page, 'note');
  await deskPageUp(page, 'note');
  check(await shell925(page), ref, 'note');
  await goToDeskPage(page, 'board');
  await deskPageUp(page, 'board');
  check(await shell925(page), ref, 'board again');
  const y = await pointerOnDivider(page);
  for (const dx of [-40, 60]) {
    await page.mouse.move(ref.divider!.left + ref.divider!.width / 2 + dx, y);
    const s = await shell925(page);
    check(s, ref, `drag ${dx}`);
    expect(Math.round(ref.frame!.width - s.frame!.width), `drag ${dx}: only the width changes`).toBe(dx);
  }
  await page.mouse.up();
});

test('#925 Home keeps the chat centered with no divider, no strip, and no frame; Settings has no chat, no divider, and no strip', async ({ page }) => {
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.locator('.app > .chat-panel.home-view')).toBeVisible();
  let s = await shell925(page);
  expect(s.dividers).toBe(0);
  expect(s.strip).toBeNull();
  expect(s.folded).toBe(false);
  await expect(page.locator('[data-testid="desk-frame"]')).toBeHidden();
  const centred = await page.locator('.app > .chat-panel .chat-sidebar').evaluate((el) => {
    // Centered in the room it has: from anything docked before it (nothing since #927) to the panel's right edge.
    const b = el.getBoundingClientRect();
    const p = (el.parentElement as HTMLElement).getBoundingClientRect();
    const prev = el.previousElementSibling ? el.previousElementSibling.getBoundingClientRect().right : p.left;
    return Math.abs((b.left - prev) - (p.right - b.right));
  });
  expect(centred, 'Home\'s chat is centered').toBeLessThanOrEqual(1);
  await page.evaluate(async () => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({ view: 'settings', data: {}, context: {} });
  });
  await expect(page.locator('.app > .chat-panel')).toHaveCount(0);
  s = await shell925(page);
  expect(s.dividers).toBe(0);
  expect(s.strip).toBeNull();
});

/**
 * #925 Piece B (part of #799, fixes #1155): the Desk's opening and closing motion, and the chat's
 * glide between Home and the Desk. Real engine. No timers and no fixed waits: a navigation is made
 * through the app's own store, every running animation on the frame, the body, and the chat is held
 * with the Web Animations API at an exact time (pause, then `currentTime`), and every read is then
 * exact. To finish, each is `finish()`ed and the page's own state (`data-desk`, `data-desk-glide`,
 * the Desk's computed `display`) is polled. Durations are compared to `getComputedTiming()`, never
 * to a typed number; tokens are read from the page.
 */
type Where925 = 'home' | 'board' | 'settings';

/** Navigates through the store, lets Svelte flush (microtasks only), and holds every motion at time 0 when asked. */
async function go925(page: Pg, where: Where925, opts: { hold?: boolean } = {}) {
  return page.evaluate(async ({ where, pid, hold }) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    if (where === 'home') canvas.canvasState.set({ view: 'home', data: {}, context: {} });
    else if (where === 'settings') canvas.canvasState.set({ view: 'settings', data: {}, context: {} });
    else canvas.canvasState.set({ view: 'kanban', data: {}, context: { projectId: pid, projectName: 'Website Redesign' } });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const motion = () => document.getAnimations().filter((a) => {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      return !!t && (t.matches('.desk-frame') || t.matches('.app > .chat-panel') || t.matches('[data-testid="desk-frame-body"]'));
    });
    if (hold) for (const a of motion()) { a.pause(); a.currentTime = 0; }
    return motion().length;
  }, { where, pid: BOARD_PROJECT_ID, hold: !!opts.hold });
}

/** Sets every held motion to `frac` of its own end (delay included); `only` limits it to one animation name or transition property. */
async function seek925(page: Pg, frac: number, only?: string) {
  await page.evaluate(({ frac, only }) => {
    for (const a of document.getAnimations()) {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      if (!t || !(t.matches('.desk-frame') || t.matches('.app > .chat-panel') || t.matches('[data-testid="desk-frame-body"]'))) continue;
      const name = (a as any).animationName ?? (a as any).transitionProperty;
      if (only && name !== only) continue;
      a.currentTime = frac * (a.effect!.getComputedTiming().endTime as number);
    }
  }, { frac, only });
}

/** Finishes every held motion and waits on the engine's own `finished` promises. */
async function release925(page: Pg) {
  await page.evaluate(async () => {
    const mine = document.getAnimations().filter((a) => {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      return !!t && (t.matches('.desk-frame') || t.matches('.app > .chat-panel') || t.matches('[data-testid="desk-frame-body"]'));
    });
    for (const a of mine) { try { a.finish(); } catch { /* an animation with no end */ } }
    await Promise.all(mine.map((a) => a.finished.catch(() => undefined)));
  });
}

/** What the chat is doing at this moment, for a message that must decide between two readings of an engine (#925 B5). */
async function chatMotion925(page: Pg) {
  return page.evaluate(() => {
    const chat = document.querySelector('.app > .chat-panel') as HTMLElement;
    const anims = chat.getAnimations().map((a) => {
      const t = a.effect!.getComputedTiming();
      return { name: (a as any).animationName ?? (a as any).transitionProperty, kind: a.constructor.name, playState: a.playState, currentTime: a.currentTime as number | null, duration: t.duration as number };
    });
    return { anims, boxWidth: chat.getBoundingClientRect().width, inlineWidth: chat.style.width, glide: (document.querySelector('.app') as HTMLElement).dataset.deskGlide ?? null };
  });
}

type Snap925 = Awaited<ReturnType<typeof snap925>>;
async function snap925(page: Pg) {
  return page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const app = document.querySelector('.app') as HTMLElement;
    const root = getComputedStyle(document.documentElement);
    const tok = (n: string) => root.getPropertyValue(n).trim();
    const ms = (n: string) => parseFloat(tok(n)) * 1000;
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement | null;
    const main = document.querySelector('.main-content') as HTMLElement | null;
    const chat = document.querySelector('.app > .chat-panel') as HTMLElement | null;
    const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement | null;
    const fcs = frame ? getComputedStyle(frame) : null;
    const anims = (el: Element | null) => (el ? el.getAnimations() : []).map((a) => {
      const t = a.effect!.getComputedTiming();
      return { name: (a as any).animationName ?? (a as any).transitionProperty, kind: a.constructor.name, duration: t.duration as number, delay: t.delay as number, state: a.playState };
    });
    const matrix = fcs?.transform ?? 'none';
    return {
      side: app.dataset.chatSide ?? null,
      desk: app.dataset.desk ?? null,
      glide: app.dataset.deskGlide ?? null,
      appRect: rect(app),
      rail: rect(document.querySelector('.app > .sidebar-rail-spacer')),
      chat: rect(chat),
      chatHome: !!chat?.classList.contains('home-view'),
      chatAnims: anims(chat),
      main: rect(main),
      mainDisplay: main ? getComputedStyle(main).display : null,
      mainInert: main?.hasAttribute('inert') ?? false,
      frame: rect(frame),
      frameClass: frame?.className ?? '',
      frameAnims: anims(frame),
      frameTx: matrix === 'none' ? 0 : parseFloat(matrix.replace(/^matrix\(/, '').split(',')[4]),
      frameCss: fcs ? { transform: fcs.transform, opacity: fcs.opacity, filter: fcs.filter, willChange: fcs.willChange, isolation: fcs.isolation, zIndex: fcs.zIndex, boxShadow: fcs.boxShadow } : null,
      bodyAnims: anims(body),
      bodyClass: body?.className ?? '',
      bodyText: (body?.textContent ?? '').trim(),
      board: document.querySelectorAll('[data-testid="kanban-board"]').length,
      dir: parseFloat(fcs?.getPropertyValue('--desk-motion-dir') ?? 'NaN'),
      tok: {
        distance: parseFloat(tok('--desk-motion-distance')), inMs: ms('--desk-motion-in'), outMs: ms('--desk-motion-out'),
        fadeMs: ms('--desk-fade-in'), bloomMs: ms('--desk-bloom-in'), arriveMs: ms('--desk-arrive-in'), shadow: tok('--desk-frame-shadow'),
        ringPeak: tok('--desk-bloom-ring-peak'), glowPeak: tok('--desk-bloom-glow-peak'), drop: tok('--desk-frame-drop'),
        rail: parseFloat(getComputedStyle(app).getPropertyValue('--sidebar-rail-width')),
      },
    };
  });
}

/** Everything has settled: the page's own phase says so, with no frame, body, or chat motion left. */
async function settled925(page: Pg, desk: 'open' | 'closed') {
  await expect(page.locator('.app')).toHaveAttribute('data-desk', desk);
  if (desk === 'closed') await expect(page.locator('.main-content')).toBeHidden();
  await expect.poll(async () => { const s = await snap925(page); return s.frameAnims.length + s.chatAnims.length + s.bodyAnims.length; }).toBe(0);
  await expect(page.locator('.app')).not.toHaveAttribute('data-desk-glide', /.+/);
}

/** A board on the Desk with the chat on `side`, then Home, settled: the start of a Home to a project run. */
async function startAtHome925(page: Pg, side: Side925, size = { width: 1200, height: 800 }) {
  await openDeskPages(page, size.width, size.height);
  await setChatSide(page, side);
  await frames2(page);
  await go925(page, 'home');
  await settled925(page, 'closed');
}

/**
 * A box-shadow, token text or computed, as its layers: each layer's colour alpha and its lengths in order.
 * A token reads `0 0 28px rgba(...)` and a computed layer `rgba(...) 0px 0px 28px 0px`; both give [0, 0, 28]
 * (a computed layer carries one more length, the spread), so a token's lengths are compared as a prefix.
 */
function shadowLayers925(shadow: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < shadow.length; i++) {
    if (shadow[i] === '(') depth++;
    else if (shadow[i] === ')') depth--;
    else if (shadow[i] === ',' && depth === 0) { parts.push(shadow.slice(start, i)); start = i + 1; }
  }
  parts.push(shadow.slice(start));
  return parts.map((part) => {
    const color = /rgba?\(([^)]+)\)/.exec(part)?.[1].split(',').map((n) => parseFloat(n)) ?? [];
    const lengths = (part.replace(/rgba?\([^)]*\)/, '').match(/-?[\d.]+/g) ?? []).map(Number);
    return { alpha: color.length === 4 ? color[3] : 1, lengths };
  });
}

/** Sets every frame animation (not the chat's) to `ms` milliseconds, and reports each one's phase by name. */
async function seekFrameMs925(page: Pg, ms: number) {
  return page.evaluate((ms) => {
    const out: Record<string, string> = {};
    for (const a of document.getAnimations()) {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      if (!t || !t.matches('.desk-frame')) continue;
      a.currentTime = ms;
      // No fill mode: an animation past its end has no progress. (`phase` is not in every engine's computed timing.)
      const timing = a.effect!.getComputedTiming();
      out[(a as any).animationName] = timing.progress !== null ? 'active' : ms >= (timing.endTime as number) ? 'after' : 'before';
    }
    return out;
  }, ms);
}

/** Finishes the named frame animations and the chat's glide, and leaves the rest held (`finish()` of the API, no wait). */
async function finishSomeMotion925(page: Pg, frameNames: string[]) {
  await page.evaluate(async (frameNames) => {
    const mine = document.getAnimations().filter((a) => {
      const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
      if (!t) return false;
      if (t.matches('.app > .chat-panel')) return true;
      return t.matches('.desk-frame') && frameNames.includes((a as any).animationName);
    });
    for (const a of mine) { try { a.finish(); } catch { /* an animation with no end */ } }
    await Promise.all(mine.map((a) => a.finished.catch(() => undefined)));
  }, frameNames);
}

for (const side of SIDES) {
  test(`#925 B1 opening (chat ${side}): held at the start, the bloom's peak, and the end, the frame, the chat, and the bloom are the tokens' and the settled layout passes Piece A's checks`, async ({ page }) => {
    await startAtHome925(page, side);
    // The reference: the same navigation with reduced motion, which has no motion at all.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await go925(page, 'board');
    await settled925(page, 'open');
    const reference = await snap925(page);
    await go925(page, 'home');
    await settled925(page, 'closed');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const held = await go925(page, 'board', { hold: true });
    expect(held, 'the frame and the chat both have motion to hold').toBeGreaterThanOrEqual(3);
    const t0 = await snap925(page);
    const names = t0.frameAnims.map((a) => a.name).sort();
    expect(names, 'the frame plays the fade, the slide, and the bloom').toEqual(['desk-bloom', 'desk-fade', 'desk-slide']);
    const slide = t0.frameAnims.find((a) => a.name === 'desk-slide')!;
    const fade = t0.frameAnims.find((a) => a.name === 'desk-fade')!;
    const bloom = t0.frameAnims.find((a) => a.name === 'desk-bloom')!;
    const timing = `slide ${slide.duration}, fade ${fade.duration}, bloom ${bloom.duration} ms`;
    expect(slide.duration, `the slide lasts --desk-motion-in (${timing})`).toBe(t0.tok.inMs);
    expect(fade.duration, `the fade lasts --desk-fade-in (${timing})`).toBe(t0.tok.fadeMs);
    expect(bloom.duration, `the bloom lasts --desk-bloom-in (${timing})`).toBe(t0.tok.bloomMs);
    expect(slide.duration, `the slide is quicker than the fade (${timing})`).toBeLessThan(fade.duration);
    expect(fade.duration, `the fade is quicker than the bloom (${timing})`).toBeLessThan(bloom.duration);
    expect([slide.delay, fade.delay, bloom.delay], 'no animation waits').toEqual([0, 0, 0]);
    expect(t0.desk).toBe('opening');
    expect(t0.frameCss!.opacity, 'faded out at the start').toBe('0');
    expect(t0.dir, 'the side sets the direction').toBe(side === 'left' ? 1 : -1);
    expect(Math.sign(t0.frameTx), 'it starts toward the chat\'s side').toBe(t0.dir);
    expect(t0.frameTx, 'slid out by the token distance toward the side').toBeCloseTo(t0.dir * t0.tok.distance, 1);
    expect(t0.mainDisplay, 'the Desk is shown').not.toBe('none');
    expect(t0.chatAnims.map((a) => a.name), 'the chat glides its width').toContain('width');
    expect(t0.chatAnims.find((a) => a.name === 'width')!.duration, 'the glide lasts --desk-motion-in').toBe(t0.tok.inMs);
    expect(t0.chat!.width, 'the chat starts at the Home width').toBeCloseTo(t0.appRect!.width - t0.tok.rail, 0);
    // The Desk keeps its final box (B14), so on either side the chat starts at the window's edge it will sit on.
    if (side === 'left') expect(t0.chat!.left, 'its left edge is the rail\'s right edge').toBeCloseTo(t0.rail!.right, 0);
    else expect(t0.chat!.right, 'its right edge is the window\'s right edge').toBeCloseTo(t0.appRect!.right, 0);
    expect(t0.frameCss!.boxShadow, 'the bloom starts with no glow, so it is not the frame token yet').not.toBe(t0.tok.shadow);
    const start = shadowLayers925(t0.frameCss!.boxShadow);
    expect(start.map((l) => l.alpha), `at 0 the ring and the glow are clear, the drop shadow is not: ${t0.frameCss!.boxShadow}`).toEqual([0, shadowLayers925(t0.tok.drop)[0].alpha, 0]);

    // The order the three end in: the slide, then the fade, then the bloom (every frame animation set to the same moment).
    const afterSlide = await seekFrameMs925(page, t0.tok.inMs);
    const slideDone = await snap925(page);
    expect(afterSlide, `at ${t0.tok.inMs} ms only the slide is over: ${JSON.stringify(afterSlide)}`).toEqual({ 'desk-slide': 'after', 'desk-fade': 'active', 'desk-bloom': 'active' });
    expect(slideDone.frameCss!.transform, 'the slide is over').toBe('none');
    expect(parseFloat(slideDone.frameCss!.opacity), `the fade is not: opacity ${slideDone.frameCss!.opacity}`).toBeLessThan(1);
    expect(parseFloat(slideDone.frameCss!.opacity), `and has started: opacity ${slideDone.frameCss!.opacity}`).toBeGreaterThan(0);
    const afterFade = await seekFrameMs925(page, t0.tok.fadeMs);
    const fadeDone = await snap925(page);
    expect(afterFade, `at ${t0.tok.fadeMs} ms the fade is over, the bloom is not: ${JSON.stringify(afterFade)}`).toEqual({ 'desk-fade': 'after', 'desk-bloom': 'active' });
    expect(fadeDone.frameAnims.map((a) => a.name), 'the slide ended first and is gone; the bloom is the last one running').toEqual(['desk-bloom']);
    expect(fadeDone.frameCss!.opacity, 'the fade is over').toBe('1');
    expect(fadeDone.frameCss!.boxShadow, 'the bloom is still on').not.toBe(t0.tok.shadow);

    // The peak of the bloom (30% of its length): the ring and the glow are the peak tokens' values, read from the page.
    await seek925(page, 0.3, 'desk-bloom');
    const mid = await snap925(page);
    const peak = shadowLayers925(mid.frameCss!.boxShadow);
    const ring = shadowLayers925(mid.tok.ringPeak)[0];
    const glow = shadowLayers925(mid.tok.glowPeak)[0];
    const drop = shadowLayers925(mid.tok.drop)[0];
    const at = `at the peak the box-shadow is ${mid.frameCss!.boxShadow}`;
    expect(peak.length, `three layers: ring, drop shadow, glow; ${at}`).toBe(3);
    expect(peak[0].alpha, `ring alpha is the peak token's; ${at}`).toBeCloseTo(ring.alpha, 2);
    expect(peak[0].lengths.slice(0, ring.lengths.length), `ring size is the peak token's; ${at}`).toEqual(ring.lengths);
    expect(peak[1].alpha, `the drop shadow is steady; ${at}`).toBeCloseTo(drop.alpha, 2);
    expect(peak[1].lengths.slice(0, drop.lengths.length), `the drop shadow is steady; ${at}`).toEqual(drop.lengths);
    expect(peak[2].alpha, `glow alpha is the peak token's; ${at}`).toBeCloseTo(glow.alpha, 2);
    expect(peak[2].lengths.slice(0, glow.lengths.length), `glow blur is the peak token's (it is the last layer); ${at}`).toEqual(glow.lengths);
    expect(mid.frameCss!.transform, 'the slide is over').toBe('none');
    expect(mid.frameCss!.opacity, 'the fade is over').toBe('1');

    // The end, held: the layout is the settled one.
    await seek925(page, 1);
    const end = await snap925(page);
    expect(end.frameCss!.boxShadow, 'the bloom is back to the frame token').toBe(reference.frameCss!.boxShadow);
    expect(end.frameCss!.transform).toBe('none');
    expect(end.frameCss!.opacity).toBe('1');
    for (const k of ['left', 'right', 'top', 'bottom'] as const) {
      expect(Math.abs(end.frame![k] - reference.frame![k]), `frame ${k}: the same as a run with reduced motion`).toBeLessThanOrEqual(EPS925);
      expect(Math.abs(end.chat![k] - reference.chat![k]), `chat ${k}: the layout rule's own`).toBeLessThanOrEqual(EPS925);
    }
    await release925(page);
    await settled925(page, 'open');
    expect(await page.evaluate(() => {
      const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
      return body.scrollWidth <= body.clientWidth;
    }), 'nothing scrolls sideways').toBe(true);
    expect(gearHeaderProblems(await headerBoxes(page)), 'the band: nothing overlapped or clipped').toEqual([]);
    const settledFrame = (await snap925(page)).frame!;
    expect(Math.abs(settledFrame.width - reference.frame!.width)).toBeLessThanOrEqual(EPS925);
  });

  test(`#925 B2 closing (chat ${side}): held at the start the Desk is shown, inert, and empty; after it ends the Desk is hidden, no inert is left, and the Home chat is where it was`, async ({ page }) => {
    await startAtHome925(page, side);
    const before = await snap925(page);
    await go925(page, 'board');
    await settled925(page, 'open');
    await go925(page, 'home', { hold: true });
    const t0 = await snap925(page);
    expect(t0.desk).toBe('leaving');
    expect(t0.frameAnims.map((a) => a.name), 'the frame leaves').toEqual(['desk-leave']);
    expect(t0.frameAnims[0].duration, 'it leaves in --desk-motion-out').toBe(t0.tok.outMs);
    expect(t0.mainDisplay, 'the Desk is shown while it leaves').not.toBe('none');
    expect(t0.mainInert, 'and it is inert').toBe(true);
    expect(t0.board, 'the frame holds no page content').toBe(0);
    expect(t0.bodyText, 'the frame is empty').toBe('');
    expect(t0.chatHome, 'the chat is the Home chat').toBe(true);
    expect(t0.chatAnims.map((a) => a.name), 'the chat glides back').toContain('width');
    expect(t0.chatAnims.find((a) => a.name === 'width')!.duration, 'in --desk-motion-out').toBe(t0.tok.outMs);
    await release925(page);
    await settled925(page, 'closed');
    const after = await snap925(page);
    expect(after.mainDisplay).toBe('none');
    expect(after.mainInert, 'no inert is left').toBe(false);
    for (const k of ['left', 'right', 'top', 'bottom'] as const) {
      expect(Math.abs(after.chat![k] - before.chat![k]), `the Home chat's ${k}: a round trip restores it`).toBeLessThanOrEqual(EPS925);
    }
  });

  test(`#925 B3 reduced motion (chat ${side}): no animation and no transition at any moment, the Desk is shown and hidden at once, and the layout is final in the first read`, async ({ page }) => {
    await startAtHome925(page, side);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => {
      const w = window as any;
      w.__ran = 0;
      // Only the Desk's own motion: the frame's and the body's animations, and the chat's width.
      const mine = (t: Element) => t.matches('.desk-frame') || t.matches('[data-testid="desk-frame-body"]') || t.matches('.app > .chat-panel');
      document.addEventListener('animationstart', (e) => { if (mine(e.target as Element)) w.__ran++; }, true);
      for (const type of ['transitionrun', 'transitionstart']) {
        document.addEventListener(type, (e) => { if (mine(e.target as Element) && (e as TransitionEvent).propertyName === 'width') w.__ran++; }, true);
      }
    });
    await go925(page, 'board');
    const opened = await snap925(page);
    expect(opened.frameAnims.length + opened.chatAnims.length + opened.bodyAnims.length, 'nothing runs').toBe(0);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => ['desk-fade', 'desk-slide', 'desk-bloom'].includes((a as any).animationName)).map((a) => (a as any).animationName)), 'no fade, slide, or bloom exists').toEqual([]);
    expect(opened.mainDisplay, 'the Desk is shown at once').not.toBe('none');
    const layout = await shell925(page);
    expect(layout.chat!.width, 'the chat width is final in the first read').toBeLessThan(opened.appRect!.width - opened.tok.rail - 1);
    await settled925(page, 'open');
    expect((await shell925(page)).chat!.width, 'it did not move after').toBe(layout.chat!.width);
    await go925(page, 'home');
    const closed = await snap925(page);
    expect(closed.frameAnims.length + closed.chatAnims.length).toBe(0);
    await settled925(page, 'closed');
    expect(await page.evaluate(() => (window as any).__ran), 'no animation or transition ever started').toBe(0);
  });

  test(`#925 B4 reversal (chat ${side}): a Home click mid-opening leaves, a project click mid-leaving opens, never stuck hidden, never stuck visible, never inert when open; ten fast clicks end as the last click says`, async ({ page }) => {
    await startAtHome925(page, side);
    // Project, held at 40 percent, then Home.
    await go925(page, 'board', { hold: true });
    await seek925(page, 0.4);
    await go925(page, 'home', { hold: true });
    let s = await snap925(page);
    expect(s.desk).toBe('leaving');
    expect(s.frameClass).toContain('desk-leaving');
    expect(s.frameClass).not.toContain('desk-opening');
    expect(s.mainDisplay, 'the Desk is not hidden').not.toBe('none');
    await release925(page);
    await settled925(page, 'closed');
    // Home, project, hold, Home, hold, project, finish.
    await go925(page, 'board', { hold: true });
    await seek925(page, 0.4);
    await go925(page, 'home', { hold: true });
    await seek925(page, 0.5);
    await go925(page, 'board', { hold: true });
    s = await snap925(page);
    expect(s.desk).toBe('opening');
    await release925(page);
    await settled925(page, 'open');
    s = await snap925(page);
    expect(s.mainDisplay).not.toBe('none');
    expect(s.mainInert, 'not inert when open').toBe(false);
    expect(s.frameAnims.length, 'the frame has no animation').toBe(0);
    // A project, Home, project, the same way, from open.
    await go925(page, 'home', { hold: true });
    await seek925(page, 0.5);
    await go925(page, 'board', { hold: true });
    await release925(page);
    await settled925(page, 'open');
    expect((await snap925(page)).mainInert).toBe(false);
    // Ten clicks with no wait between them, each a separate round trip into the page, in each direction.
    for (let i = 0; i < 10; i++) await go925(page, i % 2 === 0 ? 'home' : 'board');
    await settled925(page, 'open');
    s = await snap925(page);
    expect(s.mainDisplay).not.toBe('none');
    expect(s.mainInert).toBe(false);
    for (let i = 0; i < 9; i++) await go925(page, i % 2 === 0 ? 'home' : 'board');
    await go925(page, 'home');
    await settled925(page, 'closed');
    expect((await snap925(page)).mainInert).toBe(false);
  });

  test(`#925 B5 no glide outside the opening and the closing (chat ${side}): a pinned menu, a window resize, a divider drag, and a divider key move the chat at once; a divider press during a held opening ends the glide`, async ({ page }) => {
    await startAtHome925(page, side);
    await go925(page, 'board');
    await settled925(page, 'open');
    await page.evaluate(() => {
      const w = window as any;
      w.__glides = 0;
      for (const type of ['transitionrun', 'transitionstart']) {
        document.addEventListener(type, (e) => {
          const t = e as TransitionEvent;
          if ((t.target as Element).matches('.app > .chat-panel') && t.propertyName === 'width') w.__glides++;
        }, true);
      }
    });
    const noGlide = async (label: string) => {
      await frames2(page);
      expect(await page.evaluate(() => (window as any).__glides), `${label}: no width transition ran`).toBe(0);
      expect((await snap925(page)).chatAnims, `${label}: the chat has no running animation`).toEqual([]);
      await expect(page.locator('.app')).not.toHaveAttribute('data-desk-glide', /.+/);
    };
    await setMenuPinned(page, true);
    await noGlide('a pinned menu');
    await setMenuPinned(page, false);
    const rail = (await tokens925(page)).rail;
    await expect.poll(async () => (await shell925(page)).rail!.width, { message: 'the rail is back at its width' }).toBeCloseTo(rail, 0);
    await page.setViewportSize({ width: 1000, height: 800 });
    await noGlide('a window resize');
    await page.setViewportSize({ width: 1200, height: 800 });
    await frames2(page);
    const y = await pointerOnDivider(page);
    const start = await shell925(page);
    await page.mouse.move(start.divider!.left + start.divider!.width / 2 + (side === 'left' ? 60 : -60), y);
    const dragged = await shell925(page);
    expect(Math.round(dragged.chat!.width - start.chat!.width), 'the drag moved the chat at once').toBe(60);
    await page.mouse.up();
    await noGlide('a divider drag');
    await page.locator('.app > .chat-resize-handle').focus();
    await page.keyboard.press(side === 'left' ? 'ArrowLeft' : 'ArrowRight');
    await noGlide('a divider key');
    const settledWidth = (await shell925(page)).chat!.width;
    // A press on the divider during a held opening clears the glide and the chat's transition stops.
    await go925(page, 'home');
    await settled925(page, 'closed');
    await go925(page, 'board', { hold: true });
    await seek925(page, 0.6);
    expect((await snap925(page)).glide, 'a glide is on').toBe('in');
    // What is on top at the divider's centre during the held opening, before any press. The stack is in the message and the log.
    const dividerTop = await page.evaluate(() => {
      const h = document.querySelector('.app > .chat-resize-handle')!.getBoundingClientRect();
      const x = h.left + h.width / 2;
      const y = h.top + h.height / 2;
      const stack = document.elementsFromPoint(x, y).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).trim().split(/\s+/).join('.')}`);
      const top = document.elementFromPoint(x, y);
      return { stack, top: top?.closest('.chat-resize-handle') ? 'divider' : top?.closest('.chat-panel') ? 'chat' : 'other' };
    });
    console.log(`[925 B5 ${side}] elementsFromPoint at the divider centre: ${JSON.stringify(dividerTop.stack)}`);
    expect(dividerTop.top, `the top of the stack at the divider's centre during the held opening (chat ${side}) is the ${side === 'left' ? 'divider' : 'chat'}; stack: ${JSON.stringify(dividerTop.stack)}`).toBe(side === 'left' ? 'divider' : 'chat');
    if (side === 'left') {
      const d = (await page.locator('.app > .chat-resize-handle').boundingBox())!;
      await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
      await page.mouse.down();
      await expect(page.locator('.app')).not.toHaveAttribute('data-desk-glide', /.+/);
      const afterDown = await chatMotion925(page);
      console.log(`[925 B5 ${side}] after the press: ${JSON.stringify(afterDown)}`);
      // The first step of the drag changes the width asked for, so the chat is where the drag says at once and no width transition is left.
      await page.mouse.move(d.x + d.width / 2 + 20, d.y + d.height / 2);
      const afterMove = await chatMotion925(page);
      console.log(`[925 B5 ${side}] after the first drag step: ${JSON.stringify(afterMove)}`);
      const report = `after the press ${JSON.stringify(afterDown)}; after the first step ${JSON.stringify(afterMove)}; expected width ${settledWidth + 20}`;
      // Soft: the width check below still runs and reports when this one fails.
      expect.soft(afterMove.anims.filter((a) => a.name === 'width'), `the chat's transition stopped: ${report}`).toEqual([]);
      expect(afterMove.boxWidth, `the chat is where the drag put it, at once (box ${afterMove.boxWidth}, inline ${afterMove.inlineWidth}, expected ${settledWidth + 20}): ${report}`).toBeCloseTo(settledWidth + 20, 0);
      await page.mouse.up();
    } else {
      // On the right the divider is under the gliding chat (the chat holds the window's edge, B14), so the divider's key is the gesture.
      await page.locator('.app > .chat-resize-handle').focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('.app')).not.toHaveAttribute('data-desk-glide', /.+/);
      const left = (await snap925(page)).chatAnims.filter((a) => a.name === 'width');
      expect(left, `the chat's transition stopped: ${JSON.stringify(left)}`).toEqual([]);
    }
    await release925(page);
    await settled925(page, 'open');
  });

  test(`#925 B6 direction (chat ${side}): the frame's opening and a body's arrival both start toward the chat's side, by the token distance`, async ({ page }) => {
    await startAtHome925(page, side);
    await go925(page, 'board', { hold: true });
    const opening = await snap925(page);
    expect(opening.frameTx, 'the frame\'s first keyframe').toBeCloseTo((side === 'left' ? 1 : -1) * opening.tok.distance, 1);
    await release925(page);
    await settled925(page, 'open');
    const { held } = await arriveOn(page, 'note', { holdAt: 0 });
    expect(held, 'a body arrival is held').not.toBeNull();
    expect(tx(held!.matrix), 'the body\'s first keyframe').toBeCloseTo((side === 'left' ? 1 : -1) * opening.tok.distance, 1);
    await page.evaluate(() => (window as any).__arrival.play());
    await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
  });

  test(`#925 B7 never both (chat ${side}): Home to a project opens the frame and the body does not arrive; a change inside the open Desk arrives on the body and the frame's fade, slide, and bloom do not play`, async ({ page }) => {
    await startAtHome925(page, side);
    await go925(page, 'board', { hold: true });
    const open = await snap925(page);
    expect(open.frameClass).toContain('desk-opening');
    expect(open.bodyClass).not.toContain('desk-arrive');
    expect(open.bodyAnims, 'the body has no animation while the frame opens').toEqual([]);
    await release925(page);
    await settled925(page, 'open');
    const { held } = await arriveOn(page, 'note', { holdAt: 60 });
    expect(held, 'the content change arrives').not.toBeNull();
    const s = await snap925(page);
    expect(s.frameClass).not.toContain('desk-opening');
    expect(s.frameAnims, 'the frame has no animation').toEqual([]);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => ['desk-fade', 'desk-slide', 'desk-bloom'].includes((a as any).animationName)).map((a) => (a as any).animationName)), 'the fade, the slide, and the bloom do not play').toEqual([]);
    await page.evaluate(() => (window as any).__arrival.play());
    await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
  });

  test(`#925 B8 the opening leaves no stacking context (chat ${side}): after it ends the frame has its resting values, and a Folder picker is topmost over the chat`, async ({ page }) => {
    await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await go925(page, 'home');
    await settled925(page, 'closed');
    await page.evaluate(async ({ pid, noteId }) => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const nav = await load('/src/lib/services/navigation.ts');
      await nav.navigateTo({ view: 'note_editor', projectId: pid, noteId });
    }, { pid: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID });
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
    await settled925(page, 'open');
    const s = await snap925(page);
    expect(s.frameCss).toMatchObject({ transform: 'none', opacity: '1', filter: 'none', willChange: 'auto', isolation: 'auto', zIndex: 'auto' });
    await page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.folder-pill').evaluate((el) => (el as HTMLElement).click());
    const pop = page.locator('.folder-picker-dropdown').first();
    await expect(pop).toBeVisible();
    await coverWithChat(page, pop);
    const hit = await topmostAtCentre(pop);
    expect(hit.overChat, 'its centre is inside the chat\'s box').toBe(true);
    expect(hit.ok, `the Folder picker is topmost over the chat: ${JSON.stringify(hit)}`).toBe(true);
    await uncoverChat(page);
  });

  test(`#1163 no lasting shadow (chat ${side}): after the opening the frame's box-shadow is the frame token's two layers, with no third layer left, and no animation is left on the frame`, async ({ page }) => {
    await startAtHome925(page, side);
    await go925(page, 'board', { hold: true });
    const during = await snap925(page);
    expect(during.frameAnims.map((a) => a.name), 'the bloom ran (so a shadow could have been left behind)').toContain('desk-bloom');
    await release925(page);
    await settled925(page, 'open');
    const s = await snap925(page);
    const resting = shadowLayers925(s.frameCss!.boxShadow);
    const token = shadowLayers925(s.tok.shadow);
    expect(resting.length, `two layers, as the token has: ${s.frameCss!.boxShadow}`).toBe(token.length);
    expect(resting.length, `no third (glow) layer is left: ${s.frameCss!.boxShadow}`).toBe(2);
    for (let i = 0; i < token.length; i++) {
      expect(resting[i].alpha, `layer ${i} alpha is the frame token's: ${s.frameCss!.boxShadow}`).toBeCloseTo(token[i].alpha, 2);
      expect(resting[i].lengths.slice(0, token[i].lengths.length), `layer ${i} size is the frame token's: ${s.frameCss!.boxShadow}`).toEqual(token[i].lengths);
    }
    expect(await page.evaluate(() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.target?.matches('.desk-frame')).length), 'the frame has no animation left').toBe(0);
    expect(s.frameCss).toMatchObject({ transform: 'none', opacity: '1', willChange: 'auto', zIndex: 'auto' });
  });

  test(`#1163 a popover during the bloom (chat ${side}): with the slide and the fade over and the bloom held at its peak, the Folder picker is topmost over the chat (the bloom makes no stacking context)`, async ({ page }) => {
    await openDeskNote(page, { width: 1400, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await go925(page, 'home');
    await settled925(page, 'closed');
    await page.evaluate(async ({ pid, noteId }) => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const nav = await load('/src/lib/services/navigation.ts');
      const motion = () => document.getAnimations().filter((a) => {
        const t = a.effect && (a.effect as KeyframeEffect).target as Element | null;
        return !!t && (t.matches('.desk-frame') || t.matches('.app > .chat-panel'));
      });
      const opened = nav.navigateTo({ view: 'note_editor', projectId: pid, noteId });
      for (let i = 0; i < 8; i++) await Promise.resolve();
      for (const a of motion()) { a.pause(); a.currentTime = 0; }
      await opened;
      for (const a of motion()) { a.pause(); a.currentTime = 0; }
    }, { pid: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID });
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
    await finishSomeMotion925(page, ['desk-slide', 'desk-fade']);
    await seek925(page, 0.3, 'desk-bloom');
    await expect(page.locator('.app')).not.toHaveAttribute('data-desk-glide', /.+/);
    const s = await snap925(page);
    expect(s.desk, 'the Desk is still opening').toBe('opening');
    expect(s.frameAnims.map((a) => a.name), `only the bloom is left: ${JSON.stringify(s.frameAnims)}`).toEqual(['desk-bloom']);
    expect(s.frameCss, `the fade is over, so the frame holds no stacking context: ${JSON.stringify(s.frameCss)}`).toMatchObject({ transform: 'none', opacity: '1', filter: 'none', willChange: 'auto', isolation: 'auto', zIndex: 'auto' });
    await page.locator('[data-testid="desk-note"] .metadata-pills-inline > .pill-wrapper > button.pill.folder-pill').evaluate((el) => (el as HTMLElement).click());
    const pop = page.locator('.folder-picker-dropdown').first();
    await expect(pop).toBeVisible();
    await coverWithChat(page, pop);
    const hit = await topmostAtCentre(pop);
    expect(hit.overChat, 'its centre is inside the chat\'s box').toBe(true);
    expect(hit.ok, `the Folder picker is topmost over the chat during the bloom: ${JSON.stringify(hit)}`).toBe(true);
    await uncoverChat(page);
    await release925(page);
    await settled925(page, 'open');
  });

  test(`#925 B9 a round trip restores (chat ${side}): the Home chat's rectangle is the same, with no Jobs panel (#927), after Home, project, Home, twice, and at 900 with the menu pinned`, async ({ page }) => {
    await startAtHome925(page, side);
    const homeState = async () => {
      const s = await snap925(page);
      return { chat: s.chat, jobs: await page.locator('[data-testid="scheduled-panel"]').count() };
    };
    const first = await homeState();
    console.log(`#925 B9 Home chat rectangle (${side}): ${JSON.stringify(first.chat)}, Jobs panel ${first.jobs}`);
    expect(first.jobs, '#927: Home has no Jobs panel').toBe(0);
    for (let i = 0; i < 2; i++) {
      await go925(page, 'board');
      await settled925(page, 'open');
      await go925(page, 'home');
      await settled925(page, 'closed');
      const again = await homeState();
      for (const k of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(again.chat![k] - first.chat![k]), `round ${i}: ${k}`).toBeLessThanOrEqual(EPS925);
      expect(again.jobs).toBe(first.jobs);
    }
    await page.setViewportSize({ width: 900, height: 800 });
    await setMenuPinned(page, true);
    const t = await tokens925(page);
    await expect.poll(async () => (await shell925(page)).rail!.width, { message: 'the pinned rail has arrived at its width' }).toBeCloseTo(t.rail, 0);
    await settled925(page, 'closed');
    const pinned = await homeState();
    console.log(`#925 B9 Home chat rectangle (${side}, 900 wide, menu pinned): ${JSON.stringify(pinned.chat)}, rail ${t.rail}`);
    expect(pinned.chat!.width, 'the pinned rail is read from the token').toBeCloseTo(900 - t.rail, 0);
    await go925(page, 'board');
    await settled925(page, 'open');
    await go925(page, 'home');
    await settled925(page, 'closed');
    const back = await homeState();
    for (const k of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(back.chat![k] - pinned.chat![k]), `pinned: ${k}`).toBeLessThanOrEqual(EPS925);
    expect(back.jobs).toBe(pinned.jobs);
  });

  test(`#925 B10 a folded chat (chat ${side}): opening onto the strip still opens the frame, throws nothing, and the chat never widens; the same at 900 with no room`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await startAtHome925(page, side);
    await page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const app = await load('/src/lib/stores/app.ts');
      app.chatSidebarOpen.set(false);
    });
    const run = async (label: string) => {
      await go925(page, 'board', { hold: true });
      await expect(page.locator('.app > .chat-panel-collapsed'), `${label}: the strip shows`).toBeVisible();
      // A folded chat has nothing to glide: it is its strip's width (none of its own) from the first frame.
      expect((await snap925(page)).chatAnims.filter((a) => a.name === 'width'), `${label}: no chat transition`).toEqual([]);
      for (const frac of [0, 0.5, 1]) {
        await seek925(page, frac);
        const s = await snap925(page);
        expect(s.chat!.width, `${label}: the chat never widens at ${frac}`).toBeLessThanOrEqual(EPS925);
        // At the very end a finished animation with no fill is no longer listed; before it, both are.
        if (frac < 1) expect(s.frameAnims.map((a) => a.name).sort(), `${label}: the frame still opens`).toEqual(['desk-bloom', 'desk-fade', 'desk-slide']);
      }
      await expect(page.locator('.app'), `${label}: no glide is left on with no chat to glide`).not.toHaveAttribute('data-desk-glide', /.+/);
      await release925(page);
      await settled925(page, 'open');
      await go925(page, 'home');
      await settled925(page, 'closed');
    };
    await run('intent off');
    await page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const app = await load('/src/lib/stores/app.ts');
      app.chatSidebarOpen.set(true);
    });
    await page.setViewportSize({ width: 900, height: 800 });
    await setMenuPinned(page, true);
    await run('no room at 900 with the menu pinned');
    // The mock's Tauri event plugin has no unlisten, so an unmount logs exactly this one TypeError, worded by
    // the engine: Chrome's text and WebKit's text, each matched in full. The same message, and only it, is thrown
    // by a board to Home on main's source (8b73127), so the motion adds nothing. Any third string fails.
    const mockUnlisten = [
      "TypeError: Cannot read properties of undefined (reading 'unregisterListener')",
      "Unhandled Promise Rejection: TypeError: undefined is not an object (evaluating 'window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener')",
    ];
    expect(errors.filter((e) => !mockUnlisten.includes(e)), 'nothing else threw').toEqual([]);
  });

  test(`#925 B11 Settings (chat ${side}): Home to Settings opens the frame with no chat; Settings to Home reaches closed, the Home chat is at its full width in the first read, and the leaving Desk keeps the box it had`, async ({ page }) => {
    await startAtHome925(page, side);
    await go925(page, 'settings', { hold: true });
    let s = await snap925(page);
    expect(s.desk).toBe('opening');
    expect(s.frameAnims.map((a) => a.name).sort(), 'the frame opens').toEqual(['desk-bloom', 'desk-fade', 'desk-slide']);
    expect(s.chat, 'there is no chat on Settings').toBeNull();
    await release925(page);
    await settled925(page, 'open');
    const settingsMain = (await snap925(page)).main!;
    await go925(page, 'home', { hold: true });
    s = await snap925(page);
    expect(s.desk).toBe('leaving');
    expect(s.chat!.width, 'the Home chat is at full width in the first read').toBeCloseTo(s.appRect!.width - s.tok.rail, 0);
    expect(s.main, 'the leaving Desk keeps the box it had on Settings').toEqual(settingsMain);
    await release925(page);
    await settled925(page, 'closed');
  });

  test(`#1155 B12 a drag or a double-click with no room leaves the intent and the saved width alone (chat ${side}), and the chat comes back when there is room`, async ({ page }) => {
    await openDeskNote(page, { width: 900, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await setMenuPinned(page, true);
    await expect.poll(async () => (await shell925(page)).folded).toBe(true);
    // The pinned rail glides to its width; the divider is where it will stay once the spacer has arrived.
    const rail = (await tokens925(page)).rail;
    await expect.poll(async () => (await shell925(page)).rail!.width, { message: 'the rail has arrived at its pinned width' }).toBeCloseTo(rail, 0);
    const intent = () => page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const app = await load('/src/lib/stores/app.ts');
      let v: unknown; app.chatSidebarOpen.subscribe((x: unknown) => (v = x))();
      return v;
    });
    expect(await intent(), 'the intent is open: the room folded it').toBe(true);
    const savedBefore = (await shell925(page)).saved;
    const strip = page.locator('.app > .chat-panel-collapsed .chat-expand-btn');
    await expect(strip).toHaveAttribute('aria-disabled', 'true');
    const towardDesk = side === 'left' ? 1 : -1;
    const y = await pointerOnDivider(page);
    const x0 = (await shell925(page)).divider!;
    const cx = x0.left + x0.width / 2;
    await page.mouse.move(cx + towardDesk, y);
    await page.mouse.move(cx + towardDesk * 200, y);
    await page.mouse.move(cx - towardDesk * 200, y);
    await page.mouse.up();
    expect(await intent(), 'the drag left the intent as it was').toBe(true);
    expect((await shell925(page)).saved, 'the saved width is unchanged').toBe(savedBefore);
    await expect(strip).toHaveAttribute('aria-disabled', 'true');
    await page.locator('.app > .chat-resize-handle').dblclick();
    expect(await intent(), 'the double-click left the intent as it was').toBe(true);
    expect((await shell925(page)).saved, 'the saved width is unchanged by the double-click').toBe(savedBefore);
    await setMenuPinned(page, false);
    await expect.poll(async () => (await shell925(page)).folded, { message: 'room again: the chat is back with no click' }).toBe(false);
  });

  test(`#925 B13 clipped, not painted (chat ${side}): a point just outside the frame's edge never hits the body or its content during a held opening and a held arrival, and the body's measured box does extend past the frame`, async ({ page }) => {
    await startAtHome925(page, side);
    const outside = () => page.evaluate(() => {
      const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
      const f = frame.getBoundingClientRect();
      const app = document.querySelector('.app') as HTMLElement;
      const edgeRight = app.dataset.chatSide !== 'right';
      const x = edgeRight ? f.right + 4 : f.left - 4;
      const y = f.top + f.height / 2;
      const onScreen = x >= 0 && x < window.innerWidth;
      const hit = onScreen ? document.elementFromPoint(x, y) : null;
      return { onScreen, x, hitInFrame: !!hit && frame.contains(hit), hit: hit ? `${hit.tagName}.${hit.className}` : null };
    });
    await go925(page, 'board', { hold: true });
    for (const frac of [0, 0.5, 1]) {
      await seek925(page, frac);
      const o = await outside();
      expect(o.hitInFrame, `held opening at ${frac}: ${o.hit}`).toBe(false);
    }
    await release925(page);
    await settled925(page, 'open');
    const { held } = await arriveOn(page, 'note', { holdAt: 0 });
    expect(held, 'a body arrival is held at its start').not.toBeNull();
    const o = await outside();
    expect(o.onScreen, 'the point is on screen').toBe(true);
    expect(o.hitInFrame, `held arrival: ${o.hit}`).toBe(false);
    const past = await page.evaluate(() => {
      const f = (document.querySelector('[data-testid="desk-frame"]') as HTMLElement).getBoundingClientRect();
      const b = (document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement).getBoundingClientRect();
      const edgeRight = (document.querySelector('.app') as HTMLElement).dataset.chatSide !== 'right';
      return edgeRight ? b.right - f.right : f.left - b.left;
    });
    expect(past, 'the body\'s box is measured past the frame (so a loss of the clip would be noticed)').toBeGreaterThan(1);
    await page.evaluate(() => (window as any).__arrival.play());
    await expect.poll(() => page.evaluate(() => (window as any).__ends)).toBe(1);
  });
}

/** The layout boxes (not the painted ones: a transform does not change them) of the Desk's three boxes. */
async function deskBoxes925(page: Pg) {
  return page.evaluate(() => {
    const box = (el: HTMLElement | null) => el && ({
      offsetLeft: el.offsetLeft, offsetTop: el.offsetTop, offsetWidth: el.offsetWidth, offsetHeight: el.offsetHeight,
      clientWidth: el.clientWidth, clientHeight: el.clientHeight, scrollLeft: el.scrollLeft,
    });
    const main = document.querySelector('.main-content') as HTMLElement | null;
    const b = main?.getBoundingClientRect();
    return {
      main: box(main), frame: box(document.querySelector('[data-testid="desk-frame"]')),
      body: box(document.querySelector('[data-testid="desk-frame-body"]')),
      mainRect: b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null,
      chatRight: document.querySelector('.app > .chat-panel')?.getBoundingClientRect().right ?? null,
      appRight: (document.querySelector('.app') as HTMLElement).getBoundingClientRect().right,
    };
  });
}

for (const side of SIDES) {
  test(`#925 B14 the Desk's box does not change while it opens or closes (chat ${side}): its layout boxes are the same held at the start, the half, and the end, while the chat still glides`, async ({ page }) => {
    await startAtHome925(page, side);
    // The reference: the settled Desk, with reduced motion (no motion at all).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await go925(page, 'board');
    await settled925(page, 'open');
    const ref = await deskBoxes925(page);
    const refChat = (await snap925(page)).chat!.width;
    await go925(page, 'home');
    await settled925(page, 'closed');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    await go925(page, 'board', { hold: true });
    const widths: number[] = [];
    // The last instant before the end: seeking exactly to the end would finish the held animation by hand.
    for (const frac of [0, 0.5, 0.999]) {
      await seek925(page, frac);
      const b = await deskBoxes925(page);
      const label = `opening at ${frac}`;
      expect(b.main, `${label}: .main-content`).toEqual(ref.main);
      expect(b.frame, `${label}: .desk-frame`).toEqual(ref.frame);
      expect(b.body, `${label}: .desk-frame__body`).toEqual(ref.body);
      expect(b.mainRect, `${label}: .main-content rectangle`).toEqual(ref.mainRect);
      if (side === 'right') expect(b.chatRight, `${label}: the chat stays on the window's edge`).toBeCloseTo(b.appRight, 0);
      widths.push((await snap925(page)).chat!.width);
    }
    expect(widths[0], 'the chat starts at Home\'s width').toBeGreaterThan(refChat + 1);
    expect(widths[2], 'and ends at its place').toBeCloseTo(refChat, 0);
    expect(widths[1], 'and is between them at the half').toBeLessThan(widths[0]);
    expect(widths[1]).toBeGreaterThan(widths[2]);
    await release925(page);
    await settled925(page, 'open');
    expect(await deskBoxes925(page), 'once it has ended the Desk is back in the flow in the same boxes').toMatchObject({ main: ref.main, frame: ref.frame, mainRect: ref.mainRect });

    // Closing: the boxes it had when the project was open are its boxes throughout.
    await go925(page, 'home', { hold: true });
    await seek925(page, 0);
    const start = await deskBoxes925(page);
    expect(start.main, 'at the start of the closing the Desk is where it was').toEqual(ref.main);
    const cw: number[] = [];
    // The last instant before the end: seeking exactly to the end would finish the held animation by hand.
    for (const frac of [0, 0.5, 0.999]) {
      await seek925(page, frac);
      const b = await deskBoxes925(page);
      expect(b.main, `closing at ${frac}: .main-content`).toEqual(start.main);
      expect(b.frame, `closing at ${frac}: .desk-frame`).toEqual(start.frame);
      expect(b.body, `closing at ${frac}: .desk-frame__body`).toEqual(start.body);
      expect(b.mainRect, `closing at ${frac}: .main-content rectangle`).toEqual(start.mainRect);
      if (side === 'right') expect(b.chatRight, `closing at ${frac}: the chat stays on the window's edge`).toBeCloseTo(b.appRight, 0);
      cw.push((await snap925(page)).chat!.width);
    }
    expect(cw[0], 'the chat starts at its place').toBeCloseTo(refChat, 0);
    expect(cw[2], 'and ends at Home\'s width').toBeGreaterThan(cw[0] + 1);
    await release925(page);
    await settled925(page, 'closed');
  });
}

test('#925 B15 a routed checklist row opened from Home: the row is in view and nothing was scrolled sideways', async ({ page }) => {
  const rows = boardRows(['Ads', 'Launch']);
  await page.setViewportSize({ width: 1400, height: 700 });
  await setupHomeView(page, { projects: rows.all });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = new Date().toISOString();
    const meta = {
      id: data.noteId, slug: data.noteId, title: 'Launch checklist', project_id: data.projectId, folder_id: 'fld_0',
      note_type: null, status: 'todo', task_status: 'todo', priority: 'medium', task_priority: 'medium',
      tags: [], created_at: stamp, updated_at: stamp,
    };
    const items = Array.from({ length: 60 }, (_, i) => ({
      id: `sub_${i}`, note_id: data.noteId, text: `Item ${i}`, done: false, sort_order: i, due_date: null, created_at: stamp, updated_at: stamp,
    }));
    const notif = {
      id: 'notif_1', type: 'reminder', title: 'Item 55 is due', body: 'Due today', source: 'system', read: 0,
      created_at: '2026-12-18 12:00:00', target_kind: 'subtask', target_id: data.target,
    };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_note' && args?.noteId === data.noteId) return { meta, content: '<div data-component="checklist"></div>' };
      if (cmd === 'get_note_raw' && args?.noteId === data.noteId) return { meta, content: '' };
      if (cmd === 'get_folders') return data.folders;
      if (cmd === 'get_notifications') return [notif];
      if (cmd === 'get_unread_notification_count') return 1;
      if (cmd === 'get_subtask_parent_note_id') return data.noteId;
      if (cmd === 'get_subtasks_for_note' && args?.noteId === data.noteId) return items;
      return inner(cmd, args);
    };
  }, { projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID, folders: rows.folders, target: 'sub_55' });
  await page.hover('.sidebar');
  await page.locator('button[title="Notifications"]').click();
  await page.locator('.nt-row').first().click();
  const row = page.locator('.nb-row', { hasText: 'Item 55' });
  await expect(row).toHaveClass(/is-routed/);
  const view = await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, vh: window.innerHeight };
  });
  expect(view.top, 'the row top is on screen').toBeGreaterThanOrEqual(0);
  expect(view.bottom, 'the row bottom is on screen').toBeLessThanOrEqual(view.vh);
  await expect(page.locator('.app')).toHaveAttribute('data-desk', 'open');
  const boxes = await deskBoxes925(page);
  expect(boxes.main!.scrollLeft, '.main-content was not scrolled sideways').toBe(0);
  expect(boxes.frame!.scrollLeft, '.desk-frame was not scrolled sideways').toBe(0);
  expect(boxes.body!.scrollLeft, '.desk-frame__body was not scrolled sideways').toBe(0);
});

/**
 * #1162 (part of #799): the session list shows at every chat width. The panel's group wrappers once
 * shared a class with the closed line's label, which the row hid when it was narrow, so a narrow chat
 * showed SESSIONS and the search box and no list. The closed line is in the chat's band since #1215. Real engine; the chat
 * width comes from `pane-chat-width` (as `openDeskNote` sets it), the tokens are read from the page,
 * and every box and level is in the message.
 */
const SS_ROWS_1162 = ['Plan the week', 'Review the launch'].map((title, i) => ({
  id: i === 0 ? 'seeded-session' : `other-session-${i}`, project_id: 'workspace', title, origin: 'user',
  agent_id: 'agent-0', crew_agent_ids: null, created_at: '2026-12-01T10:00:00Z', last_active_at: `2026-12-01T1${i}:00:00Z`,
  hidden_at: null, is_active: true, has_messages: true,
}));

async function openSessionList1162(
  page: Pg,
  o: { win: { width: number; height: number }; chat: 'min' | 'default' | 'max'; side: Side925; title: string },
) {
  // The widths are the page's own tokens, read from a throwaway page first. The default is no saved width.
  const probe = await page.context().newPage();
  await probe.setViewportSize(o.win);
  await setupHomeView(probe, { projects: MOCK_PROJECTS });
  const pt = await tokens925(probe);
  await probe.close();
  const asked = o.chat === 'min' ? pt.chatMin : o.chat === 'max' ? pt.chatMax : undefined;
  const chatBox = await openDeskNote(page, o.win, asked ? { chatWidth: asked } : {});
  await setChatSide(page, o.side);
  await settleDeskMotion(page);
  await page.evaluate(async (rows) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: unknown) => (cmd === 'list_all_sessions' ? rows : inner(cmd, args));
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const groups = await load('/src/lib/stores/sessionGroups.ts');
    await groups.refreshSessionGroups();
  }, SS_ROWS_1162);
  await seedOpenSession(page, { title: o.title, origin: 'user' });
  await frames2(page);
  const t = await tokens925(page);
  const chat = (await shell925(page)).chat!;
  await page.locator('[data-testid="ss-trigger"]').click();
  await expect(page.locator('[data-testid="ss-panel"]')).toBeVisible();
  return { chatWidth: chat.width, chatBox, tokens: t };
}

async function sessionListState1162(page: Pg) {
  return page.evaluate(() => {
    const r = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const panel = document.querySelector('[data-testid="ss-panel"]') as HTMLElement;
    const head = panel.querySelector('.ss-group-head') as HTMLElement | null;
    const group = panel.querySelector('[role="group"]') as HTMLElement | null;
    const hb = head?.getBoundingClientRect();
    const hit = hb ? document.elementFromPoint(hb.left + hb.width / 2, hb.top + hb.height / 2) : null;
    return {
      level: (document.querySelector('[data-testid="chat-band"]') as HTMLElement).dataset.compact ?? null,
      groupDisplay: group ? getComputedStyle(group).display : null,
      panel: r(panel), scroll: r(panel.querySelector('.ss-scroll')), head: r(head), row: r(panel.querySelector('.ss-row')),
      headHit: !!head && !!hit && (hit === head || head.contains(hit)),
      win: { width: window.innerWidth, height: window.innerHeight },
    };
  });
}

async function expectSessionListShown1162(page: Pg, label: string) {
  const s = await sessionListState1162(page);
  const msg = `${label}: data-compact ${s.level}, group display ${s.groupDisplay}, panel ${JSON.stringify(s.panel)}, scroll ${JSON.stringify(s.scroll)}, head ${JSON.stringify(s.head)}, row ${JSON.stringify(s.row)}`;
  console.log(`#1162 measured: ${msg}`);
  expect(s.groupDisplay, `a group is rendered: ${msg}`).not.toBe('none');
  expect(s.scroll?.height ?? 0, `the list has a height: ${msg}`).toBeGreaterThan(0);
  expect(s.head, `the Home group head has a box: ${msg}`).not.toBeNull();
  expect(s.head!.width, `the Home head is not collapsed: ${msg}`).toBeGreaterThan(0);
  expect(s.head!.left, `the head is inside the panel: ${msg}`).toBeGreaterThanOrEqual(s.panel!.left - EPS925);
  expect(s.head!.right, `the head is inside the panel: ${msg}`).toBeLessThanOrEqual(s.panel!.right + EPS925);
  expect(s.head!.top, `the head is inside the panel: ${msg}`).toBeGreaterThanOrEqual(s.panel!.top - EPS925);
  expect(s.head!.bottom, `the head is inside the panel: ${msg}`).toBeLessThanOrEqual(s.panel!.bottom + EPS925);
  expect(s.panel!.left, `the panel is inside the window: ${msg}`).toBeGreaterThanOrEqual(-EPS925);
  expect(s.panel!.top, `the panel is inside the window: ${msg}`).toBeGreaterThanOrEqual(-EPS925);
  expect(s.panel!.right, `the panel is inside the window: ${msg}`).toBeLessThanOrEqual(s.win.width + EPS925);
  expect(s.panel!.bottom, `the panel is inside the window: ${msg}`).toBeLessThanOrEqual(s.win.height + EPS925);
  expect(s.headHit, `a click at the head's centre lands on the head: ${msg}`).toBe(true);
  expect(s.row?.width ?? 0, `a seeded row is rendered: ${msg}`).toBeGreaterThan(0);
  expect(s.row!.top, `the row is inside the list: ${msg}`).toBeGreaterThanOrEqual(s.scroll!.top - EPS925);
  expect(s.row!.bottom, `the row is inside the list: ${msg}`).toBeLessThanOrEqual(s.scroll!.bottom + EPS925);
  await page.locator('[data-testid="ss-panel"] .ss-search').fill('zzzz-no-match');
  const empty = page.locator('[data-testid="ss-panel"] .ss-empty');
  await expect(empty, `"No sessions match" shows inside the panel: ${msg}`).toBeVisible();
  await expect(empty).toContainText('No sessions match');
  return s;
}

for (const side of SIDES) {
  for (const chat of ['min', 'default'] as const) {
    test(`#1162 the session list shows with a long session name at chat ${chat} (chat ${side})`, async ({ page }) => {
      const o = await openSessionList1162(page, { win: { width: 1440, height: 900 }, chat, side, title: LONG_TITLE });
      await expectSessionListShown1162(page, `chat ${o.chatWidth} (${chat}, min ${o.tokens.chatMin}), side ${side}`);
    });
  }

  test(`#1162 the session list shows in the shortest window (900 by 600) at the chat's minimum (chat ${side})`, async ({ page }) => {
    const o = await openSessionList1162(page, { win: { width: 900, height: 600 }, chat: 'min', side, title: LONG_TITLE });
    await expectSessionListShown1162(page, `900 by 600, chat ${o.chatWidth} (min ${o.tokens.chatMin}), side ${side}`);
  });
}

test('#1162 control: the session list shows at level 0 (a short name, the chat at its maximum)', async ({ page }) => {
  const o = await openSessionList1162(page, { win: { width: 1440, height: 900 }, chat: 'max', side: 'left', title: 'Plan' });
  const s = await expectSessionListShown1162(page, `chat ${o.chatWidth}, short name`);
  expect(s.level, 'the control band is at level 0').toBe('0');
});

/**
 * #1164 (part of #799): New Sheet has a visible outline. `.btn--outline` sets the border colour, but
 * the shared box `.desk-btn` was later in app.css with a transparent one at the same specificity, so
 * only the hover rule (more specific) ever drew it. Read at rest, never on hover. The probe is a bare
 * `.btn--outline` element, so the expected colour is the page's own.
 */
async function bandButtonStyle1164(page: Pg) {
  return page.evaluate(() => {
    const probe = document.createElement('button');
    probe.className = 'btn--outline';
    document.body.appendChild(probe);
    const outline = getComputedStyle(probe).borderTopColor;
    probe.remove();
    const alpha = (c: string) => { const m = c.match(/rgba?\(([^)]*)\)/); if (!m) return NaN; const p = m[1].split(',').map((x) => parseFloat(x)); return p.length > 3 ? p[3] : 1; };
    const one = (id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { border: cs.borderTopColor, alpha: alpha(cs.borderTopColor), bg: cs.backgroundColor, bw: cs.borderTopWidth, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height };
    };
    const app = getComputedStyle(document.querySelector('.app') as HTMLElement);
    return {
      outline, controlH: parseFloat(app.getPropertyValue('--desk-control-h')),
      sheet: one('desk-band-new-sheet'), note: one('desk-band-new-note'), board: one('desk-band-board'),
      settings: one('desk-band-settings'), caret: one('desk-band-caret'),
    };
  });
}

/** The same four boxes with every border colour forced transparent: the colour must not move a box. */
async function bandWidthsWithoutColour1164(page: Pg) {
  return page.evaluate(() => {
    const ids = ['desk-band-new-sheet', 'desk-band-new-note', 'desk-band-board', 'desk-band-settings'];
    const read = () => ids.map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().width ?? null);
    const withColour = read();
    const style = document.createElement('style');
    style.textContent = '[data-testid^="desk-band-"] { border-color: transparent !important; }';
    document.head.appendChild(style);
    const without = read();
    style.remove();
    return { withColour, without };
  });
}

test('#1164 New Sheet wears the .btn--outline border at rest at every band step (full, icon, menu); the colour moves no box', async ({ page }) => {
  await openMenuBoard(page, { width: 1600, height: 900 }, { projectName: 'Marketing Launch' });
  const full = await narrowUntil(page, (x) => x.mode === 'full');
  expect(full, 'the band has a full step').not.toBeNull();
  const f = await bandButtonStyle1164(page);
  const fm = `full: outline ${f.outline}, New Sheet border ${f.sheet?.border} bg ${f.sheet?.bg}, widths sheet ${f.sheet?.width} note ${f.note?.width} board ${f.board?.width} settings ${f.settings?.width}`;
  console.log(`#1164 measured: ${fm}`);
  expect(f.sheet!.alpha, `New Sheet's border is visible: ${fm}`).toBeGreaterThan(0);
  expect(f.sheet!.border, `New Sheet's border is the .btn--outline colour: ${fm}`).toBe(f.outline);
  expect(f.sheet!.bw, `the border is 1px as before: ${fm}`).toBe(f.note!.bw);
  const flat = await bandWidthsWithoutColour1164(page);
  expect(flat.withColour, `a border colour moves no box: ${JSON.stringify(flat)}`).toEqual(flat.without);

  const icon = await narrowUntil(page, (x) => x.newSheetIcon && x.caret === null);
  expect(icon, 'the band has an icon step').not.toBeNull();
  const i = await bandButtonStyle1164(page);
  const im = `icon: outline ${i.outline}, New Sheet border ${i.sheet?.border}, box ${i.sheet?.width} by ${i.sheet?.height}, --desk-control-h ${i.controlH}, widths sheet ${i.sheet?.width} note ${i.note?.width} board ${i.board?.width} settings ${i.settings?.width}`;
  console.log(`#1164 measured: ${im}`);
  expect(i.sheet!.alpha, `New Sheet's border is visible: ${im}`).toBeGreaterThan(0);
  expect(i.sheet!.border, `New Sheet's border is the .btn--outline colour: ${im}`).toBe(i.outline);
  expect(i.sheet!.width, `the icon box is still square: ${im}`).toBeCloseTo(i.controlH, 1);
  expect(i.sheet!.height, `the icon box is still square: ${im}`).toBeCloseTo(i.controlH, 1);

  const menu = await narrowUntil(page, (x) => x.mode === 'menu');
  expect(menu, 'the band has a menu step').not.toBeNull();
  const m = await bandButtonStyle1164(page);
  const mm = `menu: New Sheet ${JSON.stringify(m.sheet)}, caret border ${m.caret?.border} alpha ${m.caret?.alpha}`;
  console.log(`#1164 measured: ${mm}`);
  expect(m.sheet, `New Sheet is not drawn in the menu step: ${mm}`).toBeNull();
  expect(m.caret!.alpha, `the caret keeps a transparent border: ${mm}`).toBe(0);
});

/**
 * #1161 (part of #799): a row on All Projects opens the project's board; the gear opens its settings,
 * whose way out reads "All Projects"; a row is a tab stop and shows its star and gear on focus. Real
 * engine, both chat sides. The project's own name is read from the band, the board by its own selector.
 */
async function bandState1161(page: Pg) {
  return page.evaluate(() => {
    const t = (id: string) => (document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '').trim();
    return {
      name: t('desk-band-name'), title: t('desk-band-title'), board: t('desk-band-board'),
      kanban: !!document.querySelector('[data-testid="kanban-board"]'),
      settings: !!document.querySelector('.project-settings, [data-testid="project-settings"]'),
      projects: !!document.querySelector('.all-projects-view'),
    };
  });
}

for (const side of SIDES) {
  test(`#1161 a click on an All Projects row opens that project's board; the gear opens its settings and the way out reads "All Projects" (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1200, 800, { extraProjects: 3 });
    await setChatSide(page, side);
    await goToDeskPage(page, 'allProjects');
    await deskPageUp(page, 'allProjects');
    const row = page.locator('.all-projects-view tbody tr', { hasText: 'Extra project 0' });
    await expect(row).toBeVisible();

    // The row's name cell opens the board.
    await row.locator('.project-name').click();
    await settleDeskMotion(page);
    await expect(page.locator('[data-testid="desk-band-name"]'), `the row opens the board: ${JSON.stringify(await bandState1161(page))}`).toHaveText('Extra project 0');
    await expect(page.locator('[data-testid="kanban-board"]'), `the board is the page: ${JSON.stringify(await bandState1161(page))}`).toBeVisible();

    // The band's Project settings, then Board, return to the board.
    await page.locator('[data-testid="desk-band-settings"]').click();
    await expect(page.locator('[data-testid="kanban-board"]')).toHaveCount(0);
    await page.locator('[data-testid="desk-band-board"]').click();
    await expect(page.locator('[data-testid="kanban-board"]'), `Board returns to the board: ${JSON.stringify(await bandState1161(page))}`).toBeVisible();

    // The row's gear (shown by hovering the row) opens the settings; the way out reads "All Projects" and goes back.
    await goToDeskPage(page, 'allProjects');
    await deskPageUp(page, 'allProjects');
    await row.hover();
    const gear = row.locator('button[title="Project settings"]');
    const gearBox = await gear.boundingBox();
    // The actions fade in (the row's opacity transition): read the page's own state until it has started.
    await expect.poll(
      () => gear.evaluate((el) => parseFloat(getComputedStyle(el.closest('.actions')!).opacity)),
      { message: `the gear is visible on a hovered row: box ${JSON.stringify(gearBox)}` },
    ).toBeGreaterThan(0);
    await gear.click();
    await expect(page.locator('[data-testid="desk-band-name"]'), `the gear opens the settings: ${JSON.stringify(await bandState1161(page))}`).toHaveText('Extra project 0');
    await expect(page.locator('[data-testid="kanban-board"]'), 'the gear does not open the board').toHaveCount(0);
    const out = page.locator('[data-testid="desk-band-board"]');
    await expect(out, `the way out reads "All Projects": ${JSON.stringify(await bandState1161(page))}`).toContainText('All Projects');
    await out.click();
    await deskPageUp(page, 'allProjects');
  });

  test(`#1161 a row is a tab stop: its star and gear show on focus, and Enter on the row opens the board (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1200, 800, { extraProjects: 3 });
    await setChatSide(page, side);
    await goToDeskPage(page, 'allProjects');
    await deskPageUp(page, 'allProjects');
    await expect(page.locator('.all-projects-view tbody tr').first()).toBeVisible();
    await page.mouse.move(0, 0);
    // Tab from the top of the page until a row has focus: the loop is bounded by the number of controls on the page.
    let focusedRow = false;
    const seen: string[] = [];
    for (let i = 0; i < 40 && !focusedRow; i++) {
      await page.keyboard.press('Tab');
      const at = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return { row: !!a?.matches('.all-projects-view tbody tr'), tag: a ? `${a.tagName}.${a.className}` : 'none' }; });
      seen.push(at.tag);
      focusedRow = at.row;
    }
    expect(focusedRow, `Tab reaches a row: ${seen.join(' > ')}`).toBe(true);
    const state = await page.evaluate(() => {
      const row = document.activeElement as HTMLElement;
      const actions = row.querySelector('.actions') as HTMLElement;
      const g = row.querySelector('button[title="Project settings"]')!.getBoundingClientRect();
      return { name: row.querySelector('.project-name')!.textContent, opacity: parseFloat(getComputedStyle(actions).opacity), gear: { left: g.left, top: g.top, width: g.width, height: g.height } };
    });
    // The actions fade in (the row's opacity transition): read the page's own state until it has started.
    await expect.poll(
      () => page.evaluate(() => parseFloat(getComputedStyle((document.activeElement as HTMLElement).querySelector('.actions')!).opacity)),
      { message: `the gear shows when its row has focus (first read ${state.opacity}): ${JSON.stringify(state)}` },
    ).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await settleDeskMotion(page);
    await expect(page.locator('[data-testid="desk-band-name"]'), `Enter opens the board: ${JSON.stringify(state)} ${JSON.stringify(await bandState1161(page))}`).toHaveText(state.name!);
    await expect(page.locator('[data-testid="kanban-board"]')).toBeVisible();
  });
}

/**
 * #1165 (part of #799): a note's title, toolbar, and body start at one left edge at every Desk width.
 * `.pane-editor` was centred in its container (`margin: 0 auto` under a 720 cap), so from a Desk wider
 * than the cap plus the side padding the body sat right of the title by half the extra. Cosmetic
 * default (Matt sees it after): the body is capped and left-aligned. Chat 420, windows picked so the
 * Desk frame is about 700, 1000, and 1500 wide (the frame's measured width is in every message).
 */
const LONG_BODY_1165 = Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i}: ${'a line of words that goes on and on past any reading width '.repeat(6)}</p>`).join('');

async function noteEdges1165(page: Pg) {
  return page.evaluate(() => {
    const L = (el: Element | null) => (el ? el.getBoundingClientRect().left : null);
    const R = (el: Element | null) => (el ? el.getBoundingClientRect().right : null);
    const note = document.querySelector('[data-testid="desk-note"]') as HTMLElement;
    const root = getComputedStyle(document.querySelector('.app') as HTMLElement);
    const container = note.querySelector('.editor-container') as HTMLElement;
    const ccs = getComputedStyle(container);
    const para = note.querySelector('.pane-editor p') as HTMLElement | null;
    const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
    return {
      frame: frame.getBoundingClientRect().width,
      title: L(note.querySelector('.title-input')),
      pillsLeft: L(note.querySelector('.metadata-pills-inline')),
      toolbar: L(note.querySelector('.editor-toolbar button')),
      editor: L(note.querySelector('.pane-editor')),
      editorRight: R(note.querySelector('.pane-editor')),
      para: L(para), paraWidth: para ? para.getBoundingClientRect().width : null,
      containerContentRight: container.getBoundingClientRect().right - parseFloat(ccs.paddingRight),
      backlinks: L(note.querySelector('.backlinks-container')),
      backlinksPad: (() => { const b = note.querySelector('.backlinks-container'); return b ? parseFloat(getComputedStyle(b).paddingLeft) : null; })(),
      cap: parseFloat(root.getPropertyValue('--note-body-max-width')),
      padX: parseFloat(root.getPropertyValue('--note-pad-x')),
    };
  });
}

for (const side of SIDES) {
  for (const win of [1200, 1500, 2000]) {
    test(`#1165 a note's title, toolbar, and body share one left edge in a Desk fitted by a ${win} window (chat ${side})`, async ({ page }) => {
      await openDeskNote(page, { width: win, height: 900 }, { chatWidth: 420, body: LONG_BODY_1165 });
      await setChatSide(page, side);
      await settleDeskMotion(page);
      await expect(page.locator('[data-testid="desk-note"] .pane-editor p').first()).toBeVisible();
      await frames2(page);
      const e = await noteEdges1165(page);
      const msg = `window ${win}, Desk frame ${e.frame.toFixed(0)}, lefts: title ${e.title}, toolbar button ${e.toolbar}, .pane-editor ${e.editor}, paragraph ${e.para}, pills ${e.pillsLeft}, backlinks ${e.backlinks} (pad ${e.backlinksPad}); paragraph width ${e.paraWidth}, cap ${e.cap}, container content right ${e.containerContentRight}, .pane-editor right ${e.editorRight}, --note-pad-x ${e.padX}`;
      console.log(`#1165 measured: ${msg}`);
      expect(Number.isFinite(e.cap), `--note-body-max-width is a token: ${msg}`).toBe(true);
      expect(Math.abs(e.toolbar! - e.title!), `the toolbar starts at the title's edge: ${msg}`).toBeLessThanOrEqual(EPS925);
      expect(Math.abs(e.editor! - e.title!), `.pane-editor starts at the title's edge: ${msg}`).toBeLessThanOrEqual(EPS925);
      expect(Math.abs(e.para! - e.title!), `the first paragraph starts at the title's edge: ${msg}`).toBeLessThanOrEqual(EPS925);
      expect(Math.abs(e.backlinks! + e.backlinksPad! - e.title!), `the backlinks' text starts at the title's edge (container left + its side padding): ${msg}`).toBeLessThanOrEqual(EPS925);
      expect(e.pillsLeft!, `the pills are not left of the title: ${msg}`).toBeGreaterThanOrEqual(e.title! - EPS925);
      expect(e.paraWidth!, `the paragraph is at most the cap: ${msg}`).toBeLessThanOrEqual(e.cap + EPS925);
      if (e.frame > e.cap + 2 * e.padX + 100) {
        // A Desk wider than the cap: the body is left-aligned, with the spare room on its right.
        expect(e.editorRight!, `the body is not centred: ${msg}`).toBeLessThan(e.containerContentRight - EPS925);
      }
    });
  }
}

test('#1165 a sheet in a wide Desk: the grid runs full width from the note\'s left edge, as before; it is not moved (a pin that passes on main: it guards the sheet, it is not the red test)', async ({ page }) => {
  await openDeskNote(page, { width: 2000, height: 900 }, { chatWidth: 420, noteType: 'sheet', body: '' });
  await expect(page.locator('[data-testid="sheet-grid-wrap"]')).toBeVisible();
  await frames2(page);
  const e = await page.evaluate(() => {
    const note = document.querySelector('[data-testid="desk-note"]') as HTMLElement;
    const L = (el: Element | null) => (el ? el.getBoundingClientRect().left : null);
    return { noteLeft: L(note), title: L(note.querySelector('.title-input')), grid: L(note.querySelector('[data-testid="sheet-grid-wrap"]')), gridCol: L(note.querySelector('.sh-gridcol')), frame: document.querySelector('[data-testid="desk-frame"]')!.getBoundingClientRect().width };
  });
  const msg = `Desk frame ${e.frame.toFixed(0)}, note left ${e.noteLeft}, title left ${e.title}, grid wrap left ${e.grid}, grid column left ${e.gridCol}`;
  console.log(`#1165 measured (sheet): ${msg}`);
  expect(e.title, `the sheet shows the title: ${msg}`).not.toBeNull();
  // Measured on main: the grid starts at the note's own left edge, 32px left of the title (the sheet's header has no side padding
  // of its own). Reported in the PR, not changed here (the scope says a sheet is left as it is).
  expect(Math.abs(e.grid! - e.noteLeft!), `the grid starts at the note's left edge: ${msg}`).toBeLessThanOrEqual(EPS925);
});


/**
 * #923 (Part of #799, spec home-views §42.6): the due-today view. Real engine with the mocked Tauri
 * layer: `get_due_today_items` is answered through the page's own invoke wrapper (as `openFolderBoard`
 * does for the board), and the Desk is set with `canvasState.set({ view: 'due_today', ... })`, the
 * agent's path. Every number is read from the page. Each test runs for both chat sides.
 */
const DUE_DATE = '2026-12-12';
const DUE_LABEL = 'Saturday, December 12';
type DueFixtureRow = {
  id: string; title: string; done: boolean; kind: 'task' | 'subtask'; project_name: string | null;
  parent_note_title: string | null; parent_note_id: string | null; note_id: string; category_color: string | null;
};
const dueRow = (o: Partial<DueFixtureRow> & { id: string; title: string }): DueFixtureRow => ({
  done: false, kind: 'task', project_name: 'Greenhouse', parent_note_title: null, parent_note_id: null, note_id: o.id, category_color: '#3366cc', ...o,
});
const DUE_ROWS: DueFixtureRow[] = [
  dueRow({ id: 'due_t1', title: 'Water the ferns' }),
  dueRow({ id: 'due_t2', title: 'Order potting soil', project_name: 'Shed', category_color: null }),
  dueRow({ id: 'due_s1', title: 'Buy seed packets', kind: 'subtask', parent_note_title: 'Spring list', parent_note_id: 'due_n1', note_id: 'due_n1' }),
  dueRow({ id: 'due_s2', title: 'Label the trays', kind: 'subtask', parent_note_title: 'Spring list', parent_note_id: 'due_n1', note_id: 'due_n1', project_name: 'Shed', category_color: null }),
  dueRow({ id: 'due_d1', title: 'Rake the leaves', done: true }),
  dueRow({ id: 'due_d2', title: 'Sweep the path', done: true, kind: 'subtask', parent_note_title: 'Spring list', parent_note_id: 'due_n1', note_id: 'due_n1', project_name: 'Shed', category_color: null }),
];
const DUE_LONG_ROWS: DueFixtureRow[] = [
  dueRow({ id: 'due_l1', title: 'Write the quarterly planning summary for the whole crew and every follow-up from the review', project_name: 'Quarterly planning and launch review for the whole team'.padEnd(70, 'x') }),
  dueRow({ id: 'due_l2', title: 'Check the list', kind: 'subtask', parent_note_title: 'A very long note title that goes on and on past the width of the row for sure', parent_note_id: 'due_n2', note_id: 'due_n2', project_name: 'Shed', category_color: null }),
  dueRow({ id: 'due_l3', title: 'Done and long: sweep every path in every garden on the whole property twice', done: true, project_name: 'Garden club'.padEnd(60, 'y') }),
];

/** The board, then the Desk's mocked commands for the due-today view, with the chat on `side`. */
async function openDue(page: Pg, side: Side925, rows: DueFixtureRow[], width = 1440, height = 900) {
  await openDeskPages(page, width, height);
  await page.evaluate((rows) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__due = { rows, calls: [] as Array<{ cmd: string; args: any }> };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_due_today_items') return JSON.parse(JSON.stringify(w.__due.rows));
      if (cmd === 'update_note' || cmd === 'update_subtask') {
        w.__due.calls.push({ cmd, args });
        return null;
      }
      return inner(cmd, args);
    };
  }, rows);
  await setChatSide(page, side);
  await settleDeskMotion(page);
}

async function showDue(page: Pg, date: string = DUE_DATE) {
  // The page's clock is noon on DUE_DATE, so the heading says whether `date` is today.
  await page.clock.setFixedTime(new Date(`${DUE_DATE}T12:00:00`));
  await page.evaluate(async (date) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const canvas = await load('/src/lib/stores/canvas.ts');
    canvas.canvasState.set({ view: 'due_today', data: {}, context: { date } });
  }, date);
  await expect(page.locator('[data-testid="desk-band-title"]')).toHaveText(date === DUE_DATE ? 'Due today' : 'Due');
  await expect(page.locator('[data-testid="due-today-view"]')).toBeVisible();
  await expect(page.locator('[data-testid="due-today-loading"]')).toHaveCount(0);
}

/** The view's boxes and computed styles, read in one round trip. */
async function dueBoxes(page: Pg) {
  return page.evaluate(() => {
    const r = (el: Element | null) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const num = (n: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n));
    const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-item-id]')).map((row) => {
      const q = (sel: string) => row.querySelector(sel) as HTMLElement | null;
      const name = q('.due__project-name');
      const title = q('.due__title');
      const dot = q('.due__dot');
      const cutOf = (el: HTMLElement | null) => (el ? { cut: el.scrollWidth > el.clientWidth + 1, textOverflow: getComputedStyle(el).textOverflow, title: el.getAttribute('title') } : null);
      return {
        id: row.dataset.itemId!, group: (row.closest('[data-group]') as HTMLElement).dataset.group!,
        row: r(row), check: r(q('.due__check')), title: r(title), project: r(q('.due__project')), name: r(name), dot: r(dot), pill: r(q('.due__pill')),
        titleCut: cutOf(title), nameCut: cutOf(name), noteCut: cutOf(q('.due__note')), pillScroll: q('.due__pill') ? [q('.due__pill')!.scrollWidth, q('.due__pill')!.clientWidth] : null,
        dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
      };
    });
    return {
      win: { width: window.innerWidth, height: window.innerHeight, docScroll: document.documentElement.scrollWidth },
      frame: r(document.querySelector('[data-testid="desk-frame"]')),
      band: r(document.querySelector('[data-testid="desk-band"]')),
      body: r(body), bodyScroll: [body.scrollWidth, body.clientWidth], bodyOverflowX: getComputedStyle(body).overflowX,
      bandTitle: document.querySelector('[data-testid="desk-band-title"]')?.textContent ?? null,
      bandSub: document.querySelector('[data-testid="desk-band-sub"]')?.textContent ?? null,
      pageTitle: document.querySelector('[data-testid="due-today-block"] h2')?.textContent ?? null,
      pageDate: document.querySelector('[data-testid="due-today-block"]')?.firstElementChild?.textContent ?? null,
      bandProject: ['.desk-band__dot', '[data-testid="desk-band-name"]', '[data-testid="desk-band-settings"]', '[data-testid="desk-band-new-note"]', '[data-testid="desk-band-new-sheet"]', '[data-testid="desk-band-board"]']
        .map((s) => document.querySelectorAll(s).length),
      headings: Array.from(document.querySelectorAll('[data-group] h3')).map((h) => (h.textContent ?? '').replace(/\s+/g, ' ').trim()),
      summary: document.querySelector('[data-testid="due-today-summary"]')?.textContent ?? null,
      tokens: { check: num('--due-check-size'), dot: num('--due-dot-size'), titleMin: num('--due-title-min-width'), muted: getComputedStyle(document.documentElement).getPropertyValue('--fg-4').trim(), deskMin: num('--desk-min-width') },
      rows,
    };
  });
}
type DueBoxes = Awaited<ReturnType<typeof dueBoxes>>;

/** What must hold for every row at any Desk width: whole, inside the body and the window, in order, none sideways. */
function dueRowProblems(b: DueBoxes): string[] {
  const eps = 0.5;
  const out: string[] = [];
  if (b.bodyScroll[0] > b.bodyScroll[1] + eps) out.push(`the body scrolls sideways (${b.bodyScroll[0]} > ${b.bodyScroll[1]})`);
  if (b.win.docScroll > b.win.width + eps) out.push(`the window scrolls sideways (${b.win.docScroll} > ${b.win.width})`);
  for (const r of b.rows) {
    const id = r.id;
    const parts: Array<[string, Rect925 | null]> = [['check', r.check], ['title', r.title], ['project', r.project], ['dot', r.dot], ['pill', r.pill]];
    for (const [name, box] of parts) {
      if (!box) { out.push(`${id}: no ${name}`); continue; }
      if (box.left < b.body!.left - eps || box.right > b.body!.right + eps) out.push(`${id}: ${name} is outside the body (${box.left.toFixed(1)}..${box.right.toFixed(1)} vs ${b.body!.left.toFixed(1)}..${b.body!.right.toFixed(1)})`);
      if (box.right > b.win.width + eps || box.left < -eps) out.push(`${id}: ${name} is outside the window`);
    }
    if (!r.check || !r.title || !r.project || !r.pill || !r.dot) continue;
    if (Math.abs(r.check.width - b.tokens.check) > eps || Math.abs(r.check.height - b.tokens.check) > eps) out.push(`${id}: the checkbox is ${r.check.width.toFixed(1)}x${r.check.height.toFixed(1)}, not the token ${b.tokens.check}`);
    if (Math.abs(r.dot.width - b.tokens.dot) > eps) out.push(`${id}: the dot is ${r.dot.width.toFixed(1)} wide, not the token ${b.tokens.dot}`);
    if (r.pillScroll![0] > r.pillScroll![1] + eps) out.push(`${id}: the pill is cut`);
    if (r.title.width < b.tokens.titleMin - eps) out.push(`${id}: the title has ${r.title.width.toFixed(1)}, less than --due-title-min-width ${b.tokens.titleMin}`);
    const order: Array<[string, Rect925]> = [['check', r.check], ['title', r.title], ['project', r.project], ['pill', r.pill]];
    for (let i = 1; i < order.length; i++) if (order[i - 1][1].right > order[i][1].left + eps) out.push(`${id}: ${order[i - 1][0]} overlaps ${order[i][0]}`);
  }
  return out;
}

/** The Desk body's own box. */
async function deskBody(page: Pg) {
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="desk-frame-body"]')!.getBoundingClientRect();
    return { left: b.left, top: b.top, width: b.width, height: b.height };
  });
}
type DeskBody = Awaited<ReturnType<typeof deskBody>>;

/** #1203: one band, and the frame, the band, and the body are the boxes of a page `under` the same band. */
function expectSameBand(geo: BandGeometry, body: DeskBody, under: BandGeometry, underBody: DeskBody) {
  const note = `bands ${geo.bands}, frame ${JSON.stringify(geo.frame)}, band ${JSON.stringify(geo.band)}, body ${JSON.stringify(body)}; the other page: frame ${JSON.stringify(under.frame)}, band ${JSON.stringify(under.band)}, body ${JSON.stringify(underBody)}`;
  expect(geo.bands, `one band: ${note}`).toBe(1);
  expect(sameBox(geo.frame, under.frame), `the same frame rectangle: ${note}`).toBe(true);
  expect(sameBox(geo.band, under.band), `the same band rectangle: ${note}`).toBe(true);
  expect(sameBox(body, underBody), `the same body rectangle: ${note}`).toBe(true);
}

for (const side of SIDES) {
  test(`#923 the page: All Tasks' frame and band (the title in the band, the date in the block), three groups in order with counts, every checkbox and title is the control under its centre, every row is inside the body, and the dot is the row's color (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_ROWS);
    await goToDeskPage(page, 'allTasks');
    await deskPageUp(page, 'allTasks');
    await settleDeskMotion(page);
    const tasksPage = await bandGeometry(page);
    const tasksBody = await deskBody(page);
    await showDue(page);
    await settleDeskMotion(page);
    const dueGeo = await bandGeometry(page);
    expectSameBand(dueGeo, await deskBody(page), tasksPage, tasksBody);
    const b = await dueBoxes(page);
    expect(b.bandTitle, 'the title is the band\'s').toBe('Due today');
    expect(b.pageTitle, 'and the page repeats none').toBeNull();
    expect(b.pageDate, 'the date heads the block').toBe(DUE_LABEL);
    expect(b.bandProject, 'no dot, project name, Project settings, New Note, New Sheet, or Board').toEqual([0, 0, 0, 0, 0, 0]);
    expect(b.headings, `three groups in order with their counts: ${b.headings.join(' | ')}`).toEqual(['Tasks 2', 'Task-list items 2', 'Done 2']);
    expect(b.summary).toBe('4 open, 2 done · every project');
    expect(b.bodyOverflowX, 'the body is the one scroll').not.toBe('scroll');
    const problems = dueRowProblems(b);
    expect(problems, `every row whole and inside the body: ${problems.join('; ')}`).toEqual([]);
    expect(b.rows.map((r) => `${r.group}:${r.id}`)).toEqual(['tasks:due_t2', 'tasks:due_t1', 'items:due_s1', 'items:due_s2', 'done:due_d1', 'done:due_d2']);
    // The control under the centre of each checkbox and each title is that control.
    for (const r of b.rows) {
      const hit = await page.evaluate(({ id }) => {
        const row = document.querySelector(`[data-item-id="${id}"]`) as HTMLElement;
        const at = (sel: string) => {
          const el = row.querySelector(sel) as HTMLElement;
          const bx = el.getBoundingClientRect();
          const top = document.elementFromPoint(bx.left + bx.width / 2, bx.top + bx.height / 2);
          return { same: top === el, tag: top ? `${top.tagName}.${(top as HTMLElement).className}` : null };
        };
        return { check: at('.due__check'), title: at('.due__title') };
      }, { id: r.id });
      expect(hit.check.same, `${r.id}: the checkbox is what is under its centre (${hit.check.tag})`).toBe(true);
      expect(hit.title.same, `${r.id}: the title is what is under its centre (${hit.title.tag})`).toBe(true);
    }
    // The dot's computed background is the row's color, or the muted token.
    for (const r of b.rows) {
      const want = DUE_ROWS.find((x) => x.id === r.id)!.category_color;
      const expected = want ? 'rgb(51, 102, 204)' : await page.evaluate(() => { const t = document.createElement('i'); t.style.background = 'var(--fg-4)'; document.body.appendChild(t); const c = getComputedStyle(t).backgroundColor; t.remove(); return c; });
      expect(r.dotBg, `${r.id}: the dot is ${want ?? 'the muted token'}`).toBe(expected);
    }
    // Leaving: All Tasks' band is at its usual rectangle.
    await goToDeskPage(page, 'allTasks');
    await deskPageUp(page, 'allTasks');
    const back = await bandGeometry(page);
    expect(sameBox(back.band, tasksPage.band), `All Tasks' band is back: ${JSON.stringify(back.band)} vs ${JSON.stringify(tasksPage.band)}`).toBe(true);
    expect(back.pad, `with its padding: ${back.pad} vs ${tasksPage.pad}`).toEqual(tasksPage.pad);
  });

  test(`#923 narrow: at --desk-min-width a long project name and a long title end in an ellipsis, the checkbox, dot, and pill keep their size and sit whole inside, and nothing scrolls sideways or leaves the window (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_LONG_ROWS);
    await showDue(page);
    await settleDeskMotion(page);
    const wide = await dueBoxes(page);
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    const b = await dueBoxes(page);
    const msg = `frame ${b.frame!.width.toFixed(1)} (token ${t.deskMin}), rows ${JSON.stringify(b.rows.map((r) => ({ id: r.id, title: r.title!.width, project: r.project!.width, name: r.name!.width })))}`;
    expect(b.frame!.width, `the frame is at the minimum: ${msg}`).toBeCloseTo(t.deskMin, 0);
    const problems = dueRowProblems(b);
    expect(problems, `every row fits at the minimum: ${msg}; ${problems.join('; ')}`).toEqual([]);
    for (const r of b.rows) {
      expect(r.titleCut!.cut, `${r.id}: the long title is cut (${r.title!.width.toFixed(1)} wide): ${msg}`).toBe(r.id !== 'due_l2');
      expect(r.titleCut!.textOverflow, `${r.id}: the title's text-overflow`).toBe('ellipsis');
      expect(r.nameCut!.textOverflow, `${r.id}: the project name's text-overflow`).toBe('ellipsis');
      if (r.id !== 'due_l2') expect(r.titleCut!.title, `${r.id}: the full title is in a title attribute while cut`).not.toBeNull();
    }
    const long1 = b.rows.find((r) => r.id === 'due_l1')!;
    expect(long1.nameCut!.cut, `the long project name is cut (${long1.name!.width.toFixed(1)} wide, scroll): ${msg}`).toBe(true);
    expect(long1.nameCut!.title, 'the full project name is in a title attribute while cut').not.toBeNull();
    const note = b.rows.find((r) => r.id === 'due_l2')!;
    expect(note.noteCut!.cut, `the long note title is cut: ${msg}`).toBe(true);
    // The pill, checkbox, and dot are the size they are when the Desk is wide.
    for (const r of b.rows) {
      const w = wide.rows.find((x) => x.id === r.id)!;
      expect(r.pill!.width, `${r.id}: the pill keeps its width (${w.pill!.width.toFixed(1)} wide)`).toBeCloseTo(w.pill!.width, 0);
      expect(r.check!.width, `${r.id}: the checkbox keeps its width`).toBeCloseTo(w.check!.width, 0);
      expect(r.dot!.width, `${r.id}: the dot keeps its width`).toBeCloseTo(w.dot!.width, 0);
    }
  });

  test(`#923 a tick: the checkbox calls update_note, the row moves to Done, focus is on that item's checkbox inside Done, and the frame, band, and body do not move (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_ROWS);
    await showDue(page);
    await settleDeskMotion(page);
    const before = await bandGeometry(page);
    const bodyBefore = await deskBody(page);
    expect(before.bands, `one band: ${JSON.stringify(before.band)}`).toBe(1);
    await page.locator('[data-item-id="due_t1"] input[type="checkbox"]').click();
    await expect(page.locator('[data-group="done"] [data-item-id="due_t1"]')).toBeVisible();
    const calls = await page.evaluate(() => (window as any).__due.calls);
    expect(calls, `the mocked update_note got the call: ${JSON.stringify(calls)}`).toEqual([{ cmd: 'update_note', args: { request: { note_id: 'due_t1', status: 'done' } } }]);
    await expect(page.locator('[data-group="done"] [data-item-id="due_t1"] input[type="checkbox"]')).toBeFocused();
    const active = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return { tag: el.tagName, type: (el as HTMLInputElement).type, item: el.closest('[data-item-id]')?.getAttribute('data-item-id'), group: el.closest('[data-group]')?.getAttribute('data-group') };
    });
    expect(active, 'the active element is the item\'s checkbox, inside Done').toEqual({ tag: 'INPUT', type: 'checkbox', item: 'due_t1', group: 'done' });
    const after = await bandGeometry(page);
    expect(sameBox(after.frame, before.frame), `the frame did not move: ${JSON.stringify(before.frame)} -> ${JSON.stringify(after.frame)}`).toBe(true);
    const bodyAfter = await deskBody(page);
    expect(sameBox(bodyAfter, bodyBefore), `the body did not move: ${JSON.stringify(bodyBefore)} -> ${JSON.stringify(bodyAfter)}`).toBe(true);
    expect(sameBox(after.band, before.band), `the band did not move: ${JSON.stringify(before.band)} -> ${JSON.stringify(after.band)}`).toBe(true);
    expect((await dueBoxes(page)).summary).toBe('3 open, 3 done · every project');
  });

  test(`#923 an empty day: the view opens under the band titled "Due today", "Nothing is due" once, no groups, and the same frame as every page (chat ${side})`, async ({ page }) => {
    await openDue(page, side, []);
    await goToDeskPage(page, 'allTasks');
    await deskPageUp(page, 'allTasks');
    await settleDeskMotion(page);
    const tasksPage = await bandGeometry(page);
    const tasksBody = await deskBody(page);
    await showDue(page);
    await settleDeskMotion(page);
    const geo = await bandGeometry(page);
    expectSameBand(geo, await deskBody(page), tasksPage, tasksBody);
    const b = await dueBoxes(page);
    await expect(page.locator('[data-testid="due-today-summary"]')).toHaveText('Nothing is due');
    const words = (await page.locator('[data-testid="due-today-view"]').textContent()) ?? '';
    expect(words.match(/Nothing is due/g)?.length, `said once: ${words.replace(/\s+/g, ' ').trim()}`).toBe(1);
    expect(b.headings, 'no groups').toEqual([]);
    expect(b.rows, 'no rows').toEqual([]);
    expect(b.bandTitle, 'the title is the band\'s').toBe('Due today');
  });

  test(`#923 the arrival: from the board the new body arrives with desk-arrive for the token duration, the frame and band do not move, and the same date again does not replay it (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_ROWS);
    const start = await bandGeometry(page);
    const startBody = await deskBody(page);
    const { before, held } = await arriveOn(page, 'dueToday', { holdAt: 110 });
    expect(held, 'the new body had an animation to hold').not.toBeNull();
    expect(held!.cs.animationName, 'the arrival keyframe').toBe('desk-arrive');
    expect(held!.bodies, 'one body: the old page is gone').toBe(1);
    expect(sameBox(held!.rects.frame, before.frame), 'the frame holds during').toBe(true);
    expect(sameBox(held!.rects.band, before.band), `the band holds during: ${JSON.stringify(held!.rects.band)}`).toBe(true);
    const tokens = await restingBody(page);
    expect(tokens.cls).toContain('desk-arrive');
    expect(tokens.duration, `the computed duration (${tokens.duration}) is the token (${tokens.token})`).toBe(tokens.token);
    await page.evaluate(() => (window as any).__arrival.play());
    await expect.poll(() => page.evaluate(() => (window as any).__ends), { message: 'the body\'s animationend' }).toBe(1);
    await expect(page.locator('[data-testid="due-today-view"]')).toBeVisible();
    // The same date drawn again: the same body, no new animation.
    const bodyMark = await page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      const canvas = await load('/src/lib/stores/canvas.ts');
      const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
      body.dataset.mark = 'first';
      canvas.canvasState.set({ view: 'due_today', data: {}, context: { date: '2026-12-12' } });
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const now = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
      return { same: now.dataset.mark === 'first', animations: now.getAnimations().length };
    });
    expect(bodyMark, 'the same date again keeps its body and plays nothing').toEqual({ same: true, animations: 0 });
    const end = await bandGeometry(page);
    expectSameBand(end, await deskBody(page), start, startBody);
  });
}

/** The due list's column (the shared page column, #1221), the body's, and its padding, read in one round trip. */
async function dueBlockBoxes(page: Pg) {
  return page.evaluate(() => {
    const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
    const view = document.querySelector('[data-testid="due-today-view"]') as HTMLElement;
    const block = document.querySelector('[data-testid="due-today-block"]') as HTMLElement;
    const column = block.closest('[data-testid="desk-page-column"]') as HTMLElement;
    const bodyBox = body.getBoundingClientRect();
    const blockBox = block.getBoundingClientRect();
    const left = blockBox.left - (bodyBox.left + body.clientLeft);
    const right = bodyBox.left + body.clientLeft + body.clientWidth - blockBox.right;
    return {
      left, right,
      padTop: parseFloat(getComputedStyle(column).paddingTop),
      pageWidth: (column.parentElement as HTMLElement).getBoundingClientRect().width,
      bodyWidth: body.clientWidth, bodyHeight: body.clientHeight, width: blockBox.width, blockHeight: blockBox.height,
      above: blockBox.top - (bodyBox.top + body.clientTop),
      centreOffset: (left - right) / 2,
      scroll: { top: body.scrollTop, height: body.scrollHeight, width: body.scrollWidth },
      overflow: [view, block].map((el) => [getComputedStyle(el).overflowX, getComputedStyle(el).overflowY]),
    };
  });
}
type DueBlock = Awaited<ReturnType<typeof dueBlockBoxes>>;
const dueBlockMsg = (b: DueBlock) =>
  `centre offset ${b.centreOffset.toFixed(2)}, block width ${b.width.toFixed(1)}, space above ${b.above.toFixed(1)}, padding top ${b.padTop.toFixed(1)}, page width ${b.pageWidth.toFixed(1)}, frame body height ${b.bodyHeight}, block height ${b.blockHeight.toFixed(1)}, body width ${b.bodyWidth}`;

const DUE_MANY_ROWS: DueFixtureRow[] = Array.from({ length: 40 }, (_, i) => dueRow({ id: `due_m${String(i).padStart(2, '0')}`, title: `Task number ${String(i).padStart(2, '0')}` }));

for (const side of SIDES) {
  test(`#923 block width: at 1440 by 900 it is the page rule's width and centred, the date and the checkboxes share one left edge, and every pill is inside it (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_ROWS);
    await showDue(page);
    await settleDeskMotion(page);
    const b = await dueBlockBoxes(page);
    const edges = await page.evaluate(() => {
      const block = document.querySelector('[data-testid="due-today-block"]') as HTMLElement;
      const x = (el: Element) => el.getBoundingClientRect();
      return {
        block: { left: x(block).left, right: x(block).right },
        date: x(block.firstElementChild!).left,
        checks: Array.from(block.querySelectorAll('input[type="checkbox"]')).map((c) => x(c).left),
        pills: Array.from(block.querySelectorAll('.due__pill')).map((c) => x(c).right),
      };
    });
    const msg = `${dueBlockMsg(b)}, ${JSON.stringify(edges)}`;
    expect(Math.abs(b.width - pageColumnWidth(b.pageWidth)), `the block is the rule's width: ${msg}`).toBeLessThanOrEqual(0.5);
    expect(b.width, `and under the body width: ${msg}`).toBeLessThan(b.bodyWidth);
    expect(Math.abs(b.left - b.right), `the gaps are equal: ${msg}`).toBeLessThanOrEqual(1);
    expect(edges.checks.length, msg).toBe(DUE_ROWS.length);
    for (const c of edges.checks) expect(Math.abs(c - edges.date), `one left edge: ${msg}`).toBeLessThanOrEqual(0.5);
    for (const p of edges.pills) expect(p, `the pill is inside the block: ${msg}`).toBeLessThanOrEqual(edges.block.right + 0.5);
  });

  test(`#923 block long list: 40 rows start at the top, the frame's body scrolls to the last row, and nothing inside scrolls (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_MANY_ROWS);
    await showDue(page);
    await settleDeskMotion(page);
    const b = await dueBlockBoxes(page);
    expect(Math.abs(b.above - b.padTop), `the list starts at the top, under the page's own space: ${dueBlockMsg(b)}`).toBeLessThanOrEqual(0.5);
    expect(b.scroll.height, `the body scrolls: ${dueBlockMsg(b)} ${JSON.stringify(b.scroll)}`).toBeGreaterThan(b.bodyHeight);
    for (const axis of b.overflow.flat()) expect(['auto', 'scroll'], `no inner scroll box: ${JSON.stringify(b.overflow)}`).not.toContain(axis);
    const last = await page.evaluate(() => {
      const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
      body.scrollTop = body.scrollHeight;
      const box = document.querySelector('[data-item-id="due_m39"] input') as HTMLElement;
      const r = box.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { hit: hit === box, scrollTop: body.scrollTop, bottom: r.bottom, bodyBottom: body.getBoundingClientRect().bottom };
    });
    expect(last.hit, `the last row is reachable: ${JSON.stringify(last)}; ${dueBlockMsg(b)}`).toBe(true);
    expect(last.bottom, `and inside the body: ${JSON.stringify(last)}; ${dueBlockMsg(b)}`).toBeLessThanOrEqual(last.bodyBottom + 0.5);
  });

  test(`#923 block narrow: at --desk-min-width it is the body's width, nothing scrolls sideways, and it starts at the top (chat ${side})`, async ({ page }) => {
    await openDue(page, side, DUE_ROWS.slice(0, 2));
    await showDue(page);
    await settleDeskMotion(page);
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    const b = await dueBlockBoxes(page);
    expect(b.bodyWidth, `the Desk is at its minimum: ${dueBlockMsg(b)}`).toBeLessThanOrEqual(t.deskMin);
    expect(Math.abs(b.width - pageColumnWidth(b.pageWidth)), `the column is the rule's width at the minimum: ${dueBlockMsg(b)}`).toBeLessThanOrEqual(0.5);
    expect(b.scroll.width, `nothing scrolls sideways: ${dueBlockMsg(b)}`).toBeLessThanOrEqual(b.bodyWidth);
    expect(Math.abs(b.above - b.padTop), `the list starts at the top: ${dueBlockMsg(b)}`).toBeLessThanOrEqual(0.5);
  });
}

test('#923 the minimum widths are the real boxes\' needs: --desk-min-width is at least what a due-today row measures (a long project name and a long title, kept to their ellipsis)', async ({ page }) => {
  await openDue(page, 'left', DUE_LONG_ROWS);
  await showDue(page);
  await settleDeskMotion(page);
  const t = await tokens925(page);
  const row = await narrowestFrame(page, Math.floor(t.deskMin) + 100, Math.floor(t.deskMin), async () => dueRowProblems(await dueBoxes(page)));
  console.log(`#923 measured: Desk frame: due-today row ${row.need} (below: ${row.firstProblem.join('; ')}); token desk ${t.deskMin}`);
  expect(row.need, 'a due-today row fits at some frame width').not.toBeNull();
  expect(t.deskMin, '--desk-min-width is at least what a due-today row needs').toBeGreaterThanOrEqual(row.need! - EPS925);
});

/**
 * #924 (Part of #799, spec home-views §42.14): the history chip under a reply. Real engine with the
 * mocked Tauri layer: the chat's messages, the note lookup, and the categories are answered through
 * the page's own invoke wrapper, and the session is opened with `openSessionInChat`, the app's path.
 */
const CHIP_SESSION = 'chip-session';
const CHIP_LONG_TITLE = 'Quarterly planning summary for the whole crew and every follow up';
type ChipReply = { id: string; opened: Record<string, unknown> };

const chipNote = (noteId: string, extra: Record<string, unknown> = {}) => ({
  note_id: noteId, project_id: BOARD_PROJECT_ID, project_name: 'Website Redesign', note_title: 'Saved title', ...extra,
});

async function openChips(page: Pg, side: Side925, replies: ChipReply[], opts: { chatWidth?: number; home?: boolean; content?: string; brief?: boolean } = {}) {
  if (opts.chatWidth !== undefined) {
    await page.addInitScript((w) => localStorage.setItem('pane-chat-width', String(w)), opts.chatWidth);
  }
  await page.clock.setFixedTime(new Date(`${DUE_DATE}T12:00:00`));
  await openScrollBoard(page, 1440, 900);
  await setChatSide(page, side);
  await page.evaluate(async ({ replies, session, longTitle, home, content, brief }) => {
    const w = window as any;
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    const canvas = await load('/src/lib/stores/canvas.ts');
    const open = await load('/src/lib/services/openInChat.ts');
    const inner = w.__TAURI_INTERNALS__.invoke;
    const messages = replies.map((r, i) => ({
      id: r.id, thread_id: session, role: 'assistant', content, created_at: `2026-12-12T10:${String(i).padStart(2, '0')}:00Z`,
      tool_calls: JSON.stringify([{ id: `call_${r.id}`, name: 'show_view', params: {}, opened: r.opened }]),
    }));
    const briefRow = { id: 'brief', thread_id: session, role: 'user', content: 'Pull the numbers', created_at: '2026-12-12T09:00:00Z', job_id: 'job_brief', synthetic: true };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'load_chat_messages') return [...(brief ? [briefRow] : []), ...messages].reverse();
      // The fixture's agents carry no `is_active`; an active one keeps the composer unlocked.
      if (cmd === 'get_agents') return ((await inner(cmd, args)) as any[]).map((x) => ({ ...x, is_active: true }));
      if (cmd === 'list_categories') return [{ category: 'Work', color: '#3366cc' }];
      if (cmd === 'get_due_today_items') return [];
      if (cmd === 'get_note_ref') {
        if (args.noteId === 'note_gone') throw 'Note not found';
        const long = args.noteId === 'note_long';
        const { meta } = (await inner('get_note', { noteId: long ? 'card_1' : args.noteId })) as any;
        return long ? { ...meta, title: longTitle } : meta;
      }
      return inner(cmd, args);
    };
    if (home) canvas.canvasState.set({ view: 'home', data: {}, context: {} });
    await open.openSessionInChat({
      id: session, project_id: 'workspace', title: 'Chips', origin: 'user', agent_id: 'agent-0', crew_agent_ids: null,
      created_at: '2026-12-01T10:00:00Z', last_active_at: '2026-12-01T10:00:00Z', hidden_at: null, is_active: true,
    });
    app.chatSidebarOpen.set(true);
  }, { replies, session: CHIP_SESSION, longTitle: CHIP_LONG_TITLE, home: !!opts.home, content: opts.content ?? 'Here it is.', brief: !!opts.brief });
  await expect(page.locator('button.history-chip')).toHaveCount(replies.length);
  if (!opts.home) await settleDeskMotion(page);
}

const chipOf = (page: Pg, replyId: string) => page.locator(`[data-message-id="${replyId}"] button.history-chip`);

/** The chip's boxes and state, read in one round trip. */
async function chipState(page: Pg, replyId: string) {
  return page.evaluate(async (replyId) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const app = await load('/src/lib/stores/app.ts');
    const canvas = await load('/src/lib/stores/canvas.ts');
    let thread: unknown; app.activeChatThreadId.subscribe((x: unknown) => (thread = x))();
    let desk: any; canvas.canvasState.subscribe((x: unknown) => (desk = x))();
    const chip = document.querySelector(`[data-message-id="${replyId}"] button.history-chip`) as HTMLButtonElement;
    const part = (sel: string) => chip.querySelector(sel) as HTMLElement;
    const r = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
    const label = part('.history-chip__label');
    const status = part('.history-chip__status');
    const box = chip.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      chip: r(chip), label: r(label), status: r(status), column: r(document.querySelector('.app > .chat-panel')!),
      area: r(chip.closest('.messages-area')!), message: r(chip.closest('.message')!),
      labelCut: label.scrollWidth > label.clientWidth + 1, labelTitle: label.getAttribute('title'),
      statusCut: status.scrollWidth > status.clientWidth + 1, statusText: status.textContent?.trim() ?? '',
      hitsChip: !!hit && chip.contains(hit), focused: document.activeElement === chip,
      opacity: parseFloat(getComputedStyle(chip).opacity), ariaDisabled: chip.getAttribute('aria-disabled'), disabled: chip.disabled,
      thread, view: desk.view as string, context: desk.context as Record<string, unknown>,
    };
  }, replyId);
}

for (const side of SIDES) {
  for (const chatWidth of [280, 600]) {
    test(`#924 a long name in a ${chatWidth}px chat: the chips sit inside the column, the label is cut, the status is whole, and the hit test returns the chip (chat ${side})`, async ({ page }) => {
      await openChips(page, side, [
        { id: 'm_long', opened: chipNote('note_long') },
        { id: 'm_gone', opened: chipNote('note_gone', { note_title: CHIP_LONG_TITLE }) },
      ], { chatWidth });
      await expect(chipOf(page, 'm_gone').locator('.history-chip__status')).toHaveText('No longer available');
      await expect(chipOf(page, 'm_long').locator('.history-chip__label')).toHaveText(CHIP_LONG_TITLE);
      for (const id of ['m_long', 'm_gone']) {
        await chipOf(page, id).scrollIntoViewIfNeeded();
        const s = await chipState(page, id);
        const msg = `${id}: chip ${JSON.stringify(s.chip)}, label ${s.label.width.toFixed(1)}, status ${s.status.width.toFixed(1)}, column ${JSON.stringify(s.column)}`;
        if (chatWidth === 280) expect(s.column.width, `the chat is at its minimum: ${msg}`).toBeCloseTo(280, 0);
        expect(s.chip.left, `the chip is inside the column: ${msg}`).toBeGreaterThanOrEqual(s.column.left - EPS925);
        expect(s.chip.right, `the chip is inside the column: ${msg}`).toBeLessThanOrEqual(s.column.right + EPS925);
        expect(s.chip.height, `the chip is at least its token height: ${msg}`).toBeGreaterThanOrEqual(44 - EPS925);
        if (chatWidth === 280) {
          expect(s.labelCut, `the label is cut: ${msg}`).toBe(true);
          expect(s.labelTitle, `the full name is in the title while cut: ${msg}`).toBe(CHIP_LONG_TITLE);
        }
        expect(s.statusCut, `the status is whole: ${msg}`).toBe(false);
        expect(s.status.right, `the status is inside the chip: ${msg}`).toBeLessThanOrEqual(s.chip.right + EPS925);
        expect(s.label.right, `the label is inside the chip: ${msg}`).toBeLessThanOrEqual(s.chip.right + EPS925);
        expect(s.label.width, `the label keeps room to read: ${msg}`).toBeGreaterThanOrEqual(80);
        expect(s.hitsChip, `the chip is what is under its centre: ${msg}`).toBe(true);
      }
    });
  }

  test(`#924 from Home a note chip puts the note on the Desk, keeps the session, reads Showing, and keeps focus (chat ${side})`, async ({ page }) => {
    await openChips(page, side, [{ id: 'm_note', opened: chipNote('card_3') }], { home: true });
    await expect(chipOf(page, 'm_note').locator('.history-chip__label')).toHaveText('Card 3');
    await chipOf(page, 'm_note').click();
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
    await expect(chipOf(page, 'm_note').locator('.history-chip__status')).toHaveText('Showing');
    await settleDeskMotion(page);
    const s = await chipState(page, 'm_note');
    const msg = `view ${s.view}, context ${JSON.stringify(s.context)}, session ${s.thread}, focused ${s.focused}`;
    expect([s.view, s.context.noteId], msg).toEqual(['note_editor', 'card_3']);
    expect(s.thread, `the session did not change: ${msg}`).toBe(CHIP_SESSION);
    expect(s.focused, `focus is on the chip: ${msg}`).toBe(true);
  });

  test(`#924 clicking a Showing chip starts no animation and leaves the frame where it is (chat ${side})`, async ({ page }) => {
    await openChips(page, side, [{ id: 'm_board', opened: { view: 'kanban', project_id: BOARD_PROJECT_ID } }]);
    await expect(chipOf(page, 'm_board').locator('.history-chip__status')).toHaveText('Showing');
    const before = await bandGeometry(page);
    await chipOf(page, 'm_board').click();
    await frames2(page);
    const running = await page.evaluate(() => document.getAnimations().filter((a) => {
      const t = (a.effect as KeyframeEffect | null)?.target as Element | null;
      return !!t?.closest('[data-testid="desk-frame"]') || !!t?.matches('.app > .chat-panel');
    }).map((a) => (a as CSSAnimation).animationName ?? 'transition'));
    const after = await bandGeometry(page);
    expect(running, `no animation on the Desk or chat: ${running.join(', ')}`).toEqual([]);
    expect(sameBox(after.frame, before.frame), `the frame did not move: ${JSON.stringify(before.frame)} -> ${JSON.stringify(after.frame)}`).toBe(true);
  });

  test(`#924 a board chip with a folder selects that folder's tab (chat ${side})`, async ({ page }) => {
    await openChips(page, side, [{ id: 'm_folder', opened: { view: 'kanban', project_id: BOARD_PROJECT_ID, folder_id: 'fld_1' } }]);
    await expect(chipOf(page, 'm_folder').locator('.history-chip__label')).toHaveText('Website Redesign › Launch');
    await expect(page.locator('#folder-tab-all')).toHaveAttribute('aria-selected', 'true');
    await chipOf(page, 'm_folder').click();
    await expect(page.locator('#folder-tab-fld_1')).toHaveAttribute('aria-selected', 'true');
    await expect(chipOf(page, 'm_folder').locator('.history-chip__status')).toHaveText('Showing');
  });

  test(`#924 a chip for a deleted note is dimmed and aria-disabled, a click changes nothing, and focus stays (chat ${side})`, async ({ page }) => {
    await openChips(page, side, [{ id: 'm_gone', opened: chipNote('note_gone') }]);
    await expect(chipOf(page, 'm_gone').locator('[role="status"]')).toHaveText('No longer available');
    const before = await chipState(page, 'm_gone');
    // A real mouse click: Playwright's own click would wait for an aria-disabled control to be enabled.
    await page.mouse.click(before.chip.left + before.chip.width / 2, before.chip.top + before.chip.height / 2);
    await frames2(page);
    const s = await chipState(page, 'm_gone');
    const msg = `opacity ${s.opacity}, aria-disabled ${s.ariaDisabled}, disabled ${s.disabled}, view ${before.view} -> ${s.view}, focused ${s.focused}`;
    expect(s.opacity, `dimmed: ${msg}`).toBeLessThan(1);
    expect([s.ariaDisabled, s.disabled], msg).toEqual(['true', false]);
    expect([s.view, s.context], `the Desk did not change: ${msg}`).toEqual([before.view, before.context]);
    expect(s.focused, `focus is on the chip: ${msg}`).toBe(true);
  });

  test(`#924 a chip for a past date opens that day's page (chat ${side})`, async ({ page }) => {
    await openChips(page, side, [{ id: 'm_due', opened: { view: 'due_today', date: '2026-12-07' } }]);
    await expect(chipOf(page, 'm_due').locator('.history-chip__label')).toHaveText('Due › Monday, December 7');
    await chipOf(page, 'm_due').click();
    await expect(page.locator('[data-testid="desk-band-title"]')).toHaveText('Due');
    await expect(page.locator('[data-testid="due-today-summary"]')).toHaveText('Nothing is due');
    await expect(chipOf(page, 'm_due').locator('.history-chip__status')).toHaveText('Showing');
  });
}

/**
 * #927 + #928 (Part of #799): Jobs is a page on the Desk, opened from the left menu. Real engine,
 * measured boxes. The jobs list is mocked; nothing here runs a job.
 */
const JOB_ROWS_927 = [
  { id: 'job_ok', title: 'Weekly review of every open project and everything waiting on a reply', needs_ok: true, status: 'pending', kind: 'recurring', cron: '0 16 * * 1' },
  { id: 'job_run', title: 'Morning brief', needs_ok: false, status: 'running', kind: 'recurring', cron: '0 7 * * *' },
  { id: 'job_pause', title: 'Follow-ups', needs_ok: false, status: 'paused', kind: 'recurring', cron: '0 9 * * 1-5' },
].map((j) => ({
  ...j, agent: 'Agent 1', agent_id: 'agent-0', project: 'Website Redesign', project_id: BOARD_PROJECT_ID, brief: 'Brief',
  next_run_at: '2026-12-25 16:00:00', run_at: null, missed_count: 0, started_at: null, finished_at: '2026-12-18 16:00:00', last_error: null,
  session_id: `session_${j.id}`,
}));

const jobsMenu927 = (page: Pg) => page.locator('.nav-item[title="Jobs"]');

/** Home, settled, with three jobs read into the one jobs store. */
async function startJobs927(page: Pg, side: Side925, size = { width: 1400, height: 800 }, jobRows: object[] = JOB_ROWS_927) {
  await startAtHome925(page, side, size);
  await page.evaluate(async (rows) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'list_scheduled_jobs') return rows;
      if (cmd === 'switch_session') {
        return { id: args.sessionId, project_id: rows[0].project_id, title: 'Job session', origin: 'job', agent_id: 'agent-0', crew_agent_ids: null, created_at: '2026-12-01T10:00:00Z', last_active_at: '2026-12-01T10:00:00Z', hidden_at: null, is_active: true };
      }
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/stores/jobs.ts')).refreshJobs();
  }, jobRows as any);
}

async function openJobs927(page: Pg, count = JOB_ROWS_927.length) {
  await jobsMenu927(page).click();
  // The pointer goes on into the page, as a user's does: the hovered menu overlays the Desk's left edge.
  await page.mouse.move(600, 400);
  await settled925(page, 'open');
  await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(count);
}

/** Boxes of the Jobs page: the frame, the body, the column, and each row with its parts. */
async function jobsBoxes927(page: Pg) {
  return page.evaluate(() => {
    const r = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
    const one = (sel: string) => document.querySelector(sel) as HTMLElement;
    const body = one('[data-testid="desk-frame-body"]');
    const column = one('.jobs-block').closest('[data-testid="desk-page-column"]') as HTMLElement;
    return {
      frame: r(one('[data-testid="desk-frame"]')), body: r(body), bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
      pageWidth: (column.parentElement as HTMLElement).getBoundingClientRect().width,
      column: r(one('.jobs-block')),
      rows: Array.from(document.querySelectorAll('[data-testid="scheduled-row"]')).map((row) => ({
        box: r(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth,
        parts: Array.from(row.querySelectorAll('.sc-main, .sc-r, .sc-acts')).map(r),
      })),
    };
  });
}

for (const side of SIDES) {
  test(`#927 the menu opens Jobs from Home and from a project, one centred capped column, and the menu count sits in the rail (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side);
    const badge = page.locator('[data-testid="jobs-badge"]');
    await expect(badge).toHaveText('3');
    await expect(badge).toHaveAttribute('aria-label', '3 active, 1 needs your OK');
    const rail = (await shell925(page)).rail!;
    const bb = (await badge.boundingBox())!;
    const badgeNote = `badge ${JSON.stringify(bb)}, rail ${JSON.stringify(rail)}`;
    expect(bb.x, `the count is inside the rail: ${badgeNote}`).toBeGreaterThanOrEqual(rail.left - EPS925);
    expect(bb.x + bb.width, `the count is inside the rail: ${badgeNote}`).toBeLessThanOrEqual(rail.right + EPS925);
    const icon = (await jobsMenu927(page).locator('svg').boundingBox())!;
    const covered = Math.max(0, Math.min(icon.x + icon.width, bb.x + bb.width) - Math.max(icon.x, bb.x))
      * Math.max(0, Math.min(icon.y + icon.height, bb.y + bb.height) - Math.max(icon.y, bb.y));
    expect(covered / (icon.width * icon.height), `the count leaves the stopwatch readable: icon ${JSON.stringify(icon)}, ${badgeNote}`).toBeLessThanOrEqual(0.15);
    await openJobs927(page);
    await expect(jobsMenu927(page)).toHaveClass(/active/);
    const b = await jobsBoxes927(page);
    const note = `body ${b.body.width.toFixed(1)}, page ${b.pageWidth.toFixed(1)}, column ${JSON.stringify(b.column)}`;
    expect(b.column.width, `the column is the smaller of its cap and the room less two sides: ${note}`).toBeCloseTo(pageColumnWidth(b.pageWidth), 0);
    expect(Math.abs((b.column.left - b.body.left) - (b.body.left + b.bodyClientWidth - b.column.right)), `the column is centred: ${note}`).toBeLessThanOrEqual(1);
    await go925(page, 'board');
    await settled925(page, 'open');
    await jobsMenu927(page).click();
    await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(JOB_ROWS_927.length);
  });

  test(`#927 at --desk-min-width the rows wrap whole, with no sideways scroll and no overlap (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side);
    await openJobs927(page);
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    const b = await jobsBoxes927(page);
    expect(b.frame.width, `the Desk is at its minimum: ${b.frame.width}`).toBeCloseTo(t.deskMin, 0);
    expect(b.bodyScrollWidth, `no sideways scroll: ${b.bodyScrollWidth} against ${b.bodyClientWidth}`).toBeLessThanOrEqual(b.bodyClientWidth);
    for (const [i, row] of b.rows.entries()) {
      const note = `row ${i}: ${JSON.stringify(row)}, frame ${JSON.stringify(b.frame)}`;
      expect(row.scrollWidth, `the row is not clipped: ${note}`).toBeLessThanOrEqual(row.clientWidth);
      for (const [j, part] of row.parts.entries()) {
        expect(part.left, `a part is inside its row: ${note}`).toBeGreaterThanOrEqual(row.box.left - EPS925);
        expect(part.right, `a part is inside its row: ${note}`).toBeLessThanOrEqual(row.box.right + EPS925);
        for (const other of row.parts.slice(j + 1)) expect(intersects(part, other), `parts do not overlap: ${note}`).toBe(false);
      }
    }
  });

  test(`#927 opening a job switches the chat and leaves the Desk box and page (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side);
    await openJobs927(page);
    const before = (await shell925(page)).frame!;
    await page.locator('[data-testid="scheduled-row"]').filter({ hasText: 'Morning brief' }).locator('.sc-t').click();
    await expect(page.locator('[data-testid="ss-trigger"]')).toContainText('Job session');
    await frames2(page);
    const after = (await shell925(page)).frame!;
    expect(sameBox(before, after), `the Desk did not move: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`).toBe(true);
    await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(JOB_ROWS_927.length);
  });

  test(`#927 the New job window sits inside the Desk frame, its fields and arrows inside it, and the chat stays on top of nothing (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side, { width: 1200, height: 800 });
    await openJobs927(page);
    await page.getByRole('button', { name: 'New job' }).click();
    const modal = page.locator('[data-testid="new-schedule-modal"]');
    await expect(modal).toBeVisible();
    const b = await page.evaluate(() => {
      const r = (el: Element) => { const x = el.getBoundingClientRect(); return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, width: x.width, height: x.height }; };
      const m = document.querySelector('[data-testid="new-schedule-modal"]') as HTMLElement;
      const chat = document.querySelector('.app > .chat-panel') as HTMLElement;
      const c = chat.getBoundingClientRect();
      const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      return {
        frame: r(document.querySelector('[data-testid="desk-frame"]')!), scrim: r(m.parentElement!), modal: r(m),
        sideways: m.scrollWidth - m.clientWidth, hitsChat: !!hit && chat.contains(hit),
        fields: Array.from(m.querySelectorAll('.inp, .pc')).map((el) => ({ ...r(el), tag: el.tagName, padRight: parseFloat(getComputedStyle(el).paddingRight), padLeft: parseFloat(getComputedStyle(el).paddingLeft), arrow: getComputedStyle(el).backgroundPositionX })),
      };
    });
    const note = `frame ${JSON.stringify(b.frame)}, scrim ${JSON.stringify(b.scrim)}, window ${JSON.stringify(b.modal)}`;
    const x = (await modal.locator('[aria-label="Close"] svg').boundingBox()) ?? { width: 0, height: 0 };
    expect(Math.min(x.width, x.height), `the window's X is drawn: ${JSON.stringify(x)}`).toBeGreaterThan(0);
    expect(b.hitsChat, `the chat is what is under its own centre: ${note}`).toBe(true);
    for (const k of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(b.scrim[k] - b.frame[k]), `the dim covers the frame, ${k}: ${note}`).toBeLessThanOrEqual(1);
    expect(b.modal.left >= b.frame.left && b.modal.right <= b.frame.right && b.modal.top >= b.frame.top && b.modal.bottom <= b.frame.bottom, `the window is inside the frame: ${note}`).toBe(true);
    expect(b.sideways, `the window does not scroll sideways: ${note}`).toBeLessThanOrEqual(0);
    for (const f of b.fields) {
      expect(f.left >= b.modal.left - EPS925 && f.right <= b.modal.right + EPS925, `a field is inside the window: ${JSON.stringify(f)}, ${note}`).toBe(true);
      if (f.tag === 'SELECT') {
        // Computed `right <inset>` reads "calc(100% - <inset>px)". The arrow sits at least as far in as the field's text does.
        const inset = Number(/^calc\(100% - ([\d.]+)px\)$/.exec(f.arrow)?.[1] ?? 0);
        expect(inset, `the arrow is inset from the edge: ${inset}px, ${JSON.stringify(f)}`).toBeGreaterThanOrEqual(f.padLeft);
        expect(f.padRight, `the text stops before the arrow: ${JSON.stringify(f)}`).toBeGreaterThanOrEqual(30);
      }
    }
    expect(b.fields.filter((f) => f.tag === 'SELECT').length, 'the window has selects to check').toBeGreaterThan(0);
  });

  test(`#927 When draws the same chevron as Project and Agent, inset inside its field (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side, { width: 1200, height: 800 });
    await openJobs927(page);
    await page.getByRole('button', { name: 'New job' }).click();
    await expect(page.locator('[data-testid="new-schedule-modal"]')).toBeVisible();
    const b = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="new-schedule-modal"]') as HTMLElement;
      const shape = (svg: Element) => {
        const p = svg.querySelector('path')!;
        return ['width', 'height'].map((a) => `${a}=${svg.getAttribute(a)}`)
          .concat(['d', 'fill', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].map((a) => `${a}=${p.getAttribute(a) ?? svg.getAttribute(a)}`))
          .join(' | ');
      };
      const select = m.querySelector('[data-testid="frequency-select"]') as HTMLElement;
      const uri = /url\("data:image\/svg\+xml,(.*)"\)/.exec(getComputedStyle(select).backgroundImage)?.[1] ?? '';
      const drawn = new DOMParser().parseFromString(decodeURIComponent(uri), 'image/svg+xml').documentElement;
      const others = Array.from(m.querySelectorAll('.dropdown-arrow svg'));
      return {
        when: shape(drawn),
        whenStroke: drawn.querySelector('path')?.getAttribute('stroke') ?? null,
        others: others.map(shape),
        otherColors: others.map((el) => getComputedStyle(el.parentElement!).color),
      };
    });
    expect(b.others.length, 'Project and Agent each draw a chevron').toBe(2);
    for (const other of b.others) expect(b.when, "When's arrow is the chevron the other two fields draw").toBe(other);
    for (const color of b.otherColors) expect(b.whenStroke?.replace(/\s/g, ''), "in the other chevrons' color").toBe(color.replace(/\s/g, ''));
  });

  test(`#927 every row is two tiers: the pill on the name's line, the times and buttons below, rows of one height (chat ${side})`, async ({ page }) => {
    // Same words on every row, so only the status and the times differ.
    const same = { ...JOB_ROWS_927[1], needs_ok: false, status: 'pending' };
    const rows = [
      { ...same, id: 'two_ok', needs_ok: true },
      { ...same, id: 'two_run', status: 'running', next_run_at: null, finished_at: null },
      { ...same, id: 'two_pause', status: 'paused' },
      { ...same, id: 'two_on' },
      { ...same, id: 'two_done', status: 'done', kind: 'once', cron: null, next_run_at: null },
      { ...same, id: 'two_failed', status: 'failed', kind: 'once', cron: null, next_run_at: null, finished_at: null },
    ];
    await startJobs927(page, side, { width: 1440, height: 900 }, rows);
    await setMenuPinned(page, true);
    await openJobs927(page, 4);

    const measure = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="scheduled-row"]')).map((row) => {
      const box = (sel: string) => { const b = row.querySelector(sel)!.getBoundingClientRect(); return { top: Math.round(b.top * 10) / 10, bottom: Math.round(b.bottom * 10) / 10 }; };
      const range = document.createRange();
      range.selectNodeContents(row.querySelector('.sc-t')!);
      const line = range.getClientRects()[0];
      return {
        id: (row as HTMLElement).dataset.jobId!, height: Math.round(row.getBoundingClientRect().height * 10) / 10,
        nameLine: { top: line.top, bottom: line.bottom }, pill: box('.st'), main: box('.sc-main'), times: box('.sc-r'), acts: box('.sc-acts'),
      };
    }));

    const check = async (where: string, sideBySide: boolean) => {
      const measured = await measure();
      for (const r of measured) {
        const note = `${where}, ${r.id}: ${JSON.stringify(r)}`;
        const pillMiddle = (r.pill.top + r.pill.bottom) / 2;
        expect(pillMiddle > r.nameLine.top && pillMiddle < r.nameLine.bottom, `the pill is on the name's line: ${note}`).toBe(true);
        expect(r.times.top, `Next and Last are on the second tier: ${note}`).toBeGreaterThanOrEqual(r.main.bottom - EPS925);
        expect(r.acts.top, `the buttons are on the second tier: ${note}`).toBeGreaterThanOrEqual(r.main.bottom - EPS925);
        if (sideBySide) expect(r.acts.top < r.times.bottom && r.times.top < r.acts.bottom, `times and buttons share the second tier: ${note}`).toBe(true);
      }
      const heights = measured.map((r) => r.height);
      expect(Math.max(...heights) - Math.min(...heights), `rows are one height, ${where}: ${JSON.stringify(measured.map((r) => [r.id, r.height]))}`).toBeLessThanOrEqual(1);
    };

    await check('1440 wide, menu pinned, Active', true);
    await page.getByRole('tab', { name: /Done/ }).click();
    await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(2);
    await check('1440 wide, menu pinned, Done', true);
    await page.getByRole('tab', { name: /Active/ }).click();
    await setMenuPinned(page, false);
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    await check(`the Desk's narrowest (${t.deskMin}), Active`, false);
  });

  test(`#1200 a job waiting for your OK says so in the warning colour: running, with its accent edge kept, and stopped on Done (chat ${side})`, async ({ page }) => {
    const waiting = { ...JOB_ROWS_927[1], needs_ok: true };
    const rows = [
      { ...waiting, id: 'ok_running', status: 'running' },
      // #1216: a one-time job that failed with an open request waits in Active, so Done's row is one the user stopped.
      { ...waiting, id: 'ok_stopped', status: 'stopped', kind: 'once', cron: null, next_run_at: null },
    ];
    await startJobs927(page, side, { width: 1440, height: 900 }, rows);
    await openJobs927(page, 1);
    const read = (id: string) => page.evaluate((id) => {
      const row = document.querySelector(`[data-job-id="${id}"]`) as HTMLElement;
      const token = (name: string) => {
        const t = document.createElement('i');
        t.style.color = `var(${name})`;
        row.appendChild(t);
        const c = getComputedStyle(t).color;
        t.remove();
        return c;
      };
      const pill = row.querySelector('.st') as HTMLElement;
      return {
        words: (pill.textContent ?? '').replace(/\s+/g, ' ').trim(), pill: getComputedStyle(pill).color,
        // #1242: the edge is the stripe in the page's side room (::before), no longer a border on the row.
        edge: getComputedStyle(row, '::before').backgroundColor, edgeWidth: parseFloat(getComputedStyle(row, '::before').width),
        accent: token('--accent'), warning: token('--status-warning'), review: !!row.querySelector('button.review'),
      };
    }, id);

    const running = await read('ok_running');
    const runNote = `running row ${JSON.stringify(running)}`;
    expect(running.words, runNote).toBe('Needs your OK');
    expect(running.pill, `the pill is the warning colour: ${runNote}`).toBe(running.warning);
    expect(running.edgeWidth, `there is a left edge: ${runNote}`).toBeGreaterThan(0);
    expect(running.edge, `the left edge stays the accent colour: ${runNote}`).toBe(running.accent);
    expect(running.review, runNote).toBe(true);

    await page.getByRole('tab', { name: /Done/ }).click();
    await expect(page.locator('[data-job-id="ok_stopped"]')).toBeVisible();
    const stopped = await read('ok_stopped');
    const stopNote = `stopped Done row ${JSON.stringify(stopped)}`;
    expect(stopped.words, stopNote).toBe('Needs your OK');
    expect(stopped.pill, `the pill is the warning colour: ${stopNote}`).toBe(stopped.warning);
    expect(stopped.review, stopNote).toBe(true);
  });

  test(`#1219 a blocked finished job: first in Active in the warning colour, Dismiss moves it to Done, the count drops, also at the Desk's narrowest (chat ${side})`, async ({ page }) => {
    const plain = { ...JOB_ROWS_927[1], status: 'pending' };
    const rows = [
      { ...plain, id: 'soon', title: 'Morning brief' },
      { ...plain, id: 'missed', title: 'Follow-ups', missed_count: 2 },
      { ...plain, id: 'blocked', title: 'Water the plants', status: 'done', kind: 'once', cron: null, run_at: '2026-12-22T14:12', next_run_at: '2026-12-22 19:12:00', blocked: true, waiting_on_you: true },
    ];
    await startJobs927(page, side, { width: 1440, height: 900 }, rows);
    // Dismiss closes the request, so the next read of the list no longer says the job waits.
    await page.evaluate((all) => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__dismissed = [];
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'consent_dismiss_blocked') { w.__dismissed.push(args.jobId); return null; }
        if (cmd === 'list_scheduled_jobs') return all.map((r: any) => (w.__dismissed.includes(r.id) ? { ...r, blocked: false, waiting_on_you: false } : r));
        return inner(cmd, args);
      };
    }, rows as any);
    const badge = page.locator('[data-testid="jobs-badge"]');
    await expect(badge).toHaveText('3');
    await expect(badge).toHaveAttribute('aria-label', '3 active, 0 need your OK, 1 blocked');
    await openJobs927(page, 3);

    const read = () => page.evaluate(() => {
      const token = (name: string, prop: 'color' | 'backgroundColor') => {
        const t = document.createElement('i');
        t.style[prop] = `var(${name})`;
        document.body.appendChild(t);
        const c = getComputedStyle(t)[prop];
        t.remove();
        return c;
      };
      const row = document.querySelector('[data-job-id="blocked"]') as HTMLElement;
      const pill = row.querySelector('.st') as HTMLElement;
      return {
        order: Array.from(document.querySelectorAll('[data-testid="scheduled-row"]')).map((r) => (r as HTMLElement).dataset.jobId),
        words: (pill.textContent ?? '').replace(/\s+/g, ' ').trim(), pill: getComputedStyle(pill).color, warning: token('--status-warning', 'color'),
        count: getComputedStyle(document.querySelector('[data-testid="jobs-badge"]')!).backgroundColor, amber: token('--status-warning', 'backgroundColor'),
        note: !!row.querySelector('[data-testid="blocked-note"]'),
        buttons: Array.from(row.querySelectorAll('button')).map((b) => b.getAttribute('title') ?? b.textContent!.trim()),
        controls: Array.from(row.querySelectorAll('.sc-acts button, .sc-acts .lnk')).map((el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; }),
      };
    });
    const check = async (where: string) => {
      const r = await read();
      const note = `${where}: ${JSON.stringify(r)}`;
      expect(r.order, `blocked comes before missed and the rest: ${note}`).toEqual(['blocked', 'missed', 'soon']);
      expect(r.words, note).toBe('Blocked');
      expect(r.pill, `the pill is the warning colour: ${note}`).toBe(r.warning);
      expect(r.count, `the menu's count is amber: ${note}`).toBe(r.amber);
      expect(r.note, note).toBe(true);
      expect(r.buttons, note).toEqual(['Run now', 'Edit', 'Dismiss', 'Delete (removes job and session)']);
      const b = await jobsBoxes927(page);
      expect(b.bodyScrollWidth, `no sideways scroll, ${where}: ${b.bodyScrollWidth} against ${b.bodyClientWidth}`).toBeLessThanOrEqual(b.bodyClientWidth);
      const box = b.rows[0].box;
      for (const [i, c] of r.controls.entries()) {
        expect(c.left >= box.left - EPS925 && c.right <= box.right + EPS925 && c.bottom <= box.bottom + EPS925, `control ${i} is inside its row ${JSON.stringify(box)}: ${note}`).toBe(true);
        for (const other of r.controls.slice(i + 1)) expect(intersects(c, other), `controls do not overlap: ${note}`).toBe(false);
      }
      expect((await topmostAtCentre(page.locator('[data-testid="dismiss-btn"]'))).ok, `Dismiss is what shows at its centre, ${where}`).toBe(true);
    };
    await check('1440 wide');
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    await check(`the Desk's narrowest (${t.deskMin})`);

    const session = await page.locator('[data-testid="ss-trigger"]').textContent();
    await page.locator('[data-testid="dismiss-btn"]').click();
    await expect(page.locator('[data-job-id="blocked"]')).toHaveCount(0);
    await expect(badge).toHaveText('2');
    await expect(badge).toHaveAttribute('aria-label', '2 active, 0 need your OK');
    expect(await page.evaluate(() => (window as any).__dismissed), 'one click, one call, for this job').toEqual(['blocked']);
    expect(await page.locator('[data-testid="ss-trigger"]').textContent(), 'Dismiss does not open the session').toBe(session);
    await page.getByRole('tab', { name: /Done/ }).click();
    await expect(page.locator('[data-job-id="blocked"] .st')).toHaveText('Completed');
    await expect(page.locator('[data-job-id="blocked"] button')).toHaveCount(1);
  });

  test(`#1219 a failed one-time job: in Active in the warning colour, Dismiss moves it to Done, the count drops (chat ${side})`, async ({ page }) => {
    const plain = { ...JOB_ROWS_927[1], status: 'pending' };
    const rows = [
      { ...plain, id: 'soon', title: 'Morning brief' },
      { ...plain, id: 'missed', title: 'Follow-ups', missed_count: 2 },
      { ...plain, id: 'again', title: 'Weekly review', failure: 'timed_out' },
      { ...plain, id: 'failed', title: 'Water the plants', status: 'failed', kind: 'once', cron: null, run_at: '2026-12-22T14:12', next_run_at: '2026-12-22 19:12:00', failure: 'not_done', waiting_on_you: true },
    ];
    await startJobs927(page, side, { width: 1440, height: 900 }, rows);
    // Dismiss clears the mark, so the next read of the list no longer says the job waits.
    await page.evaluate((all) => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__dismissed = [];
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'consent_dismiss_blocked') { w.__dismissed.push(args.jobId); return null; }
        if (cmd === 'list_scheduled_jobs') return all.map((r: any) => (w.__dismissed.includes(r.id) ? { ...r, failure: null, waiting_on_you: false } : r));
        return inner(cmd, args);
      };
    }, rows as any);
    const badge = page.locator('[data-testid="jobs-badge"]');
    await expect(badge).toHaveText('4');
    await expect(badge).toHaveAttribute('aria-label', '4 active, 0 need your OK, 2 failed');
    await openJobs927(page, 4);

    const read = (id: string) => page.evaluate((id) => {
      const row = document.querySelector(`[data-job-id="${id}"]`) as HTMLElement;
      const token = (name: string, prop: 'color' | 'backgroundColor') => {
        const t = document.createElement('i');
        t.style[prop] = `var(${name})`;
        document.body.appendChild(t);
        const c = getComputedStyle(t)[prop];
        t.remove();
        return c;
      };
      const box = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      const pill = row.querySelector('.st') as HTMLElement;
      const note = row.querySelector('[data-testid="failure-note"]');
      return {
        words: (pill.textContent ?? '').replace(/\s+/g, ' ').trim(), pill: getComputedStyle(pill).color,
        warning: token('--status-warning', 'color'), danger: token('--status-danger', 'color'),
        // #1242: the edge is the stripe in the page's side room (::before), no longer a border on the row.
        edge: getComputedStyle(row, '::before').backgroundColor,
        count: getComputedStyle(document.querySelector('[data-testid="jobs-badge"]')!).backgroundColor, amber: token('--status-warning', 'backgroundColor'),
        note: note?.textContent?.trim() ?? null, row: box(row),
        boxes: [...Array.from(row.querySelectorAll('.sc-acts button, .sc-acts .lnk')), ...(note ? [note] : [])].map(box),
        buttons: Array.from(row.querySelectorAll('button')).map((b) => b.getAttribute('title') ?? b.textContent!.trim()),
      };
    }, id);
    const check = async (where: string) => {
      const order = await page.locator('[data-testid="scheduled-row"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.jobId));
      expect(order.slice(0, 2).sort(), `failed jobs come before missed and the rest, ${where}`).toEqual(['again', 'failed']);
      expect(order.slice(2), where).toEqual(['missed', 'soon']);
      for (const [id, line, buttons] of [
        ['failed', 'The agent said it could not do this. Open the session to see why.', ['Run now', 'Edit', 'Dismiss', 'Delete (removes job and session)']],
        ['again', 'The run stopped because nothing happened for too long.', ['Run now', 'Edit', 'Pause', 'Dismiss', 'Delete']],
      ] as const) {
        const r = await read(id);
        const note = `${id}, ${where}: ${JSON.stringify(r)}`;
        expect(r.words, note).toBe('Failed');
        expect(r.pill, `the pill is the warning colour: ${note}`).toBe(r.warning);
        expect(r.edge, `no red edge: ${note}`).not.toBe(r.danger);
        // Only the still-scheduled row has an edge; a finished one waiting in Active has none.
        if (id === 'again') expect(r.edge, `the amber edge: ${note}`).toBe(r.warning);
        expect(r.count, `the menu's count is amber: ${note}`).toBe(r.amber);
        expect(r.note, note).toBe(line);
        expect(r.buttons, note).toEqual(buttons);
        for (const [i, c] of r.boxes.entries()) {
          expect(c.left >= r.row.left - EPS925 && c.right <= r.row.right + EPS925 && c.bottom <= r.row.bottom + EPS925, `control or line ${i} is inside its row: ${note}`).toBe(true);
          for (const other of r.boxes.slice(i + 1)) expect(intersects(c, other), `controls and line do not overlap: ${note}`).toBe(false);
        }
      }
      const b = await jobsBoxes927(page);
      expect(b.bodyScrollWidth, `no sideways scroll, ${where}: ${b.bodyScrollWidth} against ${b.bodyClientWidth}`).toBeLessThanOrEqual(b.bodyClientWidth);
    };
    await check('1440 wide');
    const t = await tokens925(page);
    await setFrameWidth(page, t.deskMin);
    await check(`the Desk's narrowest (${t.deskMin})`);

    await page.locator('[data-job-id="failed"] [data-testid="dismiss-btn"]').click();
    await expect(page.locator('[data-job-id="failed"]')).toHaveCount(0);
    await expect(badge).toHaveText('3');
    await expect(badge).toHaveAttribute('aria-label', '3 active, 0 need your OK, 1 failed');
    expect(await page.evaluate(() => (window as any).__dismissed), 'one click, one call, for this job').toEqual(['failed']);
    await page.getByRole('tab', { name: /Done/ }).click();
    const done = await read('failed');
    expect([done.words, done.pill, done.note], JSON.stringify(done)).toEqual(['Failed', done.danger, null]);
    await expect(page.locator('[data-job-id="failed"] button')).toHaveCount(1);
  });
}

/**
 * #926 (part of #799): the "Chat side" setting is the first way a user reaches the chat on the right,
 * so what the chat opens must fit there at the window's real minimum (900 by 600): the session list and
 * the New session window, and the Jobs page's New job window beside it. Each is whole inside the window
 * and on top at its four corners (`popupFit`).
 */
test('#926 chat on the right at 900 by 600: the session list and the New session window are inside the window and on top', async ({ page }) => {
  await openDeskNote(page, { width: 900, height: 600 }, {});
  await setChatSide(page, 'right');
  await frames2(page);
  // The shared fixture's agents are not connected, so the New session window would refuse to open.
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_agents') {
        return [{ id: 'agent-0', name: 'Agent 1', slug: 'agent-0', role: 'main', is_default: true, is_active: true,
          runtime_type: 'mock', runtime_ref: null, model: 'mock/model-0', workspace_path: '', config_json: '{}', source: 'local', created_at: '', updated_at: '' }];
      }
      if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] }];
      return inner(cmd, args);
    };
  });
  const s = await shell925(page);
  expect(s.folded, `the chat is open: ${JSON.stringify(s.chat)}`).toBe(false);
  expect(s.frame!.right, `the chat is right of the Desk: ${JSON.stringify({ frame: s.frame, chat: s.chat })}`).toBeLessThanOrEqual(s.chat!.left + EPS925);

  await page.locator('[data-testid="ss-trigger"]').click();
  const list = page.locator('[data-testid="ss-panel"]');
  await expect(list).toBeVisible();
  const l = await popupFit(list);
  expect(l.inside, `the session list is inside the window: ${JSON.stringify(l)}`).toBe(true);
  expect(l.corners, `the session list is on top at its four corners: ${JSON.stringify(l)}`).toEqual([true, true, true, true]);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  await page.locator('[data-testid="ss-new-line"]').click();
  const sheet = page.locator('[data-testid="ns-sheet"]');
  await expect(sheet).toBeVisible();
  const n = await popupFit(sheet);
  expect(n.inside, `the New session window is inside the window: ${JSON.stringify(n)}`).toBe(true);
  expect(n.corners, `the New session window is on top at its four corners: ${JSON.stringify(n)}`).toEqual([true, true, true, true]);
});

test('#926 chat on the right at 900 by 600: the New job window is inside the window and on top', async ({ page }) => {
  await startJobs927(page, 'right', { width: 900, height: 600 });
  await openJobs927(page);
  await page.getByRole('button', { name: 'New job' }).click();
  const modal = page.locator('[data-testid="new-schedule-modal"]');
  await expect(modal).toBeVisible();
  const m = await popupFit(modal);
  expect(m.inside, `the New job window is inside the window: ${JSON.stringify(m)}`).toBe(true);
  expect(m.corners, `the New job window is on top at its four corners: ${JSON.stringify(m)}`).toEqual([true, true, true, true]);
});

test('#926 Settings, Appearance: the Chat side select is as wide as the Theme select, and neither cuts its longest choice', async ({ page }) => {
  await openDeskNote(page, { width: 900, height: 600 }, {});
  await page.locator('.nav-item[title="Settings"]').click();
  await expect(page.locator('select[aria-label="Chat side"]')).toBeVisible();
  const widths = await page.evaluate(() => {
    const select = (label: string) => Array.from(document.querySelectorAll('.form-row'))
      .find((r) => r.querySelector('.form-row-label')?.textContent === label)!.querySelector('select')!;
    const measure = (el: HTMLSelectElement) => {
      const width = el.getBoundingClientRect().width;
      const before = el.style.width;
      el.style.width = 'max-content';
      const content = el.getBoundingClientRect().width;
      el.style.width = before;
      return { width, content };
    };
    return { theme: measure(select('Theme')), chatSide: measure(select('Chat side')) };
  });
  const note = JSON.stringify(widths);
  expect(Math.abs(widths.theme.width - widths.chatSide.width), `the two selects are one width: ${note}`).toBeLessThanOrEqual(EPS925);
  expect(widths.theme.width, `Theme holds its longest choice: ${note}`).toBeGreaterThanOrEqual(widths.theme.content - EPS925);
  expect(widths.chatSide.width, `Chat side holds its longest choice: ${note}`).toBeGreaterThanOrEqual(widths.chatSide.content - EPS925);
});

/**
 * #1187 (part of #799): a Desk change leaves the chat where the user was reading. Real engine. The
 * end scroll of the panel is a 50ms timeout, so what is waited for is the app's own event and then
 * that timeout having run (counted through a wrapper on `setTimeout`), never a delay of the test's.
 */
const PARAGRAPH = 'The plan has a few parts, and each one depends on the last, so it is worth reading them in order before anything changes. '.repeat(3).trim();
const OLD = 'm_4';
const olderReplies = () => Array.from({ length: 16 }, (_, i) => ({ id: `m_${i}`, opened: chipNote('card_3') }));

async function openLongChat(page: Pg, side: Side925, home: boolean) {
  await page.addInitScript(() => {
    const w = window as any;
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    w.__endScrolls = new Set();
    w.setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== 50) return set(fn, ms, ...rest);
      const id: number = set(() => { w.__endScrolls.delete(id); fn(...rest); }, ms);
      w.__endScrolls.add(id);
      return id;
    };
    w.clearTimeout = (id: number) => { w.__endScrolls.delete(id); clear(id); };
  });
  await openChips(page, side, olderReplies(), { home, content: PARAGRAPH });
  // Chrome's own scroll anchoring is switched off, so only the panel can hold the place: WebKit, which
  // the Mac app and CI run, is not counted on to do it.
  await page.addStyleTag({ content: '.messages-area { overflow-anchor: none !important; }' });
  // The composer has the open session, so its row has its final height before the test scrolls.
  await expect(page.locator('.ss-name')).toHaveText('Chips');
  // Home was reached from a board: the Desk has left and the chat's own width glide has ended.
  if (home) await expect.poll(() => page.evaluate(() => {
    const app = document.querySelector('.app') as HTMLElement;
    return app.dataset.desk === 'closed' && !app.dataset.deskGlide && document.querySelector('.app > .chat-panel')!.getAnimations().length === 0;
  }), { message: 'Home is at rest' }).toBe(true);
  await chatAtRest(page);
  await page.evaluate(() => {
    const w = window as any;
    w.__navs = 0;
    window.addEventListener('pane-navigation-complete', () => { w.__navs++; });
  });
}

/** No end scroll is pending, and the frame's layout and observers have run. */
async function chatAtRest(page: Pg) {
  await expect.poll(() => page.evaluate(() => (window as any).__endScrolls.size), { message: 'the end scroll has run' }).toBe(0);
  await frames2(page);
}

/** After a click that changes the Desk: the chat has had the new page of messages, and everything has settled. */
async function deskChanged(page: Pg) {
  await expect.poll(() => page.evaluate(() => (window as any).__navs), { message: 'the chat got the Desk change' }).toBeGreaterThan(0);
  await settleDeskMotion(page);
  await chatAtRest(page);
  await page.evaluate(() => { (window as any).__navs = 0; });
}

/** The list, one reply's chip, and the first message showing, all against the top of the list. */
async function readingPlace(page: Pg, replyId = OLD, firstId: string | null = null) {
  return page.evaluate(([replyId, firstId]) => {
    const area = document.querySelector('.messages-area') as HTMLElement;
    const box = area.getBoundingClientRect();
    const rows = Array.from(area.children) as HTMLElement[];
    const first = firstId ? area.querySelector(`[data-message-id="${firstId}"]`) as HTMLElement : rows.find((r) => r.getBoundingClientRect().bottom > box.top)!;
    const chip = area.querySelector(`[data-message-id="${replyId}"] button.history-chip`)!.getBoundingClientRect();
    return {
      scrollTop: area.scrollTop, fromEnd: area.scrollHeight - area.scrollTop - area.clientHeight, width: area.clientWidth, height: area.clientHeight,
      chipTop: chip.top - box.top, chipBottom: chip.bottom - box.top,
      firstId: first.dataset.messageId!, firstTop: first.getBoundingClientRect().top - box.top,
    };
  }, [replyId, firstId] as const);
}

/** Scroll the list, as the wheel would, so the older reply's chip sits `below` px under the top. */
async function readOlder(page: Pg, below: number) {
  await page.evaluate(([id, below]) => {
    const area = document.querySelector('.messages-area') as HTMLElement;
    const chip = area.querySelector(`[data-message-id="${id}"] button.history-chip`)!;
    area.scrollTop += chip.getBoundingClientRect().top - area.getBoundingClientRect().top - (below as number);
  }, [OLD, below] as const);
  await frames2(page);
}

const menuItem = (page: Pg, title: string) => page.locator(`.nav-item[title="${title}"]`);

for (const side of SIDES) {
  test(`#1187 on a page, a history chip and a menu item leave the chat scrolled where it was (chat ${side})`, async ({ page }) => {
    await openLongChat(page, side, false);
    await readOlder(page, 200);
    const before = await readingPlace(page);
    await chipOf(page, OLD).click();
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
    await deskChanged(page);
    const chip = await readingPlace(page);
    expect(Math.abs(chip.scrollTop - before.scrollTop), `chip click: scrollTop ${before.scrollTop} -> ${chip.scrollTop}, ${chip.fromEnd} from the end`).toBeLessThanOrEqual(1);
    await menuItem(page, 'All Tasks').click();
    await page.mouse.move(700, 450);
    await deskChanged(page);
    const menu = await readingPlace(page);
    expect(Math.abs(menu.scrollTop - before.scrollTop), `menu click: scrollTop ${before.scrollTop} -> ${menu.scrollTop}, ${menu.fromEnd} from the end`).toBeLessThanOrEqual(1);
  });

  test(`#1187 from Home, a chip low on an older reply stays where it was while the chat narrows (chat ${side})`, async ({ page }) => {
    await openLongChat(page, side, true);
    const height = (await readingPlace(page)).height;
    await readOlder(page, height - 80);
    // Any scroll a click makes of its own happens now, not between the two measurements.
    await chipOf(page, OLD).hover();
    await chatAtRest(page);
    const before = await readingPlace(page);
    await chipOf(page, OLD).click();
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
    await deskChanged(page);
    const after = await readingPlace(page);
    const note = `list ${before.width} -> ${after.width} wide, chip ${before.chipTop.toFixed(1)} -> ${after.chipTop.toFixed(1)} of ${after.height}, scrollTop ${before.scrollTop} -> ${after.scrollTop}`;
    expect(after.width, `the chat narrowed: ${note}`).toBeLessThan(before.width - 100);
    expect(after.chipTop, `the chip is in view: ${note}`).toBeGreaterThanOrEqual(-EPS925);
    expect(after.chipBottom, `the chip is in view: ${note}`).toBeLessThanOrEqual(after.height + EPS925);
    expect(Math.abs(after.chipTop - before.chipTop), `the chip did not move: ${note}`).toBeLessThanOrEqual(2);
  });

  test(`#1187 from Home at the newest message, opening a view keeps the chat at the newest message (chat ${side})`, async ({ page }) => {
    await openLongChat(page, side, true);
    const before = await readingPlace(page);
    expect(before.fromEnd, 'the chat starts at the end').toBeLessThanOrEqual(2);
    await menuItem(page, 'All Tasks').click();
    await page.mouse.move(700, 450);
    await deskChanged(page);
    const after = await readingPlace(page);
    const note = `list ${before.width} -> ${after.width} wide, ${after.fromEnd} from the end`;
    expect(after.width, `the chat narrowed: ${note}`).toBeLessThan(before.width - 100);
    expect(after.fromEnd, `still at the end: ${note}`).toBeLessThanOrEqual(2);
  });

  test(`#1187 from Home, scrolled up, the first message showing stays put as the chat narrows and as it widens again (chat ${side})`, async ({ page }) => {
    await openLongChat(page, side, true);
    await readOlder(page, 150);
    const before = await readingPlace(page);
    await menuItem(page, 'All Tasks').click();
    await page.mouse.move(700, 450);
    await deskChanged(page);
    const narrow = await readingPlace(page, OLD, before.firstId);
    const note = `${before.firstId} at ${before.firstTop.toFixed(1)} -> ${narrow.firstTop.toFixed(1)}, list ${before.width} -> ${narrow.width}`;
    expect(narrow.width, `the chat narrowed: ${note}`).toBeLessThan(before.width - 100);
    expect(Math.abs(narrow.firstTop - before.firstTop), `the first message held its place: ${note}`).toBeLessThanOrEqual(2);
    await menuItem(page, 'Home').click();
    await page.mouse.move(700, 450);
    await expect.poll(async () => (await readingPlace(page)).width, { message: 'the chat widened again' }).toBe(before.width);
    await chatAtRest(page);
    const wide = await readingPlace(page, OLD, before.firstId);
    expect(Math.abs(wide.firstTop - before.firstTop), `back on Home: ${before.firstTop.toFixed(1)} -> ${wide.firstTop.toFixed(1)}`).toBeLessThanOrEqual(2);
  });
}

/**
 * #1195 (part of #799): the New session window and its dim cover the chat column only; the Desk and
 * the menu stay usable.
 */
async function connectAgents(page: Pg) {
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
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
  });
}

/** The window, its dim, the chat column, and what is under a point on the Desk and on the menu. */
async function sheetBoxes(page: Pg) {
  return page.evaluate(() => {
    const one = (sel: string) => document.querySelector(sel) as HTMLElement | null;
    const r = (el: Element) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; };
    const under = (el: Element | null, owner: string) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest(owner);
    };
    const sheet = one('[data-testid="ns-sheet"]')!;
    return {
      column: r(one('.app > .chat-panel')!), sheet: r(sheet), scrim: r(one('[data-testid="ns-scrim"]')!),
      scrollWidth: sheet.scrollWidth, clientWidth: sheet.clientWidth,
      deskUnder: under(one('[data-testid="desk-frame"]'), '[data-testid="desk-frame"]'),
      menuUnder: under(one('.nav-item[title="Jobs"]'), '.sidebar'),
    };
  });
}

async function expectSheetInColumn(page: Pg) {
  const b = await sheetBoxes(page);
  const note = JSON.stringify(b);
  expect(inside(b.sheet, b.column), `the window is inside the chat column: ${note}`).toBe(true);
  expect(inside(b.scrim, b.column), `the dim is inside the chat column: ${note}`).toBe(true);
  expect(inside(b.column, b.scrim), `the dim covers the whole chat column: ${note}`).toBe(true);
  expect(b.sheet.width, `the window is 620 wide, or the column less 8 each side if that is narrower: ${note}`).toBeCloseTo(Math.min(620, b.column.width - 16), 0);
  expect(Math.min(b.sheet.x - b.column.x, b.column.x + b.column.width - (b.sheet.x + b.sheet.width)), `the window keeps its gap from the column's edges: ${note}`).toBeGreaterThanOrEqual(8 - EPS925);
  expect(b.scrollWidth, `nothing is wider than the window: ${note}`).toBeLessThanOrEqual(b.clientWidth);
  expect(b.menuUnder, `the menu is under the pointer on the menu: ${note}`).toBe(true);
  // Each captain's row holds its own name, badge, and model: nothing spills out of it.
  const spill = await page.evaluate(() => Array.from(document.querySelectorAll('.ns-ag')).map((row) => {
    const r = row.getBoundingClientRect();
    const t = row.querySelector('.ns-ag-t')!.getBoundingClientRect();
    return { row: Math.round(r.height), text: Math.round(t.height), over: Math.max(r.top - t.top, t.bottom - r.bottom) };
  }));
  expect(Math.max(...spill.map((x) => x.over)), `every captain row holds its text: ${JSON.stringify(spill)}`).toBeLessThanOrEqual(0);
  const start = page.locator('[data-testid="ns-start-btn"]');
  await start.scrollIntoViewIfNeeded();
  expect((await topmostAtCentre(start)).ok, `Start session can be scrolled to and clicked: ${note}`).toBe(true);
  return b;
}

for (const side of SIDES) {
  for (const [label, chatWidth] of [['its narrowest', 280], ['its widest', 2000]] as const) {
    test(`#1195 the New session window covers the chat column only, the chat at ${label}, 900 by 600 (chat ${side})`, async ({ page }) => {
      await page.addInitScript((w) => localStorage.setItem('pane-chat-width', String(w)), chatWidth);
      await openScrollBoard(page, 900, 600);
      await setChatSide(page, side);
      await settleDeskMotion(page);
      await connectAgents(page);
      await page.locator('[data-testid="ss-new-line"]').click();
      await expect(page.locator('[data-testid="ns-sheet"]')).toBeVisible();
      const b = await expectSheetInColumn(page);
      expect(b.deskUnder, `the Desk is under the pointer on the Desk: ${JSON.stringify(b)}`).toBe(true);
    });
  }

  test(`#1195 on Home the New session window stays in the chat column and the menu stays usable (chat ${side})`, async ({ page }) => {
    await startAtHome925(page, side, { width: 1400, height: 800 });
    await connectAgents(page);
    await page.locator('[data-testid="ss-new-line"]').click();
    await expect(page.locator('[data-testid="ns-sheet"]')).toBeVisible();
    await expectSheetInColumn(page);
  });
}

test('#927 the Jobs count stays whole, in view, and off the word "Jobs" with the menu hovered and pinned', async ({ page }) => {
  await startJobs927(page, 'left');
  const badge = page.locator('[data-testid="jobs-badge"]');
  await expect(badge).toHaveText('3');
  const check = async (label: string) => {
    await expect.poll(async () => (await page.locator('.sidebar').boundingBox())!.width, { message: `the menu is open, ${label}` }).toBeGreaterThan(150);
    await expect(badge).toBeVisible();
    const b = (await badge.boundingBox())!;
    const menu = (await page.locator('.sidebar').boundingBox())!;
    const word = (await jobsMenu927(page).locator('.nav-label').boundingBox())!;
    const note = `${label}: count ${JSON.stringify(b)}, menu ${JSON.stringify(menu)}, word ${JSON.stringify(word)}`;
    expect(inside(b, menu), `the count is inside the menu: ${note}`).toBe(true);
    expect(b.x >= word.x + word.width || word.x >= b.x + b.width || b.y >= word.y + word.height || word.y >= b.y + b.height, `the count does not cover the word: ${note}`).toBe(true);
    expect((await topmostAtCentre(badge)).ok, `the count is what shows at its centre: ${note}`).toBe(true);
  };
  await jobsMenu927(page).hover();
  await check('hovered');
  await page.mouse.move(700, 450);
  await setMenuPinned(page, true);
  await check('pinned');
});

/**
 * #1217 (Part of #799; Matt's ruling, Dec 22): a job's notification opens the job's session AND the
 * Jobs page. Real engine: the box closes under the pointer, which jsdom cannot show, and the row's
 * highlight is a CSS animation that the engine ends. The browser runs in New York time, so a one-time
 * job's stored local time (#1218) and its UTC next run would differ if either were read wrong.
 */
test.describe('#1217 a job bell', () => {
  test.use({ timezoneId: 'America/New_York' });

  const TARGET_1217 = 'job_bell';
  // All wait for an OK, so the target, with the latest run, sorts last and starts below the fold.
  const ROWS_1217 = Array.from({ length: 16 }, (_, i) => ({
    ...JOB_ROWS_927[0], id: `job_${i}`, title: `Job ${i}`, session_id: `session_job_${i}`, next_run_at: `2026-12-23 ${String(i).padStart(2, '0')}:00:00`,
  })).concat([{
    ...JOB_ROWS_927[0], id: TARGET_1217, title: 'Water the plants', session_id: 'session_bell', kind: 'once', cron: null as any,
    run_at: '2026-12-29T14:12' as any, next_run_at: '2026-12-29 19:12:00',
  }]);

  /** A project board on the Desk, one bell for the target job, and a record of what the rows' animations and the message loads do. */
  async function boardWithBell(page: Pg, side: Side925) {
    // #1348: the job is dated Dec 29, so the clock is pinned: near that day the row says Today or Tomorrow instead.
    await page.clock.setFixedTime(new Date('2026-12-22T12:00:00-05:00'));
    await startJobs927(page, side, { width: 1400, height: 800 }, ROWS_1217);
    await go925(page, 'board');
    await settled925(page, 'open');
    await page.evaluate((target) => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__loads = [];
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'get_notifications') return [{ id: 'n1', type: 'connection_consent', title: 'Water the plants needs your OK', body: 'Allow background actions on Linear', source: 'system', read: 0, created_at: '2026-12-22 12:00:00', target_kind: 'session', target_id: target }];
        if (cmd === 'load_chat_messages') w.__loads.push(args?.sessionId ?? null);
        return inner(cmd, args);
      };
      w.__rowAnims = [];
      for (const type of ['animationstart', 'animationend']) {
        document.addEventListener(type, (e) => {
          const el = e.target as HTMLElement;
          if (el.matches?.('[data-testid="scheduled-row"]')) w.__rowAnims.push(`${type} ${el.dataset.jobId}`);
        }, true);
      }
    }, 'session_bell');
  }

  async function clickBell(page: Pg) {
    await page.hover('.sidebar');
    await page.locator('.nav-item[title="Notifications"]').click();
    await page.locator('.nt-row').first().click();
  }

  const targetRow = (page: Pg) => page.locator(`[data-job-id="${TARGET_1217}"]`);

  /** The target row's paint against a plain row's, and its place in the Desk's body. */
  const readRow = (page: Pg) => page.evaluate((id) => {
    const el = document.querySelector(`[data-job-id="${id}"]`) as HTMLElement;
    const paint = (r: HTMLElement) => { const cs = getComputedStyle(r); return `${cs.backgroundColor} ${cs.boxShadow} ${cs.outlineStyle}`; };
    const r = el.getBoundingClientRect();
    const b = document.querySelector('[data-testid="desk-frame-body"]')!.getBoundingClientRect();
    return { row: paint(el), plain: paint(document.querySelector('[data-job-id="job_0"]') as HTMLElement), top: r.top, bottom: r.bottom, bodyTop: b.top, bodyBottom: b.bottom, running: el.getAnimations().length };
  }, TARGET_1217);

  const menuWidth = async (page: Pg) => (await page.locator('.sidebar').boundingBox())!.width;

  for (const side of SIDES) {
    test(`#1217 a needs-OK bell from a board: Jobs on the Desk, the session in the chat, the row in view, its highlight gone after animationend, the menu back to the rail (chat ${side})`, async ({ page }) => {
      await boardWithBell(page, side);
      const rail = await menuWidth(page);
      await clickBell(page);

      await expect(targetRow(page)).toHaveAttribute('aria-current', 'true');
      await expect(page.locator('.nt-panel')).toHaveCount(0);
      await expect(page.locator('[data-testid="ss-trigger"]')).toContainText('Job session');
      // The pointer has not moved since the click, so nothing but the click closed the menu.
      await expect(page.locator('.sidebar')).not.toHaveClass(/expanded/);
      await expect.poll(() => menuWidth(page), { message: 'the menu is the rail again' }).toBeCloseTo(rail, 0);

      // #1218: "Once at" and Next are the same local time.
      await expect(targetRow(page)).toContainText('Once at 14:12');
      await expect(targetRow(page)).toContainText('Tue Dec 29, 14:12');

      // The highlight played once, on this row only, and the engine ended it.
      await expect.poll(() => page.evaluate(() => (window as any).__rowAnims)).toEqual([`animationstart ${TARGET_1217}`, `animationend ${TARGET_1217}`]);
      await page.mouse.move(700, 4);
      await settled925(page, 'open');
      await expect(targetRow(page)).not.toHaveClass(/arrived/);
      const r = await readRow(page);
      const note = JSON.stringify(r);
      expect(r.row, `no fill and no outline are left on the row: ${note}`).toBe(r.plain);
      expect(r.running, note).toBe(0);
      expect(r.top, `the row is in view: ${note}`).toBeGreaterThanOrEqual(r.bodyTop - EPS925);
      expect(r.bottom, `the row is in view: ${note}`).toBeLessThanOrEqual(r.bodyBottom + EPS925);
      await expect(targetRow(page)).toHaveAttribute('aria-current', 'true');
      expect((await page.evaluate(() => (window as any).__loads)).filter((id: string) => id === 'session_bell'), 'the session loaded once').toHaveLength(1);

      await page.hover('.sidebar');
      await expect(page.locator('.sidebar'), 'the next hover opens the menu').toHaveClass(/expanded/);
    });
  }

  test('#1217 under Reduce Motion the row is in view and marked, with no highlight at all', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await boardWithBell(page, 'left');
    await clickBell(page);
    await expect(targetRow(page)).toHaveAttribute('aria-current', 'true');
    await page.mouse.move(700, 4);
    await settled925(page, 'open');
    const r = await readRow(page);
    const note = JSON.stringify(r);
    expect(r.row, note).toBe(r.plain);
    expect(r.running, note).toBe(0);
    expect(r.top, `the row is in view: ${note}`).toBeGreaterThanOrEqual(r.bodyTop - EPS925);
    expect(r.bottom, `the row is in view: ${note}`).toBeLessThanOrEqual(r.bodyBottom + EPS925);
    expect(await page.evaluate(() => (window as any).__rowAnims)).toEqual([]);
  });
});

/**
 * #1225 (Part of #799): the closed left menu is one rail at every width: a dot for each group (the
 * arrow for each project left with #1244). See the note at the top of this file on why these sidebar tests measure.
 */
const RAIL_WIDTHS_1225 = [800, 1000, 1400];

/** The rail's showing dots (and any arrow, so one would be seen), in order, with their boxes; and whether the project list shows. */
const readRail1225 = (page: Pg) => page.evaluate(() => {
  const box = (el: Element) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 10) / 10); };
  return {
    marks: Array.from(document.querySelectorAll('.ps-rail .ps-rail__dot, .ps-rail svg')).filter((el) => el.getClientRects().length > 0)
      .map((el) => ({ kind: el.matches('svg') ? 'arrow' : 'dot', name: el.closest('button')!.getAttribute('aria-label'), box: box(el) })),
    listShows: document.querySelector('.projects-section')!.getClientRects().length > 0,
  };
});

test('#1225 the closed rail has the same dots, in the same places, at 800, 1000, and 1400', async ({ page }) => {
  await page.setViewportSize({ width: RAIL_WIDTHS_1225[0], height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await page.mouse.move(700, 850);
  const seen: Record<number, Awaited<ReturnType<typeof readRail1225>>> = {};
  for (const width of RAIL_WIDTHS_1225) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('.sidebar')).not.toHaveClass(/expanded/);
    await frames2(page);
    seen[width] = await readRail1225(page);
    console.log(`#1225 rail at ${width}: ${JSON.stringify(seen[width])}`);
  }
  for (const width of RAIL_WIDTHS_1225) {
    expect(seen[width].marks.map((m) => `${m.kind} ${m.name}`), `at ${width}`).toEqual(['dot Personal', 'dot Work']);
    expect(seen[width], `the rail at ${width} is the rail at ${RAIL_WIDTHS_1225[0]}`).toEqual(seen[RAIL_WIDTHS_1225[0]]);
    expect(seen[width].listShows, `the project list is not under it at ${width}`).toBe(false);
  }
});

for (const width of RAIL_WIDTHS_1225) {
  test(`#1225 from the keyboard a rail dot opens the menu on its first project, and Escape goes back to the dot (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await setupHomeView(page, { projects: MOCK_PROJECTS });
    await page.mouse.move(700, 850);
    const dot = page.locator('.ps-rail button[aria-label="Work"]');
    await dot.focus();
    await expect(dot).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.projects-section .project-name-link').first()).toBeFocused();
    await expect(page.locator('.ps-rail'), 'the rail gives way to the list').toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.projects-section')).toBeHidden();
    await expect(dot).toBeFocused();
  });

  test(`#1225 a long rail scrolls, and Notifications and Settings stay in the window (${width}px)`, async ({ page }) => {
    // #1244: one button per category and none per project, so a long rail takes many categories.
    const many = Array.from({ length: 40 }, (_, i) => ({ ...MOCK_PROJECTS[0], id: `proj_${i}`, name: `Project ${String(i).padStart(2, '0')}`, category: `Category ${String(i).padStart(2, '0')}` }));
    await page.setViewportSize({ width, height: 700 });
    await setupHomeView(page, { projects: many });
    await page.mouse.move(700, 650);
    await expect(page.locator('.ps-rail button')).toHaveCount(40);
    const over = await page.locator('.ps-rail').evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(over, 'the rail is longer than its room').toBeGreaterThan(100);
    for (const title of ['Notifications', 'Settings']) {
      const b = (await page.locator(`.nav-item[title="${title}"]`).boundingBox())!;
      expect(b.y + b.height, `${title} is in the window: ${JSON.stringify(b)}`).toBeLessThanOrEqual(700);
    }
    const last = page.locator('.ps-rail button').last();
    await last.scrollIntoViewIfNeeded();
    const b = (await last.boundingBox())!;
    const dock = (await page.locator('.player-dock').boundingBox())!;
    expect(b.height, 'a rail button keeps its height').toBeCloseTo(30, 0);
    expect(b.y + b.height, `the last dot can be reached: ${JSON.stringify(b)}, dock ${JSON.stringify(dock)}`).toBeLessThanOrEqual(dock.y + EPS925);
  });
}

/**
 * #1244 (Part of #799): the closed left menu is the category dots alone, packed together, with a ring
 * on the open project's category; in the open menu only the open project has a caret, and no teal bar.
 */
const RING_AT_1244 = 1400;

/** Open a project by its name in the left menu, then move away so the menu closes. */
async function openProject1244(page: Pg, name: string) {
  await page.hover('.sidebar');
  await page.locator('.sidebar .project-name-link', { hasText: name }).click();
  await page.mouse.move(700, 850);
  await expect(page.locator('.sidebar')).not.toHaveClass(/expanded/);
}

test('#1244 the closed rail\'s dots are one button apart, with nothing between them', async ({ page }) => {
  await page.setViewportSize({ width: RING_AT_1244, height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await page.mouse.move(700, 850);
  await expect(page.locator('.ps-rail .ps-rail__dot')).toHaveCount(2);
  const b = await page.locator('.ps-rail .ps-rail__dot').evaluateAll((els) => els.map((el) => {
    const r = el.closest('button')!.getBoundingClientRect();
    const d = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, dot: d.top + d.height / 2 };
  }));
  expect(b[1].dot - b[0].dot, JSON.stringify(b)).toBeCloseTo(30, 1);
  expect(b[1].top, 'no gap between the buttons').toBeCloseTo(b[0].bottom, 1);
});

test('#1244 the dot of the open project\'s category has a ring from the tokens, and the other has none', async ({ page }) => {
  await page.setViewportSize({ width: RING_AT_1244, height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await openProject1244(page, 'Website Redesign');
  const shadow = (label: string) => page.locator(`.ps-rail button[aria-label="${label}"] .ps-rail__dot`)
    .evaluate((el) => getComputedStyle(el).boxShadow);
  const expected = await page.evaluate(() => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.boxShadow = '0 0 0 var(--menu-ring-gap) var(--menu-ring-gap-color), 0 0 0 calc(var(--menu-ring-gap) + var(--menu-ring-width)) var(--menu-ring-color)';
    const value = getComputedStyle(el).boxShadow;
    el.remove();
    return value;
  });
  expect(expected, 'the tokens resolve').not.toBe('none');
  expect(await shadow('Work')).toBe(expected);
  expect(await shadow('Personal')).toBe('none');
  await expect(page.locator('.ps-rail button[aria-current="true"]')).toHaveAttribute('aria-label', 'Work');
});

test('#1244 the open row has a caret on the dots\' axis, left of its name, and no bar; its held-open header takes no press', async ({ page }) => {
  await page.setViewportSize({ width: RING_AT_1244, height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await openProject1244(page, 'Website Redesign');
  await page.hover('.sidebar');
  await expect(page.locator('.project-caret')).toHaveCount(1);
  const m = await page.evaluate(() => {
    const box = (el: Element) => el.getBoundingClientRect();
    const mid = (el: Element) => box(el).left + box(el).width / 2;
    const row = document.querySelector('.project-caret')!.closest('.project-item')!;
    const caret = box(document.querySelector('.project-caret')!);
    const r = box(row);
    return {
      inside: caret.left >= r.left && caret.right <= r.right && caret.top >= r.top && caret.bottom <= r.bottom,
      room: box(row.querySelector('.project-label')!).left - caret.right,
      caretMid: caret.left + caret.width / 2,
      dotMid: mid(document.querySelector('.ps-cat__dot')!),
      iconMid: mid(document.querySelector('.nav-item[title="Home"] svg')!),
      bar: getComputedStyle(row, '::before').content,
      name: row.querySelector('.project-label')!.textContent!.trim(),
    };
  });
  const note = JSON.stringify(m);
  expect(m.name, note).toBe('Website Redesign');
  expect(m.inside, note).toBe(true);
  // Set by the row's padding, not by any text's width: about 10px.
  expect(m.room, note).toBeGreaterThanOrEqual(9.5);
  expect(m.caretMid, note).toBeCloseTo(m.dotMid, 0);
  expect(m.caretMid, note).toBeCloseTo(m.iconMid, 0);
  expect(m.bar, note).toBe('none');
  const held = page.locator('.ps-cat[aria-label="Work"]');
  await expect(held).toHaveAttribute('aria-disabled', 'true');
  expect(await held.evaluate((el) => getComputedStyle(el).cursor)).toBe('default');
});

/**
 * #1215, #1223, #1224 (part of #799): the frame around the chat. Real engine, both sides where the side
 * matters. The sizes the maintainer ruled (500, and half the window) are literals here on purpose.
 */
test('#1215 a new install opens at 500, and at 432 in a 900 window', async ({ page }) => {
  await openDeskNote(page, { width: 1440, height: 900 });
  const s = await shell925(page);
  expect(s.saved, 'nothing is saved').toBeNull();
  expect(s.chat!.width).toBeCloseTo(500, 0);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect.poll(async () => (await shell925(page)).chat!.width).toBeCloseTo(432, 0);
  const narrow = await shell925(page);
  expect(narrow.frame!.width, 'the Desk keeps its minimum').toBeGreaterThanOrEqual((await tokens925(page)).deskMin - EPS925);
  expect(narrow.saved, 'the clamp saves nothing').toBeNull();
});

for (const side of SIDES) {
  test(`#1223 the divider drags to half of a 1,920 window and stops (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1920, height: 900 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    const start = await shell925(page);
    const y = await pointerOnDivider(page);
    for (const raw of [940, 960, 1100, 1500]) {
      await page.mouse.move(xForRaw(start, side, raw), y);
      await expect.poll(async () => (await shell925(page)).chat!.width, { message: `raw ${raw}` }).toBeCloseTo(Math.min(raw, 960), 0);
    }
    await page.mouse.up();
    const end = await shell925(page);
    expect(end.saved).toBe('960');
    expect(end.frame!.width, 'the Desk keeps its minimum').toBeGreaterThanOrEqual((await tokens925(page)).deskMin - EPS925);
    await expect(page.locator('.app > .chat-resize-handle')).toHaveAttribute('aria-valuemax', '960');
  });

  test(`#1224 the divider's top and bottom match the Desk frame's, open and folded (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1200, height: 800 }, { chatWidth: 420 });
    await setChatSide(page, side);
    await settleDeskMotion(page);
    const gap = (await tokens925(page)).gap;
    const check = async (state: string) => {
      const s = await shell925(page);
      const note = `${state}: divider ${JSON.stringify(s.divider)}, frame ${JSON.stringify(s.frame)}`;
      expect(Math.abs(s.divider!.top - s.frame!.top), note).toBeLessThanOrEqual(EPS925);
      expect(Math.abs(s.divider!.bottom - s.frame!.bottom), note).toBeLessThanOrEqual(EPS925);
      expect(s.frame!.top, `the Desk did not move: ${note}`).toBeCloseTo(gap, 0);
    };
    await check('open');
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect.poll(async () => (await shell925(page)).folded).toBe(true);
    await check('folded');
  });
}

/**
 * #1215, #1202 (part of #799): the chat's band. Real engine, both sides where the side matters.
 */
const PM_1215 = 'Pane Marketing';
type Band1215 = { chat: number; side?: Side925; title?: string; job?: boolean; crew?: number; projectName?: string; win?: { width: number; height: number } };

/** A project's session (or a job's, with somewhere to go back to) in the chat at `chat` wide, a note of the project on the Desk. */
async function openBand1215(page: Pg, o: Band1215) {
  await openDeskNote(page, o.win ?? { width: 1440, height: 900 }, { chatWidth: o.chat, projectName: o.projectName ?? PM_1215 });
  await setChatSide(page, o.side ?? 'left');
  await settleDeskMotion(page);
  await seedOpenSession(page, { title: o.title ?? 'Launch plan', origin: o.job ? 'schedule' : 'user', projectId: BOARD_PROJECT_ID, crew: o.crew, back: o.job });
  await frames2(page);
  return settledState(page, 'the band has settled');
}

for (const side of SIDES) {
  test(`#1202 at 280, with an agent and three crew, attach and Send are inside the box with their words (chat ${side})`, async ({ page }) => {
    await openDeskNote(page, { width: 1440, height: 900 }, { chatWidth: 280 });
    await setChatSide(page, side);
    await seedOpenSession(page, { title: 'Launch plan', origin: 'user', projectId: BOARD_PROJECT_ID, crew: 3 });
    await expect(page.locator('[data-testid="ss-crew-btn"]'), 'the crew is drawn').toBeVisible();
    await frames2(page);
    expect((await shell925(page)).chat!.width, 'the chat is at its narrowest').toBeCloseTo(280, 0);
    expect(await composerProblems(page)).toEqual([]);
    const box = (await page.locator('[data-testid="composer-box"]').boundingBox())!;
    for (const sel of ['[data-testid="attach-file-picker-btn"]', '.composer-row .send-btn']) {
      expect(inside((await page.locator(sel).boundingBox())!, box), `${sel} is inside the box`).toBe(true);
    }
    const word = await textFits(page, '.composer-row .send-btn .composer-btn-label');
    expect(word.clipped, 'Send shows its word').toBe(false);
    expect(word.rendered).toBeGreaterThanOrEqual(word.natural - EPS925);
  });

  test(`#1215 the chat band and the Desk band share one top edge and one grey line (chat ${side})`, async ({ page }) => {
    await openBand1215(page, { chat: 500, side });
    const b = await page.evaluate(() => {
      const chat = document.querySelector('[data-testid="chat-band"]') as HTMLElement;
      const frame = document.querySelector('[data-testid="desk-frame"]') as HTMLElement;
      const desk = document.querySelector('[data-testid="desk-band"]') as HTMLElement;
      const [c, f, d] = [chat, frame, desk].map((e) => getComputedStyle(e));
      const name = (sel: string) => { const s = getComputedStyle(document.querySelector(sel)!); return `${s.fontSize} ${s.fontWeight} ${s.color}`; };
      const middle = (sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return r.top + r.height / 2; };
      return {
        chatTop: chat.getBoundingClientRect().top, deskTop: frame.getBoundingClientRect().top,
        chatLine: chat.getBoundingClientRect().bottom, deskLine: desk.getBoundingClientRect().bottom,
        chatLook: [c.backgroundColor, c.borderTopColor, c.borderTopWidth, c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomColor, c.borderBottomWidth],
        deskLook: [f.backgroundColor, f.borderTopColor, f.borderTopWidth, f.borderTopLeftRadius, f.borderTopRightRadius, d.borderBottomColor, d.borderBottomWidth],
        chatName: name('[data-testid="chat-band-place"]'), deskName: name('[data-testid="desk-band-name"]'),
        middles: [middle('[data-testid="chat-band-place"]'), middle('[data-testid="desk-band-name"]')],
      };
    });
    const note = JSON.stringify(b);
    expect(Math.abs(b.chatTop - b.deskTop), `one top edge: ${note}`).toBeLessThanOrEqual(EPS925);
    expect(Math.abs(b.chatLine - b.deskLine), `one grey line: ${note}`).toBeLessThanOrEqual(EPS925);
    expect(b.chatLook, 'the same ground, teal edge, corners, and grey line').toEqual(b.deskLook);
    expect(b.chatName, 'the place reads as the Desk\'s project name does').toBe(b.deskName);
    expect(Math.abs(b.middles[0] - b.middles[1]), `the two names are level: ${note}`).toBeLessThanOrEqual(EPS925);
  });

  test(`#1215 the picker and the crew box open under the band, inside the window, at 900 by 600 (chat ${side})`, async ({ page }) => {
    for (const chat of [280, 420]) {
      await openBand1215(page, { chat, side, crew: 3, win: { width: 900, height: 600 } });
      const band = (await page.locator(CHAT_BAND).boundingBox())!;
      const check = async (sel: string, what: string) => {
        const box = page.locator(sel);
        await expect(box).toBeVisible();
        const f = await popupFit(box);
        const note = `${what} at chat ${chat}: ${JSON.stringify(f)}, band ${JSON.stringify(band)}`;
        expect(f.inside, `inside the window: ${note}`).toBe(true);
        expect(f.corners, `on top at its four corners: ${note}`).toEqual([true, true, true, true]);
        expect(f.box[1], `under the band: ${note}`).toBeGreaterThanOrEqual(Math.floor(band.y + band.height));
        expect(f.box[1], `and right under it: ${note}`).toBeLessThanOrEqual(band.y + band.height + 12);
      };
      await page.locator('[data-testid="ss-trigger"]').click();
      await check('[data-testid="ss-panel"]', 'the picker');
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-testid="ss-panel"]')).toHaveCount(0);
      await page.locator('[data-testid="ss-crew-btn"]').click();
      await check('.ecp-pop', 'the crew box');
    }
  });
}

test('#1215 no border on the chat\'s sides or bottom', async ({ page }) => {
  await openBand1215(page, { chat: 500 });
  const borders = await page.evaluate(() => ['.app > .chat-panel', '.chat-sidebar', '.chat-sidebar > .chat-panel', '[data-testid="chat-band"]', '.messages-area', '.input-area'].map((sel) => {
    const s = getComputedStyle(document.querySelector(sel)!);
    return `${sel} ${s.borderTopWidth} ${s.borderRightWidth} ${s.borderBottomWidth} ${s.borderLeftWidth} ${s.outlineStyle} ${s.boxShadow}`;
  }));
  expect(borders).toEqual([
    '.app > .chat-panel 0px 0px 0px 0px none none', '.chat-sidebar 0px 0px 0px 0px none none', '.chat-sidebar > .chat-panel 0px 0px 0px 0px none none',
    '[data-testid="chat-band"] 1px 0px 1px 0px none none', '.messages-area 0px 0px 0px 0px none none', '.input-area 0px 0px 0px 0px none none',
  ]);
});

const LONG_PROJECT_1215 = 'Website redesign and everything that comes after the launch';
for (const chat of [280, 500, 620]) {
  test(`#1215 the band at ${chat}: what shows, nothing cut or overlapped, a long name, a job visit`, async ({ page }) => {
    let v = await openBand1215(page, { chat });
    const nameSize = (await bandTokens(page)).name;
    const fits = async (what: string) => expect((await collectOverlaps(page)).problems, `${what}: ${JSON.stringify(v)}`).toEqual([]);
    await fits('a normal session');
    expect([v.dot, v.crewButton, v.newButton, v.tag, v.back], 'the dot, Crew, and New session; no tag and no Back').toEqual([true, true, true, false, false]);
    expect(v.place, 'the place is its dot at the narrowest chat, its name otherwise').toBe(chat > 280);
    expect(v.nameSize === nameSize, 'the session name leads at the narrowest').toBe(chat === 280);
    expect(v.buttonGap, 'Crew and New session are as far apart as the band\'s other parts').toBe(v.bandGap);
    expect([v.crewWords, v.newWords], 'words only on the wider chat').toEqual([chat === 620, chat === 620]);
    if (chat > 280) expect([v.placeCut, v.nameTruncated], 'neither name is cut').toEqual([false, false]);

    await seedOpenSession(page, { title: LONG_TITLE, origin: 'user', projectId: BOARD_PROJECT_ID, crew: 3 });
    v = await settledState(page, 'a long session name');
    await fits('a long session name with crew');
    expect(v.nameTruncated, 'it ends in an ellipsis').toBe(true);

    await seedOpenSession(page, { title: 'Weekly funnel report', origin: 'schedule', projectId: BOARD_PROJECT_ID, crew: 3, back: true });
    v = await settledState(page, 'a job visit');
    await fits('a job visit');
    expect([v.back, v.dot, v.place, v.tag, v.crewButton, v.newButton], 'Back, the dot alone, the tag, Crew, and no New session').toEqual([true, true, false, true, true, false]);
    expect(v.nameSize, 'the job\'s name leads').toBe(nameSize);
    if (chat > 280) expect(v.nameTruncated, 'and is whole').toBe(false);
  });
}

test('#1215 a long project name and a long session name share the 500 band, each at or over its floor', async ({ page }) => {
  const v = await openBand1215(page, { chat: 500, title: LONG_TITLE, projectName: LONG_PROJECT_1215, crew: 3 });
  const t = await bandTokens(page);
  expect((await collectOverlaps(page)).problems).toEqual([]);
  expect([v.level, v.placeCut, v.nameTruncated], JSON.stringify(v)).toEqual([3, true, true]);
  expect(v.placeWidth).toBeGreaterThanOrEqual(t.placeMin - EPS925);
  expect(v.triggerWidth).toBeGreaterThanOrEqual(t.sessionMin - EPS925);
});

test('#1215 the chat\'s side room: the messages, the brief line, and the message box share one left edge, about 30 at 500 and 16 at 280', async ({ page }) => {
  await openChips(page, 'left', [{ id: 'r1', opened: { view: 'note_editor', ...chipNote('card_1') } }], { chatWidth: 500, brief: true });
  await expect(page.locator('.job-brief')).toBeVisible();
  const read = () => page.evaluate(() => {
    const chat = document.querySelector('.app > .chat-panel')!.getBoundingClientRect();
    return ['.message', '.job-brief', '[data-testid="composer-box"]'].map((sel) => document.querySelector(sel)!.getBoundingClientRect().left - chat.left);
  });
  expect((await read()).map(Math.round)).toEqual([30, 30, 30]);
  await page.locator('.app > .chat-panel').evaluate((el) => (el as HTMLElement).style.setProperty('width', '280px', 'important'));
  await frames2(page);
  for (const left of await read()) expect(Math.abs(left - 16), `${left}`).toBeLessThanOrEqual(1);
});

/**
 * #1221 (Part of #799, spec home-views §42.3): one page size. The due list, Jobs, Trash, and the
 * search results are one centred column that grows with the Desk up to a limit, starts near the
 * top, and keeps room at its sides. Every number is measured in the real engine.
 */
const PAGE_WIDTHS = [400, 900, 2000] as const;

/** The rule (spec §42.3): the Desk less two sides of 7% (32 to 96), and never more than 1,100. */
function pageColumnWidth(page: number) {
  return Math.min(1100, page - 2 * Math.min(96, Math.max(32, 0.07 * page)));
}

type OnePage = 'due' | 'jobs' | 'trash' | 'search';
const ONE_PAGES: OnePage[] = ['due', 'jobs', 'trash', 'search'];

/** A 2,560 window with the due rows and the jobs mocked, ready to show any of the four pages. */
async function openOnePage(page: Pg, side: Side925, rows: DueFixtureRow[] = DUE_ROWS) {
  await openDue(page, side, rows, 2560, 1300);
  await page.evaluate(async (jobs) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => (cmd === 'list_scheduled_jobs' ? jobs : inner(cmd, args));
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/stores/jobs.ts')).refreshJobs();
  }, JOB_ROWS_927 as any);
}

async function showOnePage(page: Pg, key: OnePage) {
  if (key === 'due') await showDue(page);
  else if (key === 'jobs') {
    await page.evaluate(async () => {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      (await load('/src/lib/stores/canvas.ts')).canvasState.set({ view: 'jobs', data: {}, context: {} });
    });
    await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(JOB_ROWS_927.length);
  } else {
    await goToDeskPage(page, key);
    await expect(page.locator(key === 'trash' ? '.trash-item' : '.note-item').first()).toBeVisible();
  }
  await settleDeskMotion(page);
}

/** The column or columns of the page on the Desk, the Desk body, and the sizes of the page's first row title. */
async function onePageBoxes(page: Pg) {
  return page.evaluate(() => {
    const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
    const size = (sel: string) => { const el = document.querySelector(sel); return el ? parseFloat(getComputedStyle(el).fontSize) : null; };
    return {
      body: { width: body.clientWidth, scroll: body.scrollWidth },
      columns: Array.from(document.querySelectorAll<HTMLElement>('[data-testid="desk-page-column"]')).map((c) => {
        const b = c.getBoundingClientRect();
        return { left: b.left, right: b.right, width: b.width, pageWidth: c.parentElement!.getBoundingClientRect().width };
      }),
      title: size('[data-testid="due-today-view"] .due__title') ?? size('.sc-t') ?? size('.item-title') ?? size('.note-title'),
    };
  });
}

for (const side of SIDES) {
  test(`#1221 the due list, Jobs, Trash, and search share one column: same left and right edge at 400, 900, and 2,000 (chat ${side})`, async ({ page }) => {
    await openOnePage(page, side);
    for (const width of PAGE_WIDTHS) {
      const edges: Array<{ key: string; left: number; right: number }> = [];
      for (const key of ONE_PAGES) {
        await showOnePage(page, key);
        await setFrameWidth(page, width);
        const b = await onePageBoxes(page);
        const note = `${key} at ${width}: ${JSON.stringify(b)}`;
        expect(b.columns.length, `the page is drawn through the column: ${note}`).toBeGreaterThan(0);
        expect(b.body.scroll, `nothing scrolls sideways: ${note}`).toBeLessThanOrEqual(b.body.width);
        for (const c of b.columns) edges.push({ key, left: c.left, right: c.right });
      }
      for (const e of edges) {
        const note = `at ${width}: ${JSON.stringify(edges)}`;
        expect(Math.abs(e.left - edges[0].left), `one left edge, ${e.key} ${note}`).toBeLessThanOrEqual(1);
        expect(Math.abs(e.right - edges[0].right), `one right edge, ${e.key} ${note}`).toBeLessThanOrEqual(1);
      }
    }
  });

  test(`#1221 at 2,000 the column is 1,100 and the row text is 16; at 900 it is the Desk less two sides and 14 (chat ${side})`, async ({ page }) => {
    await openOnePage(page, side);
    for (const [width, text] of [[2000, 16], [900, 14]] as const) {
      for (const key of ONE_PAGES) {
        await showOnePage(page, key);
        await setFrameWidth(page, width);
        const b = await onePageBoxes(page);
        const note = `${key} at ${width}: ${JSON.stringify(b)}`;
        expect(b.columns.length, `the page is drawn through the column: ${note}`).toBeGreaterThan(0);
        for (const c of b.columns) {
          expect(Math.abs(c.width - pageColumnWidth(c.pageWidth)), `the rule's width: ${note}`).toBeLessThanOrEqual(1);
          if (width === 2000) expect(Math.abs(c.width - 1100), `the limit: ${note}`).toBeLessThanOrEqual(0.5);
          else expect(c.width, `the Desk less two sides: ${note}`).toBeLessThan(width - 100);
        }
        // A job's name is the row title plus one.
        expect(b.title!, `the row title: ${note}`).toBeCloseTo(key === 'jobs' ? text + 1 : text, 0);
      }
    }
  });

  test(`#1221 the due list starts at the top: the space above is --page-pad-top with two rows, with none, and with 40 (chat ${side})`, async ({ page }) => {
    for (const rows of [DUE_ROWS.slice(0, 2), [], DUE_MANY_ROWS]) {
      await openDue(page, side, rows);
      await showDue(page);
      await settleDeskMotion(page);
      const b = await dueBlockBoxes(page);
      const note = `${rows.length} rows: ${dueBlockMsg(b)}`;
      const want = Math.min(44, Math.max(32, 0.022 * b.pageWidth));
      expect(Math.abs(b.padTop - want), `the padding is --page-pad-top (${want.toFixed(1)}): ${note}`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(b.above - b.padTop), `and nothing else is above: ${note}`).toBeLessThanOrEqual(0.5);
    }
  });

  // A guard: it passed before #1221. A size container must not trap the window.
  test(`#1221 the New job window still covers the whole Desk frame (chat ${side})`, async ({ page }) => {
    await startJobs927(page, side, { width: 2560, height: 1300 });
    await openJobs927(page);
    await page.getByRole('button', { name: 'New job' }).click();
    await expect(page.locator('[data-testid="new-schedule-modal"]')).toBeVisible();
    const b = await page.evaluate(() => {
      const r = (el: Element) => { const x = el.getBoundingClientRect(); return { left: x.left, right: x.right, top: x.top, bottom: x.bottom }; };
      return { frame: r(document.querySelector('[data-testid="desk-frame"]')!), scrim: r(document.querySelector('[data-testid="new-schedule-modal"]')!.parentElement!) };
    });
    for (const k of ['left', 'right', 'top', 'bottom'] as const) expect(Math.abs(b.scrim[k] - b.frame[k]), `the dim covers the frame, ${k}: ${JSON.stringify(b)}`).toBeLessThanOrEqual(1);
  });

  test(`#1221 boards and All Tasks have at least 32 of edge room, and the folder tabs line up with the columns (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1440, 900);
    await setChatSide(page, side);
    await settleDeskMotion(page);
    await expect(page.locator('[data-testid="folder-tabs"] [role="tablist"]')).toBeVisible();
    const edges = async (scroller: string) => page.evaluate((scroller) => {
      const body = document.querySelector('[data-testid="desk-frame-body"]')!.getBoundingClientRect();
      const columns = Array.from(document.querySelectorAll(`${scroller} .kanban-column`)).map((c) => c.getBoundingClientRect());
      const words = document.querySelector('[data-testid="folder-tabs"] [role="tab"] .folder-tab-name');
      // The right edge is read with the columns scrolled to their end.
      const first = columns[0];
      let box = document.querySelector(scroller) as HTMLElement | null;
      while (box && getComputedStyle(box).overflowX !== 'auto') box = box.parentElement;
      if (box) box.scrollLeft = box.scrollWidth;
      const last = Array.from(document.querySelectorAll(`${scroller} .kanban-column`)).pop()!.getBoundingClientRect();
      if (box) box.scrollLeft = 0;
      return { left: first.left - body.left, right: body.right - last.right, tab: words ? words.getBoundingClientRect().left - first.left : null };
    }, scroller);
    const board = await edges('.kanban-columns');
    expect(board.left, `the board's left edge room: ${JSON.stringify(board)}`).toBeGreaterThanOrEqual(31.5);
    expect(Math.abs(board.tab!), `the first tab's words start where the first column does: ${JSON.stringify(board)}`).toBeLessThanOrEqual(0.5);
    expect(board.right, `the board's right edge room: ${JSON.stringify(board)}`).toBeGreaterThanOrEqual(31.5);
    await goToDeskPage(page, 'allTasks');
    await deskPageUp(page, 'allTasks');
    await settleDeskMotion(page);
    const tasks = await edges('.kanban-columns');
    expect(tasks.left, `All Tasks' left edge room: ${JSON.stringify(tasks)}`).toBeGreaterThanOrEqual(31.5);
    expect(tasks.right, `All Tasks' right edge room: ${JSON.stringify(tasks)}`).toBeGreaterThanOrEqual(31.5);
  });
}

/**
 * #1203 (Part of #799, spec home-views §42.3): the header on every Desk screen. The band's side room is the boards',
 * so a board's dot, folder tabs, and columns start on one line; Trash draws on the Desk's own ground; and the
 * chat's band keeps its own side room. Every number is measured in the real engine or read from a token.
 */
for (const side of SIDES) {
  test(`#1203 due today and Settings have the same band rectangle as the board (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1440, 900);
    await setChatSide(page, side);
    await settleDeskMotion(page);
    const board = await bandGeometry(page);
    await goToDeskPage(page, 'dueToday');
    await deskPageUp(page, 'dueToday');
    await settleDeskMotion(page);
    const due = await bandGeometry(page);
    expect(due.bands, 'due today: one band').toBe(1);
    expect(sameBox(due.frame, board.frame), `due today: the frame is the board's: ${JSON.stringify(due.frame)} vs ${JSON.stringify(board.frame)}`).toBe(true);
    expect(sameBox(due.band, board.band), `due today: the band is the board's: ${JSON.stringify(due.band)} vs ${JSON.stringify(board.band)}`).toBe(true);
    expect(due.pad, 'due today: the padding').toEqual(board.pad);
    // Settings has no chat, so its frame is wider; the band is the same band in it.
    await goToDeskPage(page, 'appSettings');
    await deskPageUp(page, 'appSettings');
    await settleDeskMotion(page);
    const app = await bandGeometry(page);
    const note = `Settings ${JSON.stringify({ frame: app.frame, band: app.band })} vs board ${JSON.stringify({ frame: board.frame, band: board.band })}`;
    expect(app.bands, `one band: ${note}`).toBe(1);
    const inFrame = (g: BandGeometry) => [g.band!.top - g.frame!.top, g.band!.left - g.frame!.left, g.frame!.right - g.band!.right, g.band!.height, g.frame!.top, g.frame!.height];
    inFrame(app).forEach((v, i) => expect(Math.abs(v - inFrame(board)[i]), note).toBeLessThanOrEqual(0.5));
    expect(app.pad, `the padding: ${note}`).toEqual(board.pad);
  });

  test(`#1203 the band's dot, the first tab's words, and the first column start on one line (400, 900, and 2,000, chat ${side})`, async ({ page }) => {
    await openScrollBoard(page, 2560, 900);
    await setChatSide(page, side);
    await settleDeskMotion(page);
    // #1277: the group is centred, so the first column is on this line only with all five open (or no room to spare).
    await page.locator('.kanban-column.collapsed .column-header').click();
    await expect(page.locator('.kanban-column.collapsed')).toHaveCount(0);
    const room = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--board-pad-x')));
    for (const width of PAGE_WIDTHS) {
      await setFrameWidth(page, width);
      const x = await page.evaluate(() => {
        const left = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().left;
        const body = left('[data-testid="desk-frame-body"]');
        return {
          dot: left('[data-testid="desk-band"] > .desk-band__left > .desk-band__dot') - body,
          tab: left('[data-testid="folder-tabs"] [role="tab"] .folder-tab-name') - body,
          column: left('.kanban-columns .kanban-column') - body,
          name: document.querySelector('[data-testid="desk-band-name"]')!.getBoundingClientRect().width,
        };
      });
      const note = `at ${width}: ${JSON.stringify(x)}`;
      console.log(`#1203 line ${side} ${note}`);
      expect(Math.abs(x.dot - room), `the dot is the boards' side room in: ${note}`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(x.tab - x.dot), `the first tab's words: ${note}`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(x.column - x.dot), `the first column: ${note}`).toBeLessThanOrEqual(0.5);
      expect(x.name, `the project's name keeps some of its width: ${note}`).toBeGreaterThan(0);
    }
  });

  test(`#1203 Trash draws no ground of its own, its titles start on the column's edge, and the expiring stripe is in the side room (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1440, 900);
    await setChatSide(page, side);
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
      const items = [
        { id: 'trash_soon', title: 'Goes soon', notebook: 'Ads', original_path: 'Website Redesign/Ads/a.md', deleted_at: ago(27) },
        { id: 'trash_new', title: 'Just gone', notebook: 'Ads', original_path: 'Website Redesign/Ads/b.md', deleted_at: ago(1) },
      ];
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => (cmd === 'get_trash' ? items : inner(cmd, args));
    });
    await goToDeskPage(page, 'trash');
    await expect(page.locator('.trash-item')).toHaveCount(2);
    await settleDeskMotion(page);
    for (const width of [400, 900]) {
      await setFrameWidth(page, width);
      const t = await page.evaluate(() => {
        const box = (el: Element) => el.getBoundingClientRect();
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.trash-item'));
        const column = box(rows[0].closest('[data-testid="desk-page-column"]')!);
        const probe = document.createElement('i');
        probe.style.background = 'var(--status-danger)';
        document.body.appendChild(probe);
        const danger = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          ground: getComputedStyle(document.querySelector('.trash-view')!).backgroundColor,
          column: column.left,
          scroller: box(document.querySelector('.trash-content')!).left,
          line: box(document.querySelector('.trash-view .subtitle')!).left,
          danger,
          rows: rows.map((r) => {
            const s = getComputedStyle(r, '::before');
            return {
              title: box(r.querySelector('.item-title')!).left,
              stripe: s.content === 'none' ? null : { left: box(r).left + parseFloat(s.left), width: parseFloat(s.width), height: parseFloat(s.height), color: s.backgroundColor },
              rowHeight: box(r).height,
            };
          }),
        };
      });
      const note = `at ${width}: ${JSON.stringify(t)}`;
      expect(t.ground, `no ground of its own: ${note}`).toBe('rgba(0, 0, 0, 0)');
      expect(Math.abs(t.line - t.column), `the retention line is on the column's edge: ${note}`).toBeLessThanOrEqual(0.5);
      for (const r of t.rows) expect(Math.abs(r.title - t.column), `a title is on the column's edge: ${note}`).toBeLessThanOrEqual(0.5);
      const [soon, fresh] = t.rows;
      expect(fresh.stripe, `only the expiring row has a stripe: ${note}`).toBeNull();
      expect(soon.stripe, `the expiring row has one: ${note}`).not.toBeNull();
      expect(soon.stripe!.width, `it has a width: ${note}`).toBeGreaterThan(0);
      expect(Math.abs(soon.stripe!.height - (soon.rowHeight - 1)), `it is the row's height (less the line under it): ${note}`).toBeLessThanOrEqual(1);
      expect(soon.stripe!.color, `it is the danger colour: ${note}`).toBe(t.danger);
      expect(soon.stripe!.left + soon.stripe!.width, `it is left of the title: ${note}`).toBeLessThan(soon.title);
      expect(soon.stripe!.left, `and inside the scroll box, so not clipped: ${note}`).toBeGreaterThanOrEqual(t.scroller);
    }
  });

  // A guard: it passes on the old code. Matt ruled on the Desk's header, so the chat's keeps its side room.
  test(`#1203 the chat band's side room is still 20 at a 500 chat (chat ${side})`, async ({ page }) => {
    await openDeskPages(page, 1440, 900);
    await setChatSide(page, side);
    await openChatPanel(page);
    await settleDeskMotion(page);
    const band = await page.locator(CHAT_BAND).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { left: cs.paddingLeft, right: cs.paddingRight, chat: document.querySelector('.app > .chat-panel')!.getBoundingClientRect().width };
    });
    expect(band.chat, `the chat is at its default: ${JSON.stringify(band)}`).toBeCloseTo(500, 0);
    expect([band.left, band.right], JSON.stringify(band)).toEqual(['20px', '20px']);
  });
}

/**
 * #1215 PR 2 (part of #799): sessions belong to a place. Real engine, both sides. Each place has one
 * session with one message, so what the band, the messages, and the Desk show can be read together.
 */
const PLACE_SESSIONS_1215: Record<string, { project: string; title: string; text: string; origin: string }> = {
  home: { project: 'workspace', title: 'Home chat', text: 'Said in Home', origin: 'user' },
  website: { project: 'proj_1', title: 'Launch plan', text: 'Said in Website', origin: 'user' },
  journal: { project: 'proj_2', title: 'Evening notes', text: 'Said in Journal', origin: 'user' },
  job: { project: 'proj_2', title: 'Weekly digest', text: 'Said by the job', origin: 'schedule' },
};

/** Home, with its session open, two projects in the menu, a note in the second, and one job of the second. */
async function startPlaces1215(page: Pg, side: Side925) {
  await page.addInitScript((s) => localStorage.setItem('pane-chat-side', s), side);
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupHomeView(page, { projects: MOCK_PROJECTS });
  await page.evaluate(async (data) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = '2026-12-01T10:00:00Z';
    const record = (id: string) => {
      const s = data.sessions[id];
      return { id, project_id: s.project, title: s.title, origin: s.origin, agent_id: 'agent-0', crew_agent_ids: null, created_at: stamp, last_active_at: stamp, hidden_at: null, is_active: s.origin === 'user' };
    };
    const inPlace = (project: string) => Object.keys(data.sessions).find((id) => data.sessions[id].project === project && data.sessions[id].origin === 'user')!;
    const meta = { id: 'note_j', slug: 'note_j', title: 'Garden plan', project_id: 'proj_2', folder_id: null, note_type: null, status: 'todo', tags: [], created_at: stamp, updated_at: stamp };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_active_session') return record(inPlace(args.projectId));
      if (cmd === 'switch_session') return record(args.sessionId);
      if (cmd === 'load_chat_messages') {
        const s = data.sessions[args.sessionId];
        return s ? [{ id: `m_${args.sessionId}`, thread_id: args.sessionId, role: 'assistant', content: s.text, created_at: stamp }] : [];
      }
      if (cmd === 'list_all_sessions') return Object.keys(data.sessions).map((id) => ({ ...record(id), has_messages: true }));
      if (cmd === 'search_notes') return [{ ...meta, note_id: 'note_j', notebook: 'Personal Journal', content_preview: '' }];
      if (cmd === 'get_note') return { meta, content: 'Tomatoes' };
      if (cmd === 'list_scheduled_jobs') return [data.job];
      return inner(cmd, args);
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/stores/jobs.ts')).refreshJobs();
    await (await load('/src/lib/services/openPlace.ts')).openPlace('workspace');
  }, { sessions: PLACE_SESSIONS_1215, job: { ...JOB_ROWS_927[1], project: 'Personal Journal', project_id: 'proj_2', session_id: 'job' } });
  await expect(page.getByText('Said in Home')).toBeVisible();
}

/** What the three parts show, read in one frame. */
const parts1215 = (page: Pg) => page.evaluate(() => {
  const text = (sel: string) => { const el = document.querySelector(sel) as HTMLElement | null; return el && el.getClientRects().length > 0 ? (el.textContent ?? '').trim() : null; };
  return {
    place: text('[data-testid="chat-band-place"]'), session: text('.ss-name'),
    said: Array.from(document.querySelectorAll('.chat-sidebar [data-message-id]')).map((e) => /Said (in|by) \w+( \w+)?/.exec(e.textContent ?? '')?.[0]),
    desk: text('[data-testid="desk-band-name"]') ?? text('[data-testid="desk-band-title"]'), board: !!document.querySelector('[data-testid="kanban-board"]'),
  };
});
async function clickInMenu1215(page: Pg, name: string) {
  await page.hover('.sidebar');
  await page.locator('.sidebar .project-name-link', { hasText: name }).first().click();
  await page.mouse.move(720, 880);
}

for (const side of SIDES) {
  test(`#1215 clicking a project switches the band, the messages, and the board together (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await clickInMenu1215(page, 'Website Redesign');
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Website Redesign', session: 'Launch plan', said: ['Said in Website'], desk: 'Website Redesign', board: true });
    await clickInMenu1215(page, 'Personal Journal');
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: true });
    await page.keyboard.press('ControlOrMeta+1');
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: null, board: false });
  });

  test(`#1215 from Project A, a Project B note opened from the quick switcher changes the band, the messages, and the Desk together (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await clickInMenu1215(page, 'Website Redesign');
    await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Website']);
    const openGarden = async () => {
      await page.keyboard.press('ControlOrMeta+Shift+f');
      await page.locator('.quick-switcher-modal .search-input').fill('Garden');
      await page.locator('.quick-switcher-modal .result-item', { hasText: 'Garden plan' }).click();
      await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
    };
    await openGarden();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: false });
    // From Home the same note moves nothing.
    await page.keyboard.press('ControlOrMeta+1');
    await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Home']);
    await openGarden();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: 'Personal Journal', board: false });
  });

  test(`#1215 a job visit keeps Jobs on the Desk, and Back returns (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await clickInMenu1215(page, 'Website Redesign');
    await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Website']);
    await page.hover('.sidebar');
    await jobsMenu927(page).click();
    await page.mouse.move(720, 880);
    await page.locator('[data-testid="scheduled-row"] .lnk', { hasText: 'Open session' }).click();
    await expect(page.locator('[data-testid="ss-job-cue"]')).toHaveText('Job');
    await expect.poll(() => parts1215(page)).toEqual({ place: null, session: 'Weekly digest', said: ['Said by the job'], desk: 'Jobs', board: false });
    await page.locator('[data-testid="chat-band-back"]').click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Website Redesign', session: 'Launch plan', said: ['Said in Website'], desk: 'Jobs', board: false });
  });
}

/**
 * #1215 PR 3 (part of #799): a project's agent stays in its project. Real engine, both sides. The backend
 * saves a target it did not show as `offered`; the reply here carries one, as a loaded chat does.
 */
const OFFER_NOTE_1215 = { note_id: 'note_j', note_title: 'Garden plan', project_id: 'proj_2', project_name: 'Personal Journal', folder_id: null, folder_name: '' };
const OFFER_LONG_NAME_1215 = 'Quarterly planning for the whole crew and every follow up';

/** The Website session, whose one reply was asked for the Journal's note. `name` renames the Journal. */
async function startOffer1215(page: Pg, side: Side925, offered: Record<string, unknown>, opts: { chatWidth?: number; name?: string } = {}) {
  if (opts.chatWidth !== undefined) await page.addInitScript((w) => localStorage.setItem('pane-chat-width', String(w)), opts.chatWidth);
  await startPlaces1215(page, side);
  await page.evaluate(async ({ offered, name }) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      const answer = await inner(cmd, args);
      if (cmd === 'load_chat_messages' && args.sessionId === 'website') {
        return answer.map((m: any) => ({ ...m, tool_calls: JSON.stringify([{ id: 'c1', name: 'navigate', params: {}, offered }]) }));
      }
      if (cmd === 'get_note_ref') return { title: 'Garden plan', project_id: 'proj_2', folder_id: null, note_type: null, deleted_at: null };
      if (cmd === 'list_categories') return [{ category: 'Work', color: '#3366cc' }, { category: 'Personal', color: '#f08a2e' }];
      if (cmd === 'get_projects' && name) return answer.map((p: any) => (p.id === 'proj_2' ? { ...p, name } : p));
      return answer;
    };
    if (name) {
      const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
      (await load('/src/lib/stores/app.ts')).projects.update((all: any[]) => all.map((p) => (p.id === 'proj_2' ? { ...p, name } : p)));
    }
  }, { offered, name: opts.name });
  await clickInMenu1215(page, 'Website Redesign');
  await expect(page.locator('button.history-chip')).toHaveCount(1);
  await settleDeskMotion(page);
}

for (const side of SIDES) {
  test(`#1215 asked for another project: the Desk does not move, the button does (chat ${side})`, async ({ page }) => {
    await startOffer1215(page, side, OFFER_NOTE_1215);
    const button = page.getByRole('button', { name: 'Open Personal Journal', exact: true });
    await expect(button).toBeVisible();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Website Redesign', session: 'Launch plan', said: ['Said in Website'], desk: 'Website Redesign', board: true });
    await button.click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: false });
    await expect(page.locator('[data-testid="desk-band-board"]')).toBeVisible();
  });

  test(`#1215 "Go to Home" under a reply moves the chat and clears the Desk (chat ${side})`, async ({ page }) => {
    await startOffer1215(page, side, { view: 'home' });
    await page.getByRole('button', { name: 'Go to Home', exact: true }).click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: null, board: false });
  });

  for (const [what, name] of [['a long name is cut', OFFER_LONG_NAME_1215], ['a usual name is whole', 'Personal Journal']]) {
    test(`#1215 the button in a 280 chat: ${what}, and the dot and the arrow are inside it (chat ${side})`, async ({ page }) => {
      await startOffer1215(page, side, OFFER_NOTE_1215, { chatWidth: 280, name });
      const box = await page.locator('button.history-chip').evaluate((chip) => {
        const r = (el: Element) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width, height: b.height }; };
        const label = chip.querySelector('.history-chip__label')!;
        const column = r(document.querySelector('.app > .chat-panel')!);
        // The label's own text, against the most room the chip can give it here.
        const text = document.createRange();
        text.selectNodeContents(label);
        const room = r(chip.closest('.message')!).width - (r(chip).width - r(label).width);
        return {
          chip: r(chip), label: r(label), dot: r(chip.querySelector('.history-chip__dot')!), arrow: r(chip.querySelector('.history-chip__arrow')!),
          column, cut: label.scrollWidth > label.clientWidth, title: label.getAttribute('title'), text: text.getBoundingClientRect().width, room,
        };
      });
      const said = JSON.stringify(box);
      expect(box.column.width, said).toBeCloseTo(280, 0);
      expect(box.chip.left, said).toBeGreaterThanOrEqual(box.column.left - EPS925);
      expect(box.chip.right, said).toBeLessThanOrEqual(box.column.right + EPS925);
      expect(box.chip.height, `one line: ${said}`).toBeCloseTo(44, 0);
      expect(box.dot.left, said).toBeGreaterThan(box.chip.left);
      expect(box.dot.width, said).toBeCloseTo(8, 0);
      expect(box.label.left, said).toBeGreaterThan(box.dot.right);
      expect(box.arrow.left, said).toBeGreaterThan(box.label.right);
      expect(box.arrow.right, said).toBeLessThan(box.chip.right);
      const long = name === OFFER_LONG_NAME_1215;
      expect(box.cut, said).toBe(long);
      expect(box.title, said).toBe(long ? `Open ${name}` : null);
      if (long) expect(box.label.width, `room to read: ${said}`).toBeGreaterThanOrEqual(120);
      else expect(box.room - box.text, `spare for a wider engine's text: ${said}`).toBeGreaterThanOrEqual(10);
    });
  }
}

/**
 * #1222 (part of #799, spec home-views §42.3): Back on the Desk, and Trash's small text. Real engine, each chat side.
 * The words' room is measured, so a wider font moves where they are cut, never whether they fit.
 */
/** The contrast of a text colour on the Desk's own ground, as WCAG counts it. */
function contrast1222(a: string, b: string): number {
  const light = (c: string) => {
    const [r, g, bl] = (c.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => Number(v) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('#1222 Trash\'s small text is --fg-2 and at least 4.5 to 1 on the frame', async ({ page }) => {
  await openDeskPages(page, 1440, 900);
  const read = (selectors: string[]) => page.evaluate((selectors) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--fg-2)';
    probe.style.background = 'var(--desk-frame-bg)';
    document.body.appendChild(probe);
    const { color: want, backgroundColor: ground } = getComputedStyle(probe);
    probe.remove();
    return { want, ground, got: selectors.map((s) => [s, getComputedStyle(document.querySelector(s)!).color] as const) };
  }, selectors);
  const check = async (selectors: string[]) => {
    const { want, ground, got } = await read(selectors);
    for (const [selector, color] of got) {
      const ratio = contrast1222(color, ground);
      console.log(`#1222 Trash ${selector}: ${color} on ${ground}, ${ratio.toFixed(2)} to 1`);
      expect.soft(ratio, `${selector}: ${color} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect.soft(color, selector).toBe(want);
    }
  };
  await goToDeskPage(page, 'trash');
  await expect(page.locator('.trash-item')).toHaveCount(1);
  await check(['.trash-view .subtitle', '.trash-item .item-meta', '.trash-item .delete-btn']);
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => (cmd === 'get_trash' ? [] : inner(cmd, args));
  });
  await goToDeskPage(page, 'allTasks');
  await deskPageUp(page, 'allTasks');
  await goToDeskPage(page, 'trash');
  await expect(page.locator('.empty-state p')).toBeVisible();
  await check(['.trash-view .subtitle', '.empty-state p']);
});

/** Back, the band's other parts, and the room left over, read in one frame. */
async function backBand1222(page: Pg) {
  return page.locator(BAND).evaluate((band) => {
    const box = (el: Element | null | undefined) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
    const back = band.querySelector('[data-testid="desk-band-back"]') as HTMLElement | null;
    const words = back?.querySelector('span') as HTMLElement | null | undefined;
    const name = band.querySelector('[data-testid="desk-band-name"], [data-testid="desk-band-title"]') as HTMLElement;
    const folder = band.querySelector('[data-testid="desk-band-folder"]') as HTMLElement | null;
    const cs = getComputedStyle(band);
    const gap = parseFloat(cs.columnGap) || 0;
    const inner = { left: band.getBoundingClientRect().left + parseFloat(cs.paddingLeft), right: band.getBoundingClientRect().right - parseFloat(cs.paddingRight) };
    const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;
    const parts = ([['Back', back], ['the name', name], ['the folder', folder], ...Array.from(band.querySelectorAll('.desk-band__actions button'), (b) => [b.getAttribute('title') ?? 'button', b])] as Array<[string, Element | null]>)
      .filter(([, el]) => el).map(([label, el]) => ({ label, ...box(el)! }));
    const problems: string[] = [];
    parts.forEach((p, i) => {
      if (p.width <= 0) problems.push(`${p.label} has no width`);
      if (p.right > inner.right + 0.5) problems.push(`${p.label} runs past the band's side room`);
      if (i > 0 && p.left < parts[i - 1].right - 0.5) problems.push(`${p.label} is over ${parts[i - 1].label}`);
    });
    const ell = document.createElement('span');
    ell.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${getComputedStyle(name).font}`;
    ell.textContent = '\u2026';
    document.body.appendChild(ell);
    const ellipsis = ell.getBoundingClientRect().width;
    ell.remove();
    // The room the uncut left side does not need.
    const natural = band.querySelector('[data-measure="left"]')!.getBoundingClientRect().width;
    const group = back ? (back.closest('.desk-band__back') as HTMLElement).getBoundingClientRect().width + gap : 0;
    const spare = inner.right - inner.left - group - natural - gap - band.querySelector('.desk-band__actions')!.getBoundingClientRect().width;
    const divider = band.querySelector(':scope > .desk-band__back .desk-band__back-line');
    return {
      problems, spare, room: inner.right - inner.left, ellipsis, gap,
      afterBack: back ? band.querySelector(':scope > .desk-band__left')!.getBoundingClientRect().left - (back.closest('.desk-band__back') as HTMLElement).lastElementChild!.getBoundingClientRect().right : null,
      back: back && { label: back.getAttribute('aria-label'), title: back.getAttribute('title'), words: words ? words.textContent : null, wordsCut: words ? cut(words) : false, wordsOverflow: words ? getComputedStyle(words).textOverflow : '', arrow: box(back.querySelector('svg'))!.left - inner.left, divider: !!divider },
      name: { text: name.textContent, width: name.getBoundingClientRect().width, cut: cut(name), overflow: getComputedStyle(name).textOverflow },
      folder: folder?.textContent ?? null,
      icons: ['desk-band-new-sheet', 'desk-band-new-note', 'desk-band-board'].filter((id) => band.querySelector(`[data-testid="${id}"]`)?.classList.contains('desk-btn--icon')),
      settings: band.querySelector('[data-testid="desk-band-settings"]')?.textContent?.trim() ?? null,
    };
  });
}
/** The Desk shows the board, then the page or note, through the app's own navigation. */
async function go1222(page: Pg, to: Record<string, string>) {
  await page.evaluate(async (to) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/services/navigation.ts')).navigateTo(to);
  }, to);
}

for (const side of SIDES) {
  test(`#1222 Back does not reload or scroll the chat (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__loads = 0;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd !== 'load_chat_messages') return inner(cmd, args);
        w.__loads++;
        // Newest first, as the backend answers.
        return Array.from({ length: 40 }, (_, i) => ({ id: `long_${args.sessionId}_${40 - i}`, thread_id: args.sessionId, role: 'assistant', content: `Line ${40 - i} of a long talk`, created_at: '2026-12-01T10:00:00Z' }));
      };
    });
    await clickInMenu1215(page, 'Website Redesign');
    await expect(page.getByText('Line 40 of a long talk')).toBeVisible();
    await page.hover('.sidebar');
    await jobsMenu927(page).click();
    await page.mouse.move(720, 880);
    await expect(page.locator('[data-testid="desk-band-title"]')).toHaveText('Jobs');
    await settleDeskMotion(page);
    const area = page.locator('.app > .chat-panel .messages-area');
    await area.evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); (el.querySelector('[data-message-id]') as any).__same = true; });
    await frames2(page);
    const read = () => area.evaluate((el) => ({ top: el.scrollTop, same: !!(el.querySelector('[data-message-id]') as any).__same, loads: (window as any).__loads }));
    const before = await read();
    expect(before.top, 'the chat is scrolled up').toBeGreaterThan(0);
    await page.locator('[data-testid="desk-band-back"]').click();
    await expect(page.locator('[data-testid="desk-band-name"]')).toHaveText('Website Redesign');
    await expect(page.locator('[data-testid="desk-band-back"]')).toHaveCount(0);
    await settleDeskMotion(page);
    expect(await read()).toEqual(before);
  });

  test(`#1222 at the opening window a board's Back reads the whole place, the name is whole, and nothing overlaps (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await page.setViewportSize({ width: 1200, height: 800 });
    await go1222(page, { view: 'kanban', projectId: 'proj_2' });
    await settleDeskMotion(page);
    let b = await backBand1222(page);
    expect([b.back, b.icons], 'nothing to go back to: the buttons keep their words').toEqual([null, []]);
    await go1222(page, { view: 'kanban', projectId: 'proj_1' });
    await expect(page.locator('[data-testid="desk-band-name"]')).toHaveText('Website Redesign');
    await settleDeskMotion(page);
    b = await backBand1222(page);
    const note = JSON.stringify(b);
    console.log(`#1222 opening window, board, chat ${side}: ${note}`);
    expect(b.problems, note).toEqual([]);
    expect(b.back, note).toMatchObject({ label: 'Back to Personal Journal', words: 'Personal Journal', wordsCut: false, divider: true });
    expect(Math.abs(b.back!.arrow), `the arrow is on the side room's line: ${note}`).toBeLessThanOrEqual(0.5);
    expect(b.name.cut, `the name is whole: ${note}`).toBe(false);
    expect([b.icons, b.settings], note).toEqual([['desk-band-new-sheet', 'desk-band-new-note'], 'Settings']);
  });
}

/** A note in a folder, with a page before it. */
async function openNoteWithBack1222(page: Pg, size: { width: number; height: number }) {
  await openDeskNote(page, size);
  await go1222(page, { view: 'all_tasks' });
  await go1222(page, { view: 'note_editor', projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID });
  await expect(page.locator('[data-testid="desk-band-back"]')).toHaveAttribute('aria-label', 'Back to All Tasks');
  await settleDeskMotion(page);
}

test('#1222 at 400 Back is the arrow on the 32 line, nothing overlaps, a note\'s folder leaves the header, and the name box is at least 10 wider than its ellipsis', async ({ page }) => {
  await openNoteWithBack1222(page, { width: 1440, height: 900 });
  for (const view of ['note', 'board'] as const) {
    if (view === 'board') await go1222(page, { view: 'kanban', projectId: BOARD_PROJECT_ID });
    const min = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--desk-min-width')));
    await setFrameWidth(page, min);
    await expect(page.locator('[data-testid="desk-band-back"] span')).toHaveCount(0);
    const b = await backBand1222(page);
    const note = `${view}: ${JSON.stringify(b)}`;
    console.log(`#1222 at ${min}, ${note}`);
    expect(b.problems, note).toEqual([]);
    expect(Math.abs(b.back!.arrow), `the arrow is on the side room's line: ${note}`).toBeLessThanOrEqual(0.5);
    expect(b.back!.divider, `no divider beside a bare arrow: ${note}`).toBe(false);
    expect(Math.abs(b.afterBack! - b.gap), `the arrow's box keeps its size, and the band's gap is after it: ${note}`).toBeLessThanOrEqual(0.5);
    expect(b.back!.label, `it still says where: ${note}`).toBe(view === 'note' ? 'Back to All Tasks' : 'Back to Launch checklist');
    expect(b.folder, note).toBeNull();
    expect(b.name.width, note).toBeGreaterThanOrEqual(b.ellipsis + 10);
    if (b.name.cut) expect(b.name.overflow, note).toBe('ellipsis');
  }
  // Wider, the folder is back: it left only for want of room.
  await go1222(page, { view: 'note_editor', projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID });
  await setFrameWidth(page, 900);
  await expect(page.locator('[data-testid="desk-band-folder"]')).toHaveText('Design');
});

test('#1222 Back\'s words are cut with an ellipsis before the name is, and never under their floor', async ({ page }) => {
  await openNoteWithBack1222(page, { width: 1920, height: 900 });
  await page.evaluate(async (pid) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      const out = await inner(cmd, args);
      return cmd === 'get_projects' ? [...out, { ...out.find((p: any) => p.id === pid), id: 'proj_long', name: 'A project with quite a long name to go back to' }] : out;
    };
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    (await load('/src/lib/stores/app.ts')).projects.set(await w.__TAURI_INTERNALS__.invoke('get_projects', {}));
  }, BOARD_PROJECT_ID);
  await go1222(page, { view: 'kanban', projectId: 'proj_long' });
  await go1222(page, { view: 'note_editor', projectId: BOARD_PROJECT_ID, noteId: DESK_NOTE_ID });
  await expect(page.locator('[data-testid="desk-band-back"]')).toHaveAttribute('aria-label', /quite a long name/);
  const [cap, floor] = await page.evaluate(() => ['--desk-back-max-width', '--desk-back-words-min'].map((t) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(t))));
  const seen = new Set<string>();
  for (let width = 1100; width >= 400; width -= 20) {
    await setFrameWidth(page, width);
    const b = await backBand1222(page);
    const note = `at ${width}: ${JSON.stringify(b)}`;
    expect(b.problems, note).toEqual([]);
    expect(Math.abs(b.afterBack! - b.gap), `the band's gap is after Back: ${note}`).toBeLessThanOrEqual(0.5);
    if (b.back!.words !== null) {
      const w = await page.locator('[data-testid="desk-band-back"] span').evaluate((el) => el.getBoundingClientRect().width);
      expect(b.name.cut, `the name is whole while Back has words: ${note}`).toBe(false);
      expect([b.back!.wordsCut, b.back!.wordsOverflow], `cut with an ellipsis: ${note}`).toEqual([true, 'ellipsis']);
      expect(w, note).toBeLessThanOrEqual(cap + 0.5);
      expect(w, note).toBeGreaterThanOrEqual(floor - 0.5);
      if (w < cap - 1) seen.add('shrunk'); else seen.add('capped');
    } else seen.add('arrow');
  }
  expect([...seen], 'capped, then shrunk, then the arrow').toEqual(['capped', 'shrunk', 'arrow']);
});

test('#1222 board, note, Back: the same folder tab and scroll', async ({ page }) => {
  await openScrollBoard(page, 1100); // #1262: with "Columns" in the row no folder tab shows at 900
  await page.locator('[role="tablist"] [role="tab"]').nth(1).click();
  const tab = () => page.locator('[role="tablist"] [role="tab"][aria-selected="true"] .folder-tab-name').first().innerText();
  const tabBefore = await tab();
  expect(tabBefore).not.toMatch(/^All/i);
  await expect(page.locator('.kanban-column.collapsed')).toHaveCount(1);
  const before = await scrollTheBoard(page);
  await clickAVisibleCard(page);
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  await page.locator('[data-testid="desk-band-back"]').click();
  await expectBoardAt(page, before, 'Back trip');
  expect(await tab()).toBe(tabBefore);
});

/**
 * #1253 (part of #799): messages fade out under the chat header's grey line. Real engine.
 */
const fade1253 = (page: Pg) => page.evaluate(() => {
  const box = (sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }; };
  const fade = document.querySelector('[data-testid="chat-fade"]') as HTMLElement | null;
  if (!fade) return null;
  const s = getComputedStyle(fade);
  const area = document.querySelector('.messages-area') as HTMLElement;
  const f = box('[data-testid="chat-fade"]');
  const first = box('.messages-area [data-message-id]');
  // What is painted on top. The fade takes no pointer, so it is asked with one.
  fade.style.pointerEvents = 'auto';
  const across = [0.25, 0.5, 0.75].map((x) => f.left + (f.right - f.left) * x);
  const onTop = [f.top + 1, f.top + f.height / 2, f.bottom - 1].every((y) => across.every((x) => document.elementFromPoint(x, y) === fade));
  const coversFirst = document.elementFromPoint((first.left + first.right) / 2, Math.max(first.top, f.top) + 1) === fade;
  fade.style.pointerEvents = '';
  return {
    fade: f, band: box('[data-testid="chat-band"]'), first, onTop, coversFirst,
    token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chat-fade-h')),
    line: parseFloat(getComputedStyle(document.querySelector('.messages-area .message-content')!).fontSize) * 1.5,
    // #1261: what is under the fade is the chat's ground, not the band's.
    ground: getComputedStyle(fade.closest('.chat-panel')!).backgroundColor,
    image: s.backgroundImage, pointer: s.pointerEvents, scrolled: area.scrollTop, overflow: area.scrollHeight - area.clientHeight,
  };
});

/**
 * How far the first line of one message stands out from what is behind it, as painted, with the line's middle
 * `below` px under the header's line: with the fade, and with the fade taken away.
 */
async function seen1253(page: Pg, below: number) {
  const clip = await page.evaluate((below) => {
    const area = document.querySelector('.messages-area') as HTMLElement;
    const line = () => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelectorAll('.messages-area .message-content')[8]);
      return range.getClientRects()[0];
    };
    const under = document.querySelector('[data-testid="chat-band"]')!.getBoundingClientRect().bottom;
    area.scrollTop += line().top + line().height / 2 - (under + below);
    const r = line();
    return { x: Math.floor(r.left), y: Math.round(r.top + r.height / 2) - 4, width: Math.ceil(r.width), height: 8 };
  }, below);
  await expect.poll(async () => (await fade1253(page))!.fade.height).toBeCloseTo((await fade1253(page))!.token, 0);
  const contrast = async (hidden: boolean) => {
    await page.locator('[data-testid="chat-fade"]').evaluate((el, hide) => { (el as HTMLElement).style.visibility = hide ? 'hidden' : ''; }, hidden);
    const png = (await page.screenshot({ clip })).toString('base64');
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.width, image.height];
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let low = 255;
      let high = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const light = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
        low = Math.min(low, light);
        high = Math.max(high, light);
      }
      return high - low;
    }, png);
  };
  const [with_, without] = [await contrast(false), await contrast(true)];
  await contrast(false);
  return { with: with_, without, left: with_ / without };
}

/**
 * The fade's own painted pixels, with the messages hidden: the lowest and highest of each channel, from the
 * fade's top to 12px below it. A band that does not match what is beneath it shows here, whatever it is typed as.
 */
async function bareFade1261(page: Pg) {
  const hide = (hidden: boolean) => page.locator('.messages-area').evaluate((el, hidden) => {
    for (const child of Array.from(el.children)) (child as HTMLElement).style.visibility = hidden ? 'hidden' : '';
  }, hidden);
  await hide(true);
  const f = (await fade1253(page))!.fade;
  const clip = { x: Math.ceil(f.left), y: Math.ceil(f.top), width: Math.floor(f.right) - Math.ceil(f.left), height: Math.floor(f.height) + 12 };
  const png = (await page.screenshot({ clip })).toString('base64');
  await hide(false);
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [image.width, image.height];
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const low = [255, 255, 255];
    const high = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        low[c] = Math.min(low[c], pixels[i + c]);
        high[c] = Math.max(high[c], pixels[i + c]);
      }
    }
    return { low, high };
  }, png);
}

/** From now on every session loaded has enough messages to scroll. */
async function longChats1253(page: Pg) {
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd !== 'load_chat_messages') return inner(cmd, args);
      // As the backend answers: there is nothing older. A page of the same rows again, asked for by the
      // scroll to the top, sent the chat back to its end under the test.
      if (args.offset > 0) return [];
      return Array.from({ length: 30 }, (_, i) => ({ id: `${args.sessionId}_${i}`, thread_id: args.sessionId, role: i % 2 ? 'assistant' : 'user', content: `Line ${i} of a long conversation about the launch plan.`, created_at: '2026-12-01T10:00:00Z' }));
    };
  });
}

async function checkFade1253(page: Pg, newest: string) {
  const area = page.locator('.messages-area');
  // The chat's own deferred scroll to its newest message has landed, so it cannot undo a scroll made here.
  await expect(page.locator(`.messages-area [data-message-id="${newest}"]`)).toHaveCount(1);
  await expect.poll(() => area.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1), { message: 'the chat is at its newest message' }).toBe(true);
  const scrollTo = async (top: number) => {
    await area.evaluate((el, to) => { el.scrollTop = to; }, top);
    await expect.poll(async () => (await fade1253(page))!.scrolled).toBe(top);
  };
  await scrollTo(0);
  await expect.poll(async () => (await fade1253(page))!.fade.height, { message: 'at the top of a conversation there is no fade' }).toBe(0);
  const rest = (await fade1253(page))!;
  expect(rest.overflow, 'the conversation scrolls').toBeGreaterThan(200);
  expect(rest.coversFirst, `the first message is not covered: ${JSON.stringify(rest)}`).toBe(false);

  await scrollTo(150);
  await expect.poll(async () => (await fade1253(page))!.fade.height).toBeCloseTo(rest.token, 0);
  const full = (await fade1253(page))!;
  const note = JSON.stringify(full);
  expect(full.fade.height, `tall enough to read as a fade, two lines of text: ${note}`).toBeGreaterThanOrEqual(2 * full.line);
  expect(Math.abs(full.fade.top - full.band.bottom), `right under the grey line: ${note}`).toBeLessThanOrEqual(EPS925);
  expect(Math.abs(full.fade.left - full.band.left), `the header's left: ${note}`).toBeLessThanOrEqual(EPS925);
  expect(Math.abs(full.fade.right - full.band.right), `the header's right: ${note}`).toBeLessThanOrEqual(EPS925);
  expect(full.image, 'from the chat\'s own ground to nothing').toBe(`linear-gradient(${full.ground}, rgba(0, 0, 0, 0))`);
  expect(full.pointer).toBe('none');
  expect(full.onTop, `the fade is painted above the messages, all the way down: ${note}`).toBe(true);

  // As painted: a line at the grey line has all but gone, and a line low in the band is still nearly whole.
  const high = await seen1253(page, 9);
  expect(high.without, `the line can be seen without the fade: ${JSON.stringify(high)}`).toBeGreaterThan(40);
  expect(high.left, `just under the header: ${JSON.stringify(high)}`).toBeLessThan(0.4);
  const low = await seen1253(page, rest.token - 6);
  expect(low.left, `near the foot of the fade: ${JSON.stringify(low)}`).toBeGreaterThan(0.7);

  // #1261: with no words under it, the fade cannot be told from the chat's ground.
  await scrollTo(150);
  await expect.poll(async () => (await fade1253(page))!.fade.height).toBeCloseTo(rest.token, 0);
  const bare = await bareFade1261(page);
  const want = full.ground.match(/\d+/g)!.slice(0, 3).map(Number);
  console.log(`#1261 bare fade: low ${bare.low}, high ${bare.high}, ground ${want}`);
  for (let c = 0; c < 3; c++) {
    expect(Math.abs(bare.low[c] - want[c]), `no darker band: ${JSON.stringify(bare)} on ${want}`).toBeLessThanOrEqual(1);
    expect(Math.abs(bare.high[c] - want[c]), `no lighter band: ${JSON.stringify(bare)} on ${want}`).toBeLessThanOrEqual(1);
  }
}

test('#1253 messages fade out under the header\'s line: Home with no Desk', async ({ page }) => {
  await startPlaces1215(page, 'left');
  await clickInMenu1215(page, 'Website Redesign');
  await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Website']);
  await longChats1253(page);
  await page.keyboard.press('ControlOrMeta+1');
  await expect.poll(async () => [(await parts1215(page)).place, (await parts1215(page)).desk, (await parts1215(page)).board]).toEqual(['Home', null, false]);
  await expect(page.locator('.messages-area [data-message-id]')).toHaveCount(30);
  await checkFade1253(page, 'home_29');
});

for (const side of SIDES) {
  test(`#1253 messages fade out under the header's line: the Desk open (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await longChats1253(page);
    await clickInMenu1215(page, 'Website Redesign');
    await expect(page.locator('.messages-area [data-message-id]')).toHaveCount(30);
    await expect.poll(async () => (await parts1215(page)).board).toBe(true);
    await settleDeskMotion(page);
    await checkFade1253(page, 'website_29');
  });
}

test('#1253 an error under the header is painted over the fade', async ({ page }) => {
  await startPlaces1215(page, 'left');
  await clickInMenu1215(page, 'Website Redesign');
  await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Website']);
  await longChats1253(page);
  await page.keyboard.press('ControlOrMeta+1');
  await expect(page.locator('.messages-area [data-message-id]')).toHaveCount(30);
  await page.locator('.messages-area').evaluate((el) => { el.scrollTop = 150; });
  await expect.poll(() => page.locator('[data-testid="chat-fade"]').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'switch_session') throw new Error('no');
      // A second Home session, so there is one to pick.
      if (cmd === 'list_all_sessions') { const rows = await inner(cmd, args); return [...rows, { ...rows[0], id: 'home2', title: 'Other chat' }]; }
      return inner(cmd, args);
    };
  });
  await page.locator('[data-testid="ss-trigger"]').click();
  await page.locator('[data-testid="ss-panel"] .session-row', { hasText: 'Other chat' }).click();
  await expect(page.locator('.ss-error')).toBeVisible();
  const seen = await page.evaluate(() => {
    const fade = document.querySelector('[data-testid="chat-fade"]') as HTMLElement;
    const error = document.querySelector('.ss-error') as HTMLElement;
    const f = fade.getBoundingClientRect();
    const e = error.getBoundingClientRect();
    fade.style.pointerEvents = 'auto';
    const onTop = document.elementFromPoint(e.left + e.width / 2, e.top + 2) === error;
    fade.style.pointerEvents = '';
    return { onTop, overlap: f.bottom - e.top };
  });
  expect(seen.overlap, 'the two share some room').toBeGreaterThanOrEqual(10);
  expect(seen.onTop, 'the error is on top').toBe(true);
});

/**
 * #1254 (part of #799): jobs' sessions sit in one Jobs group, closed until opened. Real engine.
 */
for (const side of SIDES) {
  test(`#1254 the Jobs group is closed, then opens, in a 280 chat (chat ${side})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pane-chat-width', '280'));
    await startPlaces1215(page, side);
    await clickInMenu1215(page, 'Personal Journal');
    await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Journal']);
    await settleDeskMotion(page);
    await expect.poll(async () => (await shell925(page)).chat!.width).toBeCloseTo(280, 0);
    await page.locator('[data-testid="ss-trigger"]').click();
    const panel = page.locator('[data-testid="ss-panel"]');
    const head = panel.getByRole('button', { name: 'Jobs, 1 session' });
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByText('Weekly digest')).toHaveCount(0);
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByText('Weekly digest')).toBeVisible();
    const boxes = await panel.evaluate((el) => {
      const r = (e: Element) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
      const group = el.querySelector('[role="group"][aria-label="Jobs"]')!;
      return {
        list: r(el), head: r(group.querySelector('.ss-group-head')!), row: r(group.querySelector('.session-row')!),
        before: Array.from(el.querySelectorAll('[role="group"]')).filter((g) => g !== group).map((g) => r(g).bottom), jobsTop: r(group).top,
      };
    });
    const note = JSON.stringify(boxes);
    expect(boxes.row.left, note).toBeGreaterThanOrEqual(boxes.list.left);
    expect(boxes.row.right, note).toBeLessThanOrEqual(boxes.list.right);
    expect(boxes.row.bottom, note).toBeLessThanOrEqual(boxes.list.bottom);
    expect(boxes.row.top, `under its head: ${note}`).toBeGreaterThanOrEqual(boxes.head.bottom - EPS925);
    expect(Math.max(...boxes.before), `the last group, and nothing overlaps it: ${note}`).toBeLessThanOrEqual(boxes.jobsTop + EPS925);
  });
}

/**
 * #1255 (part of #799): a Home chat beside a project can pick that project's sessions. Real engine.
 */
const groups1255 = (page: Pg) => page.locator('[data-testid="ss-panel"] [role="group"]').evaluateAll((all) => all.map((g) => g.getAttribute('aria-label')));

/** The Home chat stays, and the Desk shows the project's board. */
async function boardBesideHome1255(page: Pg, projectId: string) {
  await page.evaluate(async (id) => {
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/services/navigation.ts')).navigateTo({ view: 'kanban', projectId: id });
  }, projectId);
  await expect.poll(async () => (await parts1215(page)).board).toBe(true);
  await settleDeskMotion(page);
}

for (const side of SIDES) {
  test(`#1255 a Home chat beside a board picks the project's session (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await boardBesideHome1255(page, 'proj_2');
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: 'Personal Journal', board: true });
    await page.locator('[data-testid="ss-trigger"]').click();
    await expect.poll(() => groups1255(page)).toEqual(['Home', 'Personal Journal', 'Jobs']);
    await page.locator('[data-testid="ss-panel"] .session-row', { hasText: 'Evening notes' }).click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: true });
  });

  test(`#1255 a Home chat beside a note picks the project's session, and the note stays (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await page.locator('.quick-switcher-modal .search-input').fill('Garden');
    await page.locator('.quick-switcher-modal .result-item', { hasText: 'Garden plan' }).click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: 'Personal Journal', board: false });
    await settleDeskMotion(page);
    await page.locator('[data-testid="ss-trigger"]').click();
    await page.locator('[data-testid="ss-panel"] .session-row', { hasText: 'Evening notes' }).click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: false });
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  });

  test(`#1255 a project with no sessions gets its New session row, inside the list, in a 280 chat (chat ${side})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pane-chat-width', '280'));
    await startPlaces1215(page, side);
    await boardBesideHome1255(page, 'proj_1');
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        // A connected agent, so the New session window has one to offer.
        if (cmd === 'get_agents') return [{ id: 'agent-0', name: 'Agent 1', slug: 'agent-0', role: 'main', is_default: true, is_active: true, runtime_type: 'mock', runtime_ref: null, workspace_path: '', config_json: '{}', source: 'local', created_at: '', updated_at: '' }];
        if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] }];
        const answer = await inner(cmd, args);
        return cmd === 'list_all_sessions' ? answer.filter((s: any) => s.project_id !== 'proj_1') : answer;
      };
    });
    await page.locator('[data-testid="ss-trigger"]').click();
    const row = page.locator('[data-testid="ss-new-beside"]');
    await expect(row).toHaveText('New session in Website Redesign');
    const fit = await row.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const list = el.closest('[data-testid="ss-panel"]')!.getBoundingClientRect();
      return { inside: b.left >= list.left && b.right <= list.right && b.bottom <= list.bottom, hit: el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)) };
    });
    expect([fit.inside, fit.hit], JSON.stringify(fit)).toEqual([true, true]);
    await row.click();
    await expect(page.locator('[data-testid="ns-sheet"]').getByRole('combobox')).toHaveValue('Website Redesign');
  });
}

/**
 * #1256: a board column is outlined only while a card is being dragged over it.
 * A real mouse drag in the real engine, ended off the board (released on the
 * chat) and cancelled with Escape. The outline is the `drag-target` class.
 */
for (const side of SIDES) {
  test(`#1256 a card dragged over a column and released off the board leaves no outline (chat ${side})`, async ({ page }) => {
    await openScrollBoard(page, 1920, 900);
    await setChatSide(page, side);
    await settleDeskMotion(page);

    const outlined = page.locator('.kanban-column.drag-target');
    const centre = async (selector: string) => {
      const box = await page.locator(selector).first().boundingBox();
      expect(box, `${selector} is drawn`).not.toBeNull();
      return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    };
    const over = async (from: string) => {
      const card = await centre(`.kanban-column[data-status="${from}"] .pane-card`);
      const column = await centre('.kanban-column[data-status="in_progress"]');
      await page.mouse.move(card.x, card.y);
      await page.mouse.down();
      await page.mouse.move(column.x, column.y, { steps: 8 });
      await expect(outlined, `a ${from} card held over In Progress outlines it`).toHaveAttribute('data-status', 'in_progress');
    };

    for (const from of ['todo', 'cabinet']) {
      await over(from);
      const chat = await centre('.app > .chat-panel');
      await page.mouse.move(chat.x, chat.y, { steps: 8 });
      await page.mouse.up();
      await expect(outlined, `a ${from} card released on the chat`).toHaveCount(0);
    }

    await over('todo');
    await page.keyboard.press('Escape');
    await expect(outlined, 'a drag cancelled with Escape').toHaveCount(0);
    await page.mouse.up();
  });
}

/**
 * #1255: the maintainer, Dec 24, "keep the note". A session made from the Desk project's own row leaves the
 * item where it is. Real engine.
 */
for (const side of SIDES) {
  test(`#1255 a session made from the New session row keeps the note on the Desk (chat ${side})`, async ({ page }) => {
    await startPlaces1215(page, side);
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await page.locator('.quick-switcher-modal .search-input').fill('Garden');
    await page.locator('.quick-switcher-modal .result-item', { hasText: 'Garden plan' }).click();
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: 'Personal Journal', board: false });
    await settleDeskMotion(page);
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'get_agents') return [{ id: 'agent-0', name: 'Agent 1', slug: 'agent-0', role: 'main', is_default: true, is_active: true, runtime_type: 'mock', runtime_ref: null, workspace_path: '', config_json: '{}', source: 'local', created_at: '', updated_at: '' }];
        if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] }];
        if (cmd === 'create_session' || cmd === 'create_session_with_crew') return { id: 'made', project_id: 'proj_2', title: 'Fresh start', origin: 'user', agent_id: 'agent-0', crew_agent_ids: null, created_at: '', last_active_at: '', hidden_at: null, is_active: true };
        const answer = await inner(cmd, args);
        return cmd === 'list_all_sessions' ? answer.filter((s: any) => s.project_id !== 'proj_2' || s.origin !== 'user') : answer;
      };
    });
    await page.locator('[data-testid="ss-trigger"]').click();
    await page.locator('[data-testid="ss-new-beside"]').click();
    await page.locator('[data-testid="ns-start-btn"]').click();
    await expect.poll(async () => [(await parts1215(page)).place, (await parts1215(page)).session]).toEqual(['Personal Journal', 'Fresh start']);
    await expect.poll(async () => [(await parts1215(page)).desk, (await parts1215(page)).board]).toEqual(['Personal Journal', false]);
    await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  });
}

/**
 * #1242 (part of #799, spec home-views §42.3): no Desk page paints a ground of its own, Jobs rows start on the
 * column's edge, and the small text moved off the darker boxes is readable. Real engine, each chat side.
 */
async function open1242(page: Pg, side: Side925, seed: Parameters<typeof openDeskPages>[3] = {}) {
  await page.addInitScript((s) => localStorage.setItem('pane-chat-side', s), side);
  await openDeskPages(page, 1440, 900, seed);
  await openChatPanel(page);
}

/** Every box on the Desk, at least 40% of its width and 30 high, that paints the old darker ground. */
const darkBoxes1242 = (page: Pg) => page.evaluate(() => {
  const body = document.querySelector('[data-testid="desk-frame-body"]') as HTMLElement;
  const wide = body.getBoundingClientRect().width * 0.4;
  return Array.from(body.querySelectorAll('*'))
    // The sheet grid is its own surface, and the folder tab row keeps its strip (Matt, Dec 25).
    .filter((el) => !el.closest('[data-testid="sheet-grid-wrap"], [data-testid="folder-tabs"]'))
    .filter((el) => { const b = el.getBoundingClientRect(); return b.width >= wide && b.height >= 30 && getComputedStyle(el).backgroundColor === 'rgb(10, 10, 15)'; })
    .map((el) => (el.getAttribute('class') ?? el.tagName).replace(/\s*svelte-\w+/g, ''));
});

const JOB_ROWS_1242 = JOB_ROWS_927.map((row, i) => (i === 0 ? { ...row, needs_ok: false, status: 'pending', last_error: 'no', failure: 'failed' } : row));

/** The Jobs page on the Desk, with a failed, a running, and a paused job. */
async function openJobs1242(page: Pg, rows: object[]) {
  await page.evaluate(async (rows) => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => (cmd === 'list_scheduled_jobs' ? rows : inner(cmd, args));
    const load = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    await (await load('/src/lib/stores/jobs.ts')).refreshJobs();
    (await load('/src/lib/stores/canvas.ts')).canvasState.set({ view: 'jobs', data: {}, context: {} });
  }, rows as any);
  await expect(page.locator('[data-testid="scheduled-row"]')).toHaveCount(rows.length);
  await settleDeskMotion(page);
}

for (const side of SIDES) {
  test(`#1242 no Desk page paints its own ground (chat ${side})`, async ({ page }) => {
    await open1242(page, side, { tasks: 3 });
    const found: Record<string, string[]> = {};
    for (const key of [...DESK_PAGES, 'appSettings' as const]) {
      await goToDeskPage(page, key);
      await deskPageUp(page, key);
      if (key === 'allProjects') await expect(page.locator('.all-projects-view .loading')).toHaveCount(0);
      if (key === 'note') await expect(page.locator('[data-testid="desk-note"] .backlinks-container')).toHaveCount(1);
      if (key === 'note') {
        expect.soft(await page.locator('[data-testid="desk-note"] .backlinks-container').evaluate((el) => getComputedStyle(el).backgroundColor), 'the strip under a note\'s text').toBe('rgba(0, 0, 0, 0)');
      }
      found[key] = await darkBoxes1242(page);
    }
    await openJobs1242(page, JOB_ROWS_1242);
    found.jobs = await darkBoxes1242(page);
    for (const [key, boxes] of Object.entries(found)) expect.soft(boxes, key).toEqual([]);
    // The tab row is the one Matt kept.
    await goToDeskPage(page, 'board');
    await expect(page.locator('[data-testid="folder-tabs"]')).toHaveCSS('background-color', 'rgb(10, 10, 15)');
  });

  test(`#1242 the Save bar fades from the frame's ground (chat ${side})`, async ({ page }) => {
    await open1242(page, side);
    await goToDeskPage(page, 'settings');
    await deskPageUp(page, 'settings');
    const bar = page.locator('.sticky-save');
    await expect(bar).toBeVisible();
    const seen = await bar.evaluate((el) => {
      const probe = document.createElement('i');
      probe.style.background = 'var(--desk-frame-bg)';
      document.body.appendChild(probe);
      const ground = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { ground, image: getComputedStyle(el).backgroundImage };
    });
    expect(seen.image).toContain(seen.ground);
  });

  test(`#1242 Jobs titles start on the column's edge, and the stripes are left of them (chat ${side})`, async ({ page }) => {
    await open1242(page, side);
    const rows = JOB_ROWS_1242.map((row, i) => (i === 2 ? { ...row, status: 'pending', missed_count: 2 } : row));
    await openJobs1242(page, rows);
    const seen = await page.evaluate(() => {
      const column = document.querySelector('[data-testid="desk-page-column"]') as HTMLElement;
      const frame = document.querySelector('[data-testid="desk-frame"]')!.getBoundingClientRect();
      const edge = column.getBoundingClientRect().left + parseFloat(getComputedStyle(column).paddingLeft);
      const token = (name: string) => {
        const probe = document.createElement('i');
        probe.style.color = `var(${name})`;
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      return {
        edge, frameLeft: frame.left,
        wants: { 'k-fail': token('--status-warning'), 'k-run': token('--accent'), 'k-miss': token('--status-warning') } as Record<string, string>,
        rows: Array.from(document.querySelectorAll('[data-testid="scheduled-row"]')).map((row) => {
          const box = row.getBoundingClientRect();
          const s = getComputedStyle(row, '::before');
          const width = parseFloat(s.width);
          const right = box.right - parseFloat(s.right);
          return {
            state: ['k-fail', 'k-run', 'k-miss'].find((c) => row.classList.contains(c)) ?? '',
            title: row.querySelector('.sc-t')!.getBoundingClientRect().left,
            stripe: s.content === 'none' ? null : { left: right - width, right, width, colour: s.backgroundColor },
          };
        }),
      };
    });
    expect(seen.rows.map((r) => r.state).sort()).toEqual(['k-fail', 'k-miss', 'k-run']);
    for (const row of seen.rows) {
      const note = `${JSON.stringify(row)}, edge ${seen.edge}, frame ${seen.frameLeft}`;
      expect.soft(Math.abs(row.title - seen.edge), `the title on the edge: ${note}`).toBeLessThanOrEqual(1);
      expect.soft(row.stripe, `a stripe: ${note}`).not.toBeNull();
      if (!row.stripe) continue;
      expect.soft(row.stripe.colour, note).toBe(seen.wants[row.state]);
      expect.soft(row.stripe.width, note).toBeGreaterThan(0);
      expect.soft(row.stripe.right, `left of the title: ${note}`).toBeLessThan(row.title);
      expect.soft(row.stripe.left, `inside the Desk: ${note}`).toBeGreaterThanOrEqual(seen.frameLeft);
    }
  });

  test(`#1242 small text on the new ground is at least 4.5 to 1 (chat ${side})`, async ({ page }) => {
    await open1242(page, side, { noProjects: true });
    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) =>
        cmd === 'list_templates' ? [{ id: 'tpl_1', name: 'Weekly plan', kind: 'note', updated_at: '2026-12-01T10:00:00Z', created_at: '2026-12-01T10:00:00Z', body: '' }] : inner(cmd, args);
    });
    const check = async (selector: string) => {
      await expect(page.locator(selector).first()).toBeVisible();
      const { want, ground, got } = await page.locator(selector).first().evaluate((el) => {
        const probe = document.createElement('i');
        probe.style.color = 'var(--fg-2)';
        probe.style.background = 'var(--desk-frame-bg)';
        document.body.appendChild(probe);
        const { color: want, backgroundColor: ground } = getComputedStyle(probe);
        probe.remove();
        return { want, ground, got: getComputedStyle(el).color };
      });
      const ratio = contrast1222(got, ground);
      console.log(`#1242 ${selector}: ${got} on ${ground}, ${ratio.toFixed(2)} to 1`);
      expect.soft(ratio, `${selector}: ${got} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect.soft(got, selector).toBe(want);
    };
    const hold = () => page.evaluate(() => { const w = window as any; w.__gate = new Promise<void>((r) => { w.__release = r; }); });
    const release = () => page.evaluate(() => { const w = window as any; w.__release(); w.__gate = null; });

    await hold();
    await goToDeskPage(page, 'allProjects');
    await check('.all-projects-view .loading');
    await release();
    await check('.all-projects-view .empty');

    await page.evaluate(() => {
      const w = window as any;
      const inner = w.__TAURI_INTERNALS__.invoke;
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'get_tasks' && w.__gate) await w.__gate;
        return inner(cmd, args);
      };
    });
    await hold();
    await goToDeskPage(page, 'allTasks');
    await check('.loading-state');
    await release();
    await check('.empty-column');
    await check('.column-count');

    await goToDeskPage(page, 'appSettings');
    await page.locator('.seg-btn', { hasText: 'Templates' }).click();
    await check('.tpl-set-count');
    await check('.tpl-srow__meta');
  });
}

/**
 * #1262: "Columns" sits at the right end of the folder tab row. At the
 * narrowest Desk the row cannot hold the tabs and the control on one line, so
 * the control takes a second line of the same row.
 */
async function columnRowBoxes1262(page: Pg) {
  return page.locator('[data-testid="folder-tabs"] [data-fit-row]').evaluate((row) => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
    const cs = getComputedStyle(row);
    const box = rect(row);
    const named: [string, Element | null | undefined][] = [
      ...Array.from(row.querySelectorAll('[role="tab"]')).map((t, i): [string, Element] => [`tab ${i}`, t]),
      ['More', row.querySelector('[aria-label="More folders"]')],
      ['+', row.querySelector('.folder-add')],
      ['Columns', row.querySelector('[title="Columns shown"]')],
      ['Show all', Array.from(row.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Show all')],
    ];
    const items = named.filter((n): n is [string, Element] => !!n[1]).map(([id, el]) => {
      const r = rect(el);
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      return { id, text: el.textContent?.trim() ?? '', hit: !!hit && el.contains(hit), ...r };
    });
    return { left: box.left + parseFloat(cs.paddingLeft), right: box.right - parseFloat(cs.paddingRight), top: box.top, bottom: box.bottom, items };
  });
}

function columnRowProblems1262(b: Awaited<ReturnType<typeof columnRowBoxes1262>>, wanted: string[]): string[] {
  const EPS = 0.5;
  const problems = wanted.filter((id) => !b.items.some((i) => i.id === id)).map((id) => `${id} is missing`);
  for (const [n, a] of b.items.entries()) {
    if (a.width <= 0) problems.push(`${a.id} has no width`);
    if (a.left < b.left - EPS || a.right > b.right + EPS) problems.push(`${a.id} is outside the row sideways (${a.left.toFixed(1)} to ${a.right.toFixed(1)} of ${b.left.toFixed(1)} to ${b.right.toFixed(1)})`);
    if (a.top < b.top - EPS || a.bottom > b.bottom + EPS) problems.push(`${a.id} is outside the row up or down`);
    for (const c of b.items.slice(n + 1)) {
      if (a.left < c.right - EPS && c.left < a.right - EPS && a.top < c.bottom - EPS && c.top < a.bottom - EPS) problems.push(`${a.id} overlaps ${c.id}`);
    }
  }
  return problems;
}

test.describe('#1262 the board columns control', () => {
  test('#1262 at the narrowest Desk the tabs, "+", "Columns: 3 hidden", and "Show all" are inside the row, apart, and reachable, and "Show all" brings five columns back', async ({ page }) => {
    await openFolderBoard(page, 1400, [...BOARD_MANY, BOARD_LONG], { [`kanban:${BOARD_PROJECT_ID}:shown`]: 'cabinet,todo' });
    const columns = page.locator('[data-testid="kanban-board"] .kanban-column');
    await expect(columns).toHaveCount(2);
    const wanted = ['tab 0', 'More', '+', 'Columns', 'Show all'];
    const item = (b: Awaited<ReturnType<typeof columnRowBoxes1262>>, id: string) => b.items.find((i) => i.id === id)!;

    // With room: one line, the control at the right end.
    let wide = await columnRowBoxes1262(page);
    await expect.poll(async () => { wide = await columnRowBoxes1262(page); return columnRowProblems1262(wide, wanted); }).toEqual([]);
    expect(Math.abs(item(wide, 'Show all').right - wide.right), 'at the right end of the row').toBeLessThanOrEqual(0.5);
    expect(item(wide, 'Columns').top, 'on the tabs\' line').toBeLessThan(item(wide, 'tab 0').bottom);

    // The app's narrowest tab row (see the #910 note above).
    await setTabRowWidth(page, 398);
    let b = await columnRowBoxes1262(page);
    await expect.poll(async () => { b = await columnRowBoxes1262(page); return columnRowProblems1262(b, wanted); }, { message: 'settled at 398' }).toEqual([]);
    expect(item(b, 'Columns').text).toBe('Columns: 3 hidden');
    expect(item(b, 'Columns').hit, 'Columns is reachable').toBe(true);
    expect(item(b, 'Show all').hit, 'Show all is reachable').toBe(true);
    expect(Math.abs(item(b, 'Show all').right - b.right), 'at the right end of the row').toBeLessThanOrEqual(0.5);
    const secondLine = item(b, 'Columns').top >= item(b, 'tab 0').bottom;
    const tabsSpare = b.right - item(b, '+').right;
    const controlSpare = item(b, 'Columns').left - (secondLine ? b.left : item(b, '+').right);
    console.log(`#1262 398: second line ${secondLine}, tabs spare ${tabsSpare.toFixed(1)}, control spare ${controlSpare.toFixed(1)}`);
    expect(tabsSpare, 'spare after the "+"').toBeGreaterThanOrEqual(10);
    expect(controlSpare, 'spare before the control').toBeGreaterThanOrEqual(10);

    await page.locator('[data-testid="folder-tabs"] [data-fit-row]').getByRole('button', { name: 'Show all' }).click();
    await expect(columns).toHaveCount(5);
    await expect(page.locator('[data-testid="folder-tabs"] [data-fit-row] [title="Columns shown"]')).toHaveText('Columns');
  });
});

/**
 * #1277 (part of #799, spec home-views §42.4): an open column is always as wide as when all five are on the
 * board and open, whatever is collapsed or hidden, and the shown columns and strips sit together, centred.
 * Every number is a measured box or a value read from the page.
 */
async function boardBoxes1277(page: Pg) {
  await frames2(page);
  return page.locator('[data-testid="kanban-board"] .kanban-columns').evaluate((row) => {
    const box = row.getBoundingClientRect();
    const cs = getComputedStyle(row);
    const cols = Array.from(row.querySelectorAll<HTMLElement>('.kanban-column')).map((c) => {
      const r = c.getBoundingClientRect();
      return { status: c.dataset.status!, collapsed: c.classList.contains('collapsed'), left: r.left, right: r.right, width: r.width };
    });
    return {
      left: box.left, right: box.right,
      pad: parseFloat(cs.paddingLeft), gap: parseFloat(cs.columnGap),
      content: row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      scrollWidth: row.scrollWidth, clientWidth: row.clientWidth, scrollLeft: row.scrollLeft, cols,
    };
  });
}
type Board1277 = Awaited<ReturnType<typeof boardBoxes1277>>;
const col1277 = (b: Board1277, status: string) => b.cols.find((c) => c.status === status)!;

function expectCentred1277(b: Board1277, step: string) {
  const before = b.cols[0].left - b.left;
  const after = b.right - b.cols[b.cols.length - 1].right;
  expect(Math.abs(before - after), `${step}: the room is split either side (${before.toFixed(1)} and ${after.toFixed(1)})`).toBeLessThanOrEqual(1);
}

/** The all-five-open width, from the row's own numbers: a fifth of its content less the gaps, never under 280. */
const fifth1277 = (b: Board1277) => Math.max(280, (b.content - 4 * b.gap) / 5);

function expectOneWidth1277(b: Board1277, step: string) {
  for (const c of b.cols) {
    const want = c.collapsed ? 44 : fifth1277(b);
    expect(Math.abs(c.width - want), `${step}: ${c.status} is ${c.width.toFixed(1)}, not ${want.toFixed(1)}`).toBeLessThanOrEqual(1);
  }
}

const boardColumns1277 = (page: Pg) => page.locator('[data-testid="kanban-board"] .kanban-column');

const collapsedKey1277 = (status: string) => `kanban:${BOARD_PROJECT_ID}:${status}:collapsed`;

/**
 * A board on a wide Desk (the frame at 1,600), or on the width given, with the given stored choice and
 * collapsed columns (stored, so Done is closed only when it is named).
 */
async function openBoard1277(page: Pg, shown: string | null, frame = 1600, collapsed: string[] = []) {
  const settings: Record<string, string> = shown ? { [`kanban:${BOARD_PROJECT_ID}:shown`]: shown } : {};
  for (const status of ['cabinet', 'todo', 'in_progress', 'review', 'done']) settings[collapsedKey1277(status)] = String(collapsed.includes(status));
  await openFolderBoard(page, 1900, ['Ads', 'Launch'], settings);
  await setFrameWidth(page, frame);
  await expect(boardColumns1277(page)).toHaveCount(shown ? shown.split(',').length : 5);
  await expect(page.locator('[data-testid="kanban-board"] .kanban-column.collapsed')).toHaveCount(collapsed.filter((c) => !shown || shown.split(',').includes(c)).length);
}

/** One click on a column's checkmark in the "Columns" menu, which is closed again. */
async function toggleColumn1277(page: Pg, name: string) {
  const button = page.locator('[data-testid="folder-tabs"] [data-fit-row] [title="Columns shown"]');
  await button.click();
  await page.getByRole('menuitemcheckbox', { name: new RegExp(`^${name}`) }).click();
  await button.click();
  await expect(page.getByRole('menu', { name: 'Columns' })).toHaveCount(0);
}

const showAll1277 = async (page: Pg) => {
  await page.locator('[data-testid="folder-tabs"] [data-fit-row]').getByRole('button', { name: 'Show all' }).click();
  await expect(boardColumns1277(page)).toHaveCount(5);
};

test.describe('#1277 an open column is always one width, and the group sits centred', () => {
  for (const [name, collapsed] of [['none', []], ['Done', ['done']], ['Cabinet, Review, and Done', ['cabinet', 'review', 'done']]] as const) {
    test(`#1277 with ${name} collapsed, 5 to 1 columns shown are all the all-five-open width, centred`, async ({ page }) => {
      await openBoard1277(page, null, 1600, [...collapsed]);
      let left = 5;
      for (const hide of [null, 'Done', 'Cabinet', 'Review', 'In Progress']) {
        if (hide) {
          await toggleColumn1277(page, hide);
          await expect(boardColumns1277(page)).toHaveCount(--left);
        }
        const b = await boardBoxes1277(page);
        console.log(`#1277 collapsed ${name}, ${left} shown: ${b.cols.map((c) => c.width.toFixed(1)).join(', ')}; room ${(b.cols[0].left - b.left).toFixed(1)} and ${(b.right - b.cols[b.cols.length - 1].right).toFixed(1)}`);
        expectOneWidth1277(b, `${left} shown`);
        expectCentred1277(b, `${left} shown`);
      }
    });
  }

  test('#1277 collapsing columns one by one widens no other column', async ({ page }) => {
    await openBoard1277(page, null);
    for (const [n, name] of ['Done', 'Cabinet', 'Review'].entries()) {
      await boardColumns1277(page).filter({ hasText: name }).locator('.column-header').click();
      await expect(page.locator('[data-testid="kanban-board"] .kanban-column.collapsed')).toHaveCount(n + 1);
      const b = await boardBoxes1277(page);
      expectOneWidth1277(b, `${n + 1} collapsed`);
      expectCentred1277(b, `${n + 1} collapsed`);
    }
  });

  test('#1277 PIN: hiding a column and showing it again changes no width', async ({ page }) => {
    await openBoard1277(page, null);
    const before = await boardBoxes1277(page);
    await toggleColumn1277(page, 'Review');
    await expect(boardColumns1277(page)).toHaveCount(4);
    await toggleColumn1277(page, 'Review');
    await expect(boardColumns1277(page)).toHaveCount(5);
    const after = await boardBoxes1277(page);
    for (const c of after.cols) expect(Math.abs(c.width - col1277(before, c.status).width), c.status).toBeLessThanOrEqual(1);
  });

  test('#1277 PIN: with all five shown and open the columns fill the row from side room to side room', async ({ page }) => {
    await openBoard1277(page, null);
    const b = await boardBoxes1277(page);
    expectOneWidth1277(b, 'all open');
    expect(Math.abs(b.cols[0].left - b.left - b.pad), 'left side room').toBeLessThanOrEqual(1);
    expect(Math.abs(b.right - b.cols[4].right - b.pad), 'right side room').toBeLessThanOrEqual(1);
  });

  test('#1277 PIN: on the narrowest Desk the row scrolls from the first column to the last', async ({ page }) => {
    await openBoard1277(page, 'cabinet,todo', 400);
    const start = await boardBoxes1277(page);
    expect(start.scrollWidth, 'the row overflows').toBeGreaterThan(start.clientWidth);
    expect(start.scrollLeft).toBe(0);
    expect(Math.abs(start.cols[0].left - start.left - start.pad), `the first column is reachable: ${(start.cols[0].left - start.left).toFixed(1)}`).toBeLessThanOrEqual(1);
    await page.locator('[data-testid="kanban-board"] .kanban-columns').evaluate((row) => { row.scrollLeft = row.scrollWidth; });
    const end = await boardBoxes1277(page);
    expect(end.cols[1].right, 'the last column is fully reachable').toBeLessThanOrEqual(end.right - end.pad + 1);
  });
});

/** #1282 (part of #799): a card on All Tasks opens the note on the whole Desk. Real engine, each chat side. */

/** #1282: All Tasks with enough Personal Journal and Website tasks to scroll. 'Garden plan' is note_j, the note
 *  `startPlaces1215` can open. */
async function startAllTasks1282(page: Pg, side: Side925) {
  await startPlaces1215(page, side);
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    const stamp = '2026-12-01T10:00:00Z';
    const task = (id: string, title: string, project_id: string, status: string, priority: string) => ({
      id, title, project_id, folder_id: null, status, priority, created_at: stamp, updated_at: stamp, tags: [], sort_order: 0,
    });
    const names = ['Pick a hero image', 'Write the pricing copy', 'Order seed trays', 'Fix the footer links', 'Sharpen the shears', 'Review the sitemap'];
    const todo = Array.from({ length: 18 }, (_, i) => (i === 6
      ? task('note_j', 'Garden plan', 'proj_2', 'todo', 'high')
      : task(`task_${i}`, `${names[i % names.length]} ${i + 1}`, i % 2 ? 'proj_2' : 'proj_1', 'todo', 'high')));
    const tasks = [
      ...todo,
      task('task_m', 'Tidy the image folder', 'proj_1', 'todo', 'medium'),
      task('task_p', 'Draft the launch email', 'proj_1', 'in_progress', 'high'),
      task('task_r', 'Read last month back', 'proj_2', 'review', 'medium'),
    ];
    // An active agent, so the chat's session can be written in.
    const agent = { id: 'agent-0', name: 'Agent 1', slug: 'agent-0', role: 'main', is_default: true, is_active: true, runtime_type: 'mock', runtime_ref: null, workspace_path: '', config_json: '{}', source: 'local', created_at: '', updated_at: '' };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_tasks') return tasks;
      // The open note says what its card says.
      if (cmd === 'get_note' && args?.noteId === 'note_j') {
        const note = await inner(cmd, args);
        return { ...note, meta: { ...note.meta, priority: 'high' } };
      }
      if (cmd === 'get_note_task_fields') return { task_status: 'todo', task_priority: 'high' };
      if (cmd === 'get_agents') return [agent];
      if (cmd === 'ai_list_runtime_connections') return [{ runtime_type: 'mock', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] }];
      return inner(cmd, args);
    };
  });
}
async function openAllTasks1282(page: Pg) {
  await page.hover('.sidebar');
  await page.locator('.sidebar [title="All Tasks"]').click();
  await page.mouse.move(720, 880);
  await expect(page.locator('.all-tasks-view .pane-card').first()).toBeVisible();
  await settleDeskMotion(page);
}

const gardenCard1282 = (page: Pg) => page.locator('.all-tasks-view .pane-card', { hasText: 'Garden plan' });
const todo1282 = (page: Pg) => page.locator('.all-tasks-view .kanban-column[data-status="todo"] .column-content');

/** The note, the frame's body it should fill, and what is left of a side editor, read in one frame. */
const filled1282 = async (page: Pg) => {
  await expect(page.locator('[data-testid="desk-note"]')).toBeVisible();
  await settleDeskMotion(page);
  return page.evaluate(() => {
    const width = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().width;
    return {
      note: width('[data-testid="desk-note"]'), body: width('[data-testid="desk-frame-body"]'),
      side: document.querySelectorAll('.editor-panel, .all-tasks-view').length,
    };
  });
};

for (const side of SIDES) {
  test(`#1282 a card on All Tasks fills the Desk, and Back brings All Tasks back as it was left (chat ${side})`, async ({ page }) => {
    await startAllTasks1282(page, side);
    await clickInMenu1215(page, 'Website Redesign');
    await expect.poll(async () => (await parts1215(page)).said).toEqual(['Said in Website']);
    await openAllTasks1282(page);
    await page.locator('.all-tasks-view .filter-select').selectOption('high');
    await expect(page.locator('.all-tasks-view .task-count')).toHaveText('19 tasks');
    const scrolled = await todo1282(page).evaluate((el) => { el.scrollTop = 500; return el.scrollTop; });
    expect(scrolled, 'the column scrolls').toBe(500);
    await gardenCard1282(page).click();

    const filled = await filled1282(page);
    expect(Math.abs(filled.note - filled.body), JSON.stringify(filled)).toBeLessThanOrEqual(1);
    expect(filled.side, 'nothing of All Tasks is left beside it').toBe(0);
    const band = await backBand1222(page);
    expect(band.problems, JSON.stringify(band)).toEqual([]);
    console.log(`#1282 the note's band, chat ${side}: room ${band.room}, spare ${band.spare}`);
    expect(band.back, JSON.stringify(band)).toMatchObject({ label: 'Back to All Tasks', words: 'All Tasks', wordsCut: false });
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'Personal Journal', board: false });

    await page.locator('[data-testid="desk-band-back"]').click();
    await expect(page.locator('[data-testid="desk-band-title"]')).toHaveText('All Tasks');
    await expect(page.locator('.all-tasks-view .filter-select')).toHaveValue('high');
    await expect.poll(async () => Math.abs((await todo1282(page).evaluate((el) => el.scrollTop)) - scrolled)).toBeLessThanOrEqual(1);
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Personal Journal', session: 'Evening notes', said: ['Said in Journal'], desk: 'All Tasks', board: false });
  });

  test(`#1282 from Home a card fills the Desk and the chat stays on Home (chat ${side})`, async ({ page }) => {
    await startAllTasks1282(page, side);
    await openAllTasks1282(page);
    await gardenCard1282(page).click();
    const filled = await filled1282(page);
    expect(Math.abs(filled.note - filled.body), JSON.stringify(filled)).toBeLessThanOrEqual(1);
    await expect.poll(() => parts1215(page)).toEqual({ place: 'Home', session: 'Home chat', said: ['Said in Home'], desk: 'Personal Journal', board: false });
  });
}

/**
 * #1416: the Project Settings dropdowns are drawn by the app, not by the system,
 * and look like the Smart Features model dropdowns. jsdom has no layout, so the
 * drawn box is measured here. The attached screenshot is the macOS-engine
 * picture of the screen (Playwright's WebKit, not the Pane app window).
 */
test('#1416 Project settings dropdowns are drawn like the model dropdown, not by the system', async ({ page }, testInfo) => {
  await openMenuBoard(page, { width: 1200, height: 900 }, { category: 'Work', categories: [{ category: 'Work', color: '#4f8cff' }] });
  await page.evaluate(() => {
    const w = window as any;
    const inner = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === 'get_project_settings') return { id: args.projectId, name: 'Website Redesign', color: null, category: 'Work', is_favorite: true, description: '' };
      if (cmd === 'list_context_pins') return [];
      return inner(cmd, args);
    };
  });
  await page.locator('[data-testid="desk-band-settings"]').click();
  const group = (label: string) => page.locator('.input-group', { has: page.locator(`label:text-is("${label}")`) });
  const name = group('Project Name').locator('input');
  await expect(name).toHaveValue('Website Redesign');
  await expect(group('Category').locator('select')).toHaveValue('Work');
  await expect(group('Default folder').locator('select')).toBeVisible();
  await testInfo.attach('project-settings', { body: await page.screenshot(), contentType: 'image/png' });

  const nameHeight = (await name.boundingBox())!.height;
  for (const label of ['Category', 'Default folder']) {
    const select = group(label).locator('select');
    const style = await select.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        appearance: cs.appearance || cs.getPropertyValue('-webkit-appearance'),
        arrow: cs.backgroundImage.startsWith('url('),
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '),
        fill: cs.backgroundColor,
        radius: cs.borderTopLeftRadius,
      };
    });
    expect(style, label).toEqual({ appearance: 'none', arrow: true, padding: '10px 32px 10px 12px', fill: 'rgb(44, 44, 46)', radius: '8px' });
    const shorterBy = nameHeight - (await select.boundingBox())!.height;
    expect(Math.abs(shorterBy - 2), `${label} is 2px shorter than Project Name (${shorterBy})`).toBeLessThanOrEqual(1);
  }
});
