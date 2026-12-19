import { test, expect } from '@playwright/test';
import { setupHomeView } from './home-fixtures';

/**
 * #3182 C64 — narrow-window layout doesn't restore.
 *
 * Root cause: `$chatSidebarOpen` conflated "the user opened it" with
 * "the layout wants it open." C64 fixed it with `autoChatCollapsed`, a
 * mirror of the sidebar's `autoCollapsed`. #925 retired that flag: the
 * chat's fold is now derived each pass from the intent and the room
 * (`src/lib/utils/chatLayout.ts`), and Home's chat never folds. On Home specifically,
 * `ChatSidebar` also now gets `alwaysOpen={true}` (`ChatSidebar.
 * svelte:1629`'s render gate previously depended on `$chatSidebarOpen`
 * alone, which the narrow handler clobbered — so narrowing unmounted
 * Home's ChatSidebar entirely, leaving the Sessions drawer (removed in
 * #905c; the session switcher in the chat box took its place) rendering
 * alone inside what reads as the main column).
 *
 * This is real, on-screen layout (resize events, WKWebView's actual
 * box model) — **jsdom cannot cover this at all**: no CSS layout
 * engine, and a jsdom test would pass against the broken build exactly
 * as it did for C57 (this file's own cousin, #3178's audit, hit that
 * exact failure mode once already). WebKit specifically, not Chromium
 * — Tauri on macOS is WKWebView.
 */
/** Where the session switcher sits: inside `.chat-panel`, never in the main column. */
const switcherPlacement = () => {
  const el = document.querySelector('[data-testid="session-switcher"]');
  return {
    present: !!el,
    inChatPanel: !!el?.closest('.chat-panel'),
    inMainContent: !!el?.closest('.main-content'),
  };
};

test.describe('#3182 C64 — narrow-window layout restore (WebKit, real layout)', () => {
  test('resize 1400 -> 800 -> 1400 on Home: chat restored, session switcher stays inside the chat panel', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await setupHomeView(page);

    // Baseline at 1400: ChatSidebar visible, the session switcher is
    // inside .chat-panel.
    await page.waitForSelector('.chat-sidebar', { timeout: 10000 });
    const placementAt1400 = await page.evaluate(switcherPlacement);
    expect(placementAt1400).toEqual({ present: true, inChatPanel: true, inMainContent: false });
    expect(await page.locator('.chat-sidebar').isVisible()).toBe(true);

    // Narrow to 800 (<900 — the narrow breakpoint).
    await page.setViewportSize({ width: 800, height: 900 });
    // Resize events aren't auto-fired by setViewportSize in all
    // engines consistently for a window-level listener in a headless
    // context — dispatch explicitly so the app's own 'resize' handler
    // runs deterministically, same as a real user dragging the window.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));

    // Wait on the actual DOM condition, never a fixed timer: at 800,
    // the session switcher must STILL be inside .chat-panel (never
    // .main-content) — this is the "session control in the main column"
    // bug's own assertion, checked mid-sequence, not just at the end.
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="session-switcher"]');
      return !!el?.closest('.chat-panel');
    }, undefined, { timeout: 5000 });
    const placementAt800 = await page.evaluate(switcherPlacement);
    expect(placementAt800.inChatPanel).toBe(true);
    expect(placementAt800.inMainContent).toBe(false);
    // Home's ChatSidebar carries `alwaysOpen` — it must still be
    // present/visible at narrow width too, not just restored later.
    expect(await page.locator('.chat-sidebar').isVisible()).toBe(true);

    // Widen back to 1400 — the restore.
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));

    await page.waitForFunction(() => {
      const el = document.querySelector('.chat-sidebar');
      return !!el && (el as HTMLElement).offsetParent !== null;
    }, undefined, { timeout: 5000 });

    expect(await page.locator('.chat-sidebar').isVisible()).toBe(true);
    const placementAt1400Again = await page.evaluate(switcherPlacement);
    expect(placementAt1400Again).toEqual({ present: true, inChatPanel: true, inMainContent: false });
  });
});
